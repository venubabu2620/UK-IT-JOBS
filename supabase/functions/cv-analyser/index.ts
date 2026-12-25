// Supabase Edge Function: cv-analyser
// Keep JWT verification enabled.
// Store OPENAI_API_KEY in Supabase Function Secrets.
// Free plan: 3 AI CV checks per account, then AI CV Studio Pro (£4.99/month).
// The count is kept in the cv_plans table by use_cv_check() (see supabase/migrations).
// If the AI fails, the free check is given back.

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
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
      // Status 200 so the page can read the code and show the £4.99 offer.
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
    const callAI = async (
      prompt: string,
      maxOutputTokens = 5000,
    ) => {
      const response = await fetch(
        "https://api.openai.com/v1/responses",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: "gpt-4.1-mini",
            input: prompt,
            max_output_tokens: maxOutputTokens,
            text: {
              format: {
                type: "json_object",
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

    // Main AI prompt
    const prompt = `
You are an expert UK CV writer, ATS analyst
and recruitment specialist.

Use British English.

Never invent or imply skills, qualifications,
employers, dates, achievements or experience
that are not supported by the original CV.

Follow these feature instructions carefully:

${outputRequirements[action]}

CANDIDATE CV:

${cvText}

JOB DESCRIPTION:

${jobDescription}

Return valid JSON only.
Do not include Markdown code fences.
`;

    const analysis = await callAI(prompt, 5000);

    // Ensure expected arrays exist
    const arrayFields = [
      "strengths",
      "weaknesses",
      "matched_keywords",
      "missing_keywords",
      "improvement_suggestions",
    ];

    for (const field of arrayFields) {
      if (!Array.isArray(analysis[field])) {
        analysis[field] = [];
      }
    }

    // ATS score comparison for CV Optimiser
    // and AI CV Generator
    if (
      action === "optimise" ||
      action === "generate"
    ) {
      const finalCv = String(
        action === "optimise"
          ? analysis.optimised_cv ?? ""
          : analysis.generated_cv ?? "",
      ).trim();

      if (!finalCv) {
        console.error("The AI returned no CV for:", action);
        return await aiFailed(502);
      }

      // Independently evaluate a CV against the same job description.
      const scoreCv = async (text: string) => {
        const scored = await callAI(
          `
You are an objective UK CV ATS-readiness evaluator.

Evaluate the following CV against the supplied job description.

Use this consistent scoring rubric:

1. Relevant skills and keywords: 35 points
2. Relevant experience and evidence: 30 points
3. Clarity and structure: 20 points
4. Completeness and readability: 15 points

Maximum score: 100.

Do not reward unsupported claims.
Do not assume the candidate has skills that are not demonstrated.

Return JSON only:

{
  "ats_score": 0,
  "summary": "Brief explanation of the score"
}

CV:

${text}

JOB DESCRIPTION:

${jobDescription}
`,
          500,
        );

        const score = Number(scored.ats_score);

        return {
          ats_score: Number.isFinite(score)
            ? Math.max(0, Math.min(100, Math.round(score)))
            : 0,
          summary: String(scored.summary ?? ""),
        };
      };

      // Calculate both scores independently
      const [originalScore, finalScore] = await Promise.all([
        scoreCv(cvText),
        scoreCv(finalCv),
      ]);

      // Add comparison results
      analysis.original_ats_score = originalScore.ats_score;
      analysis.new_ats_score = finalScore.ats_score;
      analysis.score_change = finalScore.ats_score - originalScore.ats_score;
      analysis.new_score_summary = finalScore.summary;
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
