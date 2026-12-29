// Supabase Edge Function: cv-analyser
// Keep JWT verification enabled.
// Store OPENAI_API_KEY in Supabase Function Secrets.
// Free plan: 3 AI CV checks per account, then AI CV Studio Pro (£5.99/month).
// The count is kept in the cv_plans table by use_cv_check() (see supabase/migrations).
// If the AI fails, the free check is given back.

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "https://ukitjobs.co.uk",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// The AI model. OpenAI stops old models from time to time: see
// https://developers.openai.com/api/docs/deprecations
// "Thinking" stays off (effort "none"): it costs more and does not allow temperature 0,
// which keeps the answers steady.
const AI_MODEL = "gpt-6-luna";

// How long the AI may take in total. Supabase stops a request after 150 seconds, and then
// the free check could not be given back, so we stop waiting before that.
const AI_TIME_MS = 120_000;

// The exact shape of each answer. OpenAI makes the AI stick to it.
const text = { type: "string" };
const list = (items: unknown) => ({ type: "array", items });
const shape = (properties: Record<string, unknown>) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

const KEYWORDS_SHAPE = shape({
  job_title: text,
  keywords: list(
    shape({ term: text, must_have: { type: "boolean" }, same_as: list(text) }),
  ),
});

const REVIEW = {
  summary: text,
  strengths: list(text),
  weaknesses: list(text),
  matched_keywords: list(text),
  missing_keywords: list(text),
  improvement_suggestions: list(text),
};
const EVIDENCE = list(shape({ keyword: text, quote: text }));

const ANSWER_SHAPES: Record<string, unknown> = {
  analyse: shape({ ats_score: { type: "integer" }, ...REVIEW }),
  keywords: shape(REVIEW),
  optimise: shape({
    ats_score: { type: "integer" },
    ...REVIEW,
    evidence: EVIDENCE,
    optimised_cv: text,
  }),
  generate: shape({
    ats_score: { type: "integer" },
    ...REVIEW,
    evidence: EVIDENCE,
    generated_cv: text,
  }),
};

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      ...cors,
      "Content-Type": "application/json",
    },
  });

// Gives back one free check after the AI failed. Uses the service key, so only
// this function can do it, never the visitor. Returns true if it worked.
const giveBackFreeCheck = async (authorization: string) => {
  try {
    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const { data: login } = await admin.auth.getUser(
      authorization.replace("Bearer ", ""),
    );
    const userId = login?.user?.id;
    if (!userId) return false;

    // Only change the count we just read. If another check changed it in
    // between, read it again.
    for (let attempt = 0; attempt < 5; attempt++) {
      const { data: plan } = await admin.from("cv_plans")
        .select("free_checks_used").eq("user_id", userId).maybeSingle();
      if (!plan || plan.free_checks_used < 1) return false;

      const { data: changed, error } = await admin.from("cv_plans")
        .update({ free_checks_used: plan.free_checks_used - 1 })
        .eq("user_id", userId)
        .eq("free_checks_used", plan.free_checks_used)
        .select("user_id");
      if (error) throw error;
      if (changed?.length) return true;
    }
  } catch (error) {
    console.error("Could not give back the free check:", error);
  }
  return false;
};

// ---- ATS score ----
// The AI only lists what the job asks for. The score itself is counted here by
// fixed rules, so the same CV and the same job always get the same score.
// Points: job keywords 70 (must-haves count 3x), job title 10, sections 12,
// email and phone 8.
type Keyword = { term: string; must_have: boolean; same_as: string[] };
type JobNeeds = { job_title: string; keywords: Keyword[] };

const MAX_KEYWORDS = 20;

// One spelling for everything, so "Data Visualization," finds "data visualisation".
const tidy = (text: string) =>
  ` ${
    text.toLowerCase()
      .replace(/&/g, " and ")
      .replace(/[^a-z0-9+#.]+/g, " ")
      .replace(/\.+(?=\s|$)/g, " ")
      .replace(/ization/g, "isation")
      .replace(/iz(e|ed|es|ing)\b/g, "is$1")
      .replace(/yz(e|ed|es|ing)\b/g, "ys$1")
      .replace(/\s+/g, " ").trim()
  } `;

// Whole words only ("Java" does not match "JavaScript"); a plural s is fine.
const hasTerm = (tidyText: string, term: string) => {
  const t = tidy(term).trim();
  if (!t) return false;
  const forms = [t, `${t}s`];
  if (t.length > 4 && t.endsWith("s") && !t.endsWith("ss")) {
    forms.push(t.slice(0, -1));
  }
  return forms.some((form) => tidyText.includes(` ${form} `));
};

const hasKeyword = (tidyText: string, keyword: Keyword) =>
  [keyword.term, ...keyword.same_as].some((term) => hasTerm(tidyText, term));

// Keeps only sensible keywords that really are in the job description.
// deno-lint-ignore no-explicit-any
const cleanJobNeeds = (raw: any, jobDescription: string): JobNeeds => {
  const job = tidy(jobDescription);
  const seen = new Set<string>();
  const keywords: Keyword[] = [];
  for (const item of Array.isArray(raw?.keywords) ? raw.keywords : []) {
    const term = String(item?.term ?? "").trim().slice(0, 60);
    const key = tidy(term).trim();
    if (!key || seen.has(key) || !hasTerm(job, term)) continue;
    seen.add(key);
    keywords.push({
      term,
      must_have: item?.must_have === true,
      same_as: (Array.isArray(item?.same_as) ? item.same_as : [])
        .map((x: unknown) => String(x).trim().slice(0, 60))
        .filter(Boolean).slice(0, 4),
    });
    if (keywords.length === MAX_KEYWORDS) break;
  }
  const title = String(raw?.job_title ?? "").trim().slice(0, 80);
  return { job_title: hasTerm(job, title) ? title : "", keywords };
};

const SECTIONS = [
  /\b(profile|summary|objective|personal statement)\b/i,
  /\b(skills|competencies|tech stack)\b/i,
  /\b(experience|employment|work history|career history)\b/i,
  /\b(education|qualifications|degree|certifications?)\b/i,
];

const scoreCv = (cv: string, needs: JobNeeds) => {
  const text = tidy(cv);
  const weight = (k: Keyword) => k.must_have ? 3 : 1;
  const matched = needs.keywords.filter((k) => hasKeyword(text, k));
  const missing = needs.keywords.filter((k) => !hasKeyword(text, k));
  const total = needs.keywords.reduce((sum, k) => sum + weight(k), 0);
  const found = matched.reduce((sum, k) => sum + weight(k), 0);

  let points = 0;
  let outOf = 20;
  if (total) {
    points += 70 * found / total;
    outOf += 70;
  }
  if (needs.job_title) {
    points += hasTerm(text, needs.job_title) ? 10 : 0;
    outOf += 10;
  }
  points += SECTIONS.filter((section) => section.test(cv)).length * 3;
  if (/[^\s@]+@[^\s@]+\.[a-z]{2,}/i.test(cv)) points += 4;
  if (/(\+|\b0)[\d\s()-]{9,}\d/.test(cv)) points += 4;

  // What one keyword is worth, so the page can take it off the score.
  const worth: Record<string, number> = {};
  for (const k of needs.keywords) {
    worth[k.term] = 100 * 70 * weight(k) / total / outOf;
  }

  return {
    score: Math.round(100 * points / outOf),
    exact: 100 * points / outOf,
    worth,
    matched: matched.map((k) => k.term),
    missing: missing.map((k) => k.term),
  };
};

// Puts the keywords the CV does not show at the top of Key Skills, one per line.
// The page lists them, so the candidate can take out any they do not have.
const addToSkills = (cv: string, terms: string[]) => {
  if (!terms.length) return cv;
  const lines = cv.split(/\r?\n/);
  const added = terms.map((term) => `- ${term}`);
  const heading = lines.findIndex((line) =>
    /^[#*\s]*((key|core|technical|professional|it)\s+)*(skills|competencies)(\s+(and|&)\s+[a-z ]+)?[:*\s]*$/i
      .test(line)
  );
  if (heading >= 0) {
    lines.splice(heading + 1, 0, ...added);
    return lines.join("\n");
  }
  const jobs = lines.findIndex((line) =>
    /^[#*\s]*((professional|work|relevant|career)\s+)*(experience|employment|history)(\s+history)?[:*\s]*$/i
      .test(line)
  );
  lines.splice(jobs >= 0 ? jobs : lines.length, 0, "", "KEY SKILLS", ...added, "");
  return lines.join("\n");
};

// Keywords the AI put in the new CV that were not in the original and have no
// real quote from the original CV behind them.
const unprovenKeywords = (
  original: string,
  updated: string,
  needs: JobNeeds,
  evidence: unknown,
) => {
  const before = tidy(original);
  const after = tidy(updated);
  const proven = new Set(
    (Array.isArray(evidence) ? evidence : [])
      .filter((e) => {
        const quote = tidy(String(e?.quote ?? ""));
        return quote.trim().length >= 8 && before.includes(quote);
      })
      .map((e) => tidy(String(e?.keyword ?? ""))),
  );
  return needs.keywords
    .filter((k) =>
      hasKeyword(after, k) && !hasKeyword(before, k) &&
      !proven.has(tidy(k.term))
    )
    .map((k) => k.term);
};

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: cors });
  }

  if (req.method !== "POST") {
    return reply(
      { success: false, error: "Method not allowed." },
      405,
    );
  }

  // Require an authenticated Supabase session.
  // Supabase must also have JWT verification enabled.
  if (!req.headers.get("Authorization")?.startsWith("Bearer ")) {
    return reply(
      { success: false, error: "Sign in is required." },
      401,
    );
  }

  const apiKey = Deno.env.get("OPENAI_API_KEY");

  if (!apiKey) {
    return reply(
      { success: false, error: "AI service is not configured." },
      500,
    );
  }

  // True once this request has used one of the 3 free checks.
  let usedFreeCheck = false;

  // The answer when the AI fails: gives the free check back first.
  const aiFailed = async (status: number) => {
    const givenBack = usedFreeCheck &&
      await giveBackFreeCheck(req.headers.get("Authorization") ?? "");

    return reply(
      {
        success: false,
        error: givenBack
          ? "The AI could not finish. This did not use one of your free checks. Please try again."
          : "The AI could not finish. Please try again.",
      },
      status,
    );
  };

  try {
    const body = await req.json();

    const cvText = String(body.cvText ?? "").trim();
    const jobDescription = String(
      body.jobDescription ?? "",
    ).trim();

    const action = String(body.action ?? "analyse");

    // Validate input
    if (!cvText || !jobDescription) {
      return reply(
        {
          success: false,
          error: "CV text and job description are required.",
        },
        400,
      );
    }

    if (
      cvText.length > 30000 ||
      jobDescription.length > 20000
    ) {
      return reply(
        {
          success: false,
          error: "CV or job description exceeds the supported length.",
        },
        413,
      );
    }

    const allowedActions = [
      "analyse",
      "optimise",
      "keywords",
      "generate",
    ];

    if (!allowedActions.includes(action)) {
      return reply(
        { success: false, error: "Unsupported action." },
        400,
      );
    }

    // ---- Free checks / Pro plan ----
    // Runs after the input is valid and before the AI is called.
    // Pro members are always allowed; others use one of their 3 free checks.
    const planClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } },
    );

    const { data: gate, error: gateError } = await planClient.rpc("use_cv_check");

    if (gateError) {
      console.error("Plan check failed:", gateError);
      return reply(
        {
          success: false,
          code: "PLAN_CHECK_FAILED",
          error: "Could not check your plan. Please try again.",
        },
        500,
      );
    }

    if (!gate?.allowed) {
      if (gate?.reason === "rate_limited") {
        return reply(
          { success: false, code: "RATE_LIMITED", error: "Please wait a few seconds before checking again." },
          429,
        );
      }
      // Status 200 so the page can read the code and show the £5.99 offer.
      return reply({
        success: false,
        code: "LIMIT_REACHED",
        error: "You've used your 3 free CV checks. Go Pro for unlimited checks.",
        free_checks_used: gate?.free_checks_used,
        free_checks_limit: gate?.free_checks_limit,
      });
    }

    usedFreeCheck = !gate.is_pro;

    // Instructions for each feature
    const outputRequirements: Record<string, string> = {
      analyse: `
Return JSON containing:

- ats_score: integer between 0 and 100
- summary: overall CV assessment
- strengths: array of strengths
- weaknesses: array of weaknesses
- matched_keywords: array of matched keywords
- missing_keywords: array of missing keywords
- improvement_suggestions: array of suggestions

Evaluate CV structure, clarity, skills, experience,
readability and relevance to the job description.
`,

      keywords: `
Compare the CV with the job description.

Return JSON containing:

- summary
- matched_keywords: array of relevant keywords present in the CV
- missing_keywords: array of important missing keywords
- strengths: array of demonstrated relevant skills
- weaknesses: array of gaps
- improvement_suggestions: array of practical suggestions

Identify equivalent wording where appropriate.

Never claim the candidate has a skill that is not demonstrated
in the original CV.
`,

      optimise: `
Optimise the candidate's CV for the supplied job description.

Return JSON containing:

- ats_score: integer between 0 and 100
- summary
- strengths: array
- weaknesses: array
- matched_keywords: array
- missing_keywords: array
- improvement_suggestions: array
- evidence: array of {"keyword", "quote"}, one for every job keyword you added,
  where quote is copied exactly from the original CV and proves it
- optimised_cv: complete rewritten CV in plain text

Use professional UK CV formatting.

Improve the professional profile, skills and experience descriptions.

Use relevant keywords naturally.

Never invent employers, job titles, dates, qualifications,
skills, responsibilities, achievements or experience.

Only use information supported by the original CV.
`,

      generate: `
Create a complete, professional, ATS-friendly CV
using the candidate's original CV and the job description.

Return JSON containing:

- ats_score: integer between 0 and 100
- summary
- strengths: array
- weaknesses: array
- matched_keywords: array
- missing_keywords: array
- improvement_suggestions: array
- evidence: array of {"keyword", "quote"}, one for every job keyword you added,
  where quote is copied exactly from the original CV and proves it
- generated_cv: complete CV in plain text

Use this UK CV structure:

1. Name and contact details, if provided
2. Professional Profile
3. Key Skills
4. Professional Experience
5. Education
6. Certifications
7. Projects, if relevant

Use professional formatting and relevant keywords.

Never invent employers, job titles, dates, qualifications,
skills, achievements or experience.

Use placeholders for missing contact details.
`,
    };

    // OpenAI API helper
    const deadline = Date.now() + AI_TIME_MS;
    const callAI = async (
      prompt: string,
      answerShape: unknown,
      maxOutputTokens = 5000,
    ) => {
      const response = await fetch(
        "https://api.openai.com/v1/responses",
        {
          method: "POST",
          signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: AI_MODEL,
            input: prompt,
            store: false, // OpenAI must not keep people's CVs
            reasoning: { effort: "none" },
            temperature: 0,
            max_output_tokens: maxOutputTokens,
            text: {
              format: {
                type: "json_schema",
                name: "answer",
                strict: true,
                schema: answerShape,
              },
            },
          }),
        },
      );

      const raw = await response.json();

      if (!response.ok) {
        console.error("OpenAI request failed:", raw);

        throw new Error(
          "AI processing failed. Please try again.",
        );
      }

      const output = (raw.output ?? [])
        // deno-lint-ignore no-explicit-any
        .flatMap((item: any) => item.content ?? [])
        // deno-lint-ignore no-explicit-any
        .filter((item: any) => item.type === "output_text")
        // deno-lint-ignore no-explicit-any
        .map((item: any) => item.text)
        .join("\n");

      if (!output) {
        throw new Error(
          "The AI returned an empty response.",
        );
      }

      return JSON.parse(output);
    };

    // What the job asks for. The page sends back the list from an earlier check
    // of the same job, so a second check is scored against the same list.
    let needs = cleanJobNeeds(body.jobNeeds, jobDescription);
    if (!needs.keywords.length) {
      needs = cleanJobNeeds(
        await callAI(
          `
List what this job description asks for, as an ATS would search for it.

Return JSON only:

{
  "job_title": "the job title, exactly as written in the job description",
  "keywords": [
    { "term": "SQL", "must_have": true, "same_as": [] }
  ]
}

Rules:

- 10 to ${MAX_KEYWORDS} keywords, most important first.
- term: 1 to 4 words, copied exactly from the job description.
- Use skills, tools, technologies, methods, qualifications and certifications.
- Leave out company names, places, pay, benefits, visa and general phrases
  such as "team player" or "fast-paced".
- must_have: true if the job says it is required or it is central to the role.
- same_as: only other names for exactly the same thing, such as "JS" for
  "JavaScript". Never related or similar skills.

JOB DESCRIPTION:

${jobDescription}
`,
          KEYWORDS_SHAPE,
          2000,
        ),
        jobDescription,
      );
    }

    const originalScore = scoreCv(cvText, needs);

    // Main AI prompt
    const makesCv = action === "optimise" || action === "generate";
    const cvField = action === "optimise" ? "optimised_cv" : "generated_cv";

    const prompt = `
You are an expert UK CV writer, ATS analyst
and recruitment specialist.

Use British English.

Never invent or imply skills, qualifications,
employers, dates, achievements or experience
that are not supported by the original CV.

Follow these feature instructions carefully:

${outputRequirements[action]}

JOB KEYWORDS ALREADY IN THE CV: ${originalScore.matched.join(", ") || "none"}

JOB KEYWORDS NOT FOUND IN THE CV: ${originalScore.missing.join(", ") || "none"}
${
      makesCv
        ? `
How to use the keywords:

- Keep every keyword that is already in the CV, spelled as listed.
- Optimise strongly. Go through every keyword not found. If anything in the
  original CV shows the same thing in other words, use the exact keyword in the
  job where it was done, and in the profile or skills, and add it to evidence.
- If nothing in the original CV shows it, leave it out and do not mention it.
  It is added to Key Skills afterwards for the candidate to confirm.
- The profile may say the candidate is applying for this role: ${
          needs.job_title || "not given"
        }. Never change their past job titles.
- Keep every job, date, number and contact detail from the original CV.
`
        : ""
    }
CANDIDATE CV:

${cvText}

JOB DESCRIPTION:

${jobDescription}

Return valid JSON only.
Do not include Markdown code fences.
`;

    let analysis = await callAI(
      prompt,
      ANSWER_SHAPES[action],
      makesCv ? 10000 : 5000,
    );

    if (makesCv) {
      if (!String(analysis[cvField] ?? "").trim()) {
        console.error("The AI returned no CV for:", action);
        return await aiFailed(502);
      }

      // Checks the new CV by fixed rules: what it lost, and what it added
      // without proof.
      const check = (cv: string, evidence: unknown) => {
        const result = scoreCv(cv, needs);
        return {
          ...result,
          lost: originalScore.matched.filter((t) =>
            !result.matched.includes(t)
          ),
          unproven: unprovenKeywords(
            cvText,
            cv,
            needs,
            evidence,
          ),
        };
      };

      let checked = check(analysis[cvField], analysis.evidence);

      // One more try if the AI broke the rules. Kept only if it is better.
      if (checked.lost.length || checked.unproven.length) {
        try {
          const second = await callAI(
            `${prompt}

Your first version is below. Correct it and return the same JSON again.

Put these back, exactly as written: ${checked.lost.join(", ") || "none"}
Remove these, the original CV does not show them: ${
              checked.unproven.join(", ") || "none"
            }

FIRST VERSION:

${analysis[cvField]}
`,
            ANSWER_SHAPES[action],
            10000,
          );
          if (String(second[cvField] ?? "").trim()) {
            const again = check(second[cvField], second.evidence);
            if (
              again.lost.length + again.unproven.length <
                checked.lost.length + checked.unproven.length
            ) {
              analysis = second;
              checked = again;
            }
          }
        } catch (error) {
          // The first version is still usable.
          console.error("Second try failed:", error);
        }
      }

      // Every keyword still missing goes into Key Skills.
      const rewritten = checked;
      analysis[cvField] = addToSkills(analysis[cvField], rewritten.missing);
      checked = check(analysis[cvField], analysis.evidence);

      analysis.original_ats_score = originalScore.score;
      analysis.new_ats_score = checked.score;
      analysis.ats_score = checked.score;
      analysis.score_change = checked.score - originalScore.score;
      analysis.matched_keywords = checked.matched;
      analysis.missing_keywords = checked.missing;
      analysis.exact_ats_score = checked.exact;
      analysis.keyword_worth = checked.worth;
      analysis.to_confirm = rewritten.missing;
      analysis.added_keywords = rewritten.matched.filter((t) =>
        !originalScore.matched.includes(t)
      );
      analysis.unproven_keywords = rewritten.unproven;
      delete analysis.evidence;
    } else {
      analysis.ats_score = originalScore.score;
      analysis.matched_keywords = originalScore.matched;
      analysis.missing_keywords = originalScore.missing;
    }

    analysis.job_needs = needs;

    // Ensure expected arrays exist
    for (
      const field of ["strengths", "weaknesses", "improvement_suggestions"]
    ) {
      if (!Array.isArray(analysis[field])) {
        analysis[field] = [];
      }
    }

    // Successful response
    return reply({
      success: true,
      action,
      analysis,
      plan: {
        is_pro: !!gate.is_pro,
        free_checks_used: gate.free_checks_used,
        free_checks_limit: gate.free_checks_limit,
      },
    });
  } catch (error) {
    console.error("CV analyser error:", error);

    return await aiFailed(500);
  }
});
