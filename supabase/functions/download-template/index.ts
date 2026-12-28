// download-template: sends a CV template as a Word (.docx) file,
// but only to a signed-in user who has bought that template (£4.99 each).
// Called from cv-templates.html. Body: { template_id }. Returns the .docx file.
// If you uploaded your own Word file to the private Storage bucket "cv-templates"
// (named e.g. data-analyst.docx), buyers get that exact file. Otherwise they get
// the built-in template written below.
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  AlignmentType, BorderStyle, Document, Packer, Paragraph, TabStopType, TextRun,
} from "npm:docx@9";

const cors = {
  "Access-Control-Allow-Origin": "https://ukitjobs.co.uk",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Expose-Headers": "content-disposition",
};

type Section = { title: string; lines?: string[]; bullets?: string[]; jobs?: Job[] };
type Job = { role: string; place: string; dates: string; bullets: string[] };
type Template = { id: string; name: string; title: string; colour: string; sections: Section[] };

const job = (role: string, place: string, dates: string, bullets: string[]): Job => ({ role, place, dates, bullets });

export const TEMPLATES: Template[] = [
  {
    id: "software-engineer", name: "Software Engineer", title: "Software Engineer", colour: "1E3A8A",
    sections: [
      { title: "Profile", lines: ["[2–3 lines] Software engineer with [X] years building [web / backend / mobile] applications in [Java / Python / JavaScript]. Known for [clean code, shipping fast, owning features end to end]. Looking for a [role] in [city / remote]."] },
      { title: "Tech stack", lines: ["Languages: [Java, Python, TypeScript, SQL]", "Frameworks: [Spring Boot, React, Node.js]", "Tools: [Git, Docker, CI/CD, AWS / Azure, Jira]", "Practices: [Agile/Scrum, TDD, code review, REST APIs, microservices]"] },
      { title: "Experience", jobs: [
        job("[Software Engineer]", "[Company], [City]", "[MMM YYYY] – Present", [
          "[Built / improved] [feature or service] used by [number] users, [result, e.g. cut page load time by 40%].",
          "[Designed] [REST API / microservice] in [tech], handling [number] requests a day.",
          "[Added automated tests], raising coverage from [X]% to [Y]% and reducing bugs in production.",
          "Worked with product and design in [2-week sprints]; reviewed code for [number] engineers."]),
        job("[Junior Developer / Graduate Engineer]", "[Company], [City]", "[MMM YYYY] – [MMM YYYY]", [
          "[What you built], [result with a number].",
          "[What you improved or fixed], [result]."]),
      ] },
      { title: "Projects & GitHub", bullets: [
        "[Project name] – [one line on what it does], built with [tech]. github.com/[you]/[repo]",
        "[Project name] – [what it does and a result, e.g. 500 users / 100 stars]."] },
      { title: "Education", lines: ["[BSc Computer Science], [University] – [2:1], [YYYY]"] },
      { title: "Certifications", lines: ["[e.g. AWS Certified Developer – Associate], [YYYY]"] },
    ],
  },
  {
    id: "cloud-devops", name: "Cloud / DevOps Engineer", title: "Cloud / DevOps Engineer", colour: "0F766E",
    sections: [
      { title: "Profile", lines: ["[2–3 lines] Cloud / DevOps engineer with [X] years automating infrastructure on [AWS / Azure / GCP]. Focused on [reliability, cost savings, fast and safe releases]. Eligible to work in the UK; [SC clearance if any]."] },
      { title: "Cloud & tools", lines: ["Cloud: [AWS (EC2, S3, EKS, Lambda) / Azure (AKS, Functions) / GCP]", "Infrastructure as code: [Terraform, CloudFormation, Bicep, Ansible]", "Containers & CI/CD: [Docker, Kubernetes, Helm, GitHub Actions, Jenkins, Azure DevOps]", "Monitoring & scripting: [Prometheus, Grafana, Datadog, Bash, Python, PowerShell]"] },
      { title: "Certifications", bullets: ["[AWS Solutions Architect – Associate], [YYYY]", "[Certified Kubernetes Administrator (CKA) / AZ-104 / Terraform Associate], [YYYY]"] },
      { title: "Experience", jobs: [
        job("[DevOps Engineer]", "[Company], [City]", "[MMM YYYY] – Present", [
          "[Moved] [number] services to [Kubernetes / AWS], cutting hosting costs by [X]% (£[amount] a year).",
          "Built [CI/CD pipelines] that took releases from [weekly] to [several times a day].",
          "Wrote [Terraform] modules for [number] environments; set-up time down from [days] to [minutes].",
          "Set up [monitoring and alerts]; uptime improved to [99.9]%. On-call for [production]."]),
        job("[Systems / Cloud Engineer]", "[Company], [City]", "[MMM YYYY] – [MMM YYYY]", [
          "[What you automated or migrated], [result with a number].",
          "[What you improved for security or reliability], [result]."]),
      ] },
      { title: "Key results", bullets: ["[e.g. Saved £40k a year in cloud costs]", "[e.g. Zero-downtime migration of 30 services]"] },
      { title: "Education", lines: ["[Degree / HND / Apprenticeship], [Place], [YYYY]"] },
    ],
  },
  {
    id: "data-analyst", name: "Data Analyst", title: "Data Analyst", colour: "9A3412",
    sections: [
      { title: "Profile", lines: ["[2–3 lines] Data analyst with [X] years turning data into decisions for [sector]. Strong in [SQL, Python and Power BI]; I explain results clearly to non-technical teams."] },
      { title: "Data skills", lines: ["Analysis: [SQL, Python (pandas), Excel (pivot tables, Power Query), R]", "Visualisation: [Power BI, Tableau, Looker]", "Data: [data cleaning, ETL, data modelling, A/B testing, statistics]", "Platforms: [Snowflake, BigQuery, Azure Synapse, Databricks]"] },
      { title: "Experience", jobs: [
        job("[Data Analyst]", "[Company], [City]", "[MMM YYYY] – Present", [
          "Built [number] [Power BI] dashboards used weekly by [team / number of people].",
          "Analysed [customer / sales] data and found [insight] that [raised revenue / cut cost] by [X]%.",
          "Automated [monthly report] with [SQL and Python], saving [number] hours a month.",
          "Worked with [finance / marketing / ops] to define KPIs and improve data quality."]),
        job("[Junior Analyst / Graduate]", "[Company], [City]", "[MMM YYYY] – [MMM YYYY]", [
          "[What you analysed], [result with a number].",
          "[Report or dashboard you built], [who used it]."]),
      ] },
      { title: "Projects & impact", bullets: [
        "[Project] – [question you answered], using [tools]. [Result].",
        "[Portfolio link, e.g. github.com/you or Tableau Public]"] },
      { title: "Education", lines: ["[BSc Mathematics / Economics / Data Science], [University] – [2:1], [YYYY]"] },
      { title: "Certifications", lines: ["[e.g. Microsoft PL-300 Power BI Data Analyst], [YYYY]"] },
    ],
  },
  {
    id: "cyber-security", name: "Cyber Security Analyst", title: "Cyber Security Analyst", colour: "111827",
    sections: [
      { title: "Profile", lines: ["[2–3 lines] Cyber security analyst with [X] years in [SOC / incident response / GRC]. Experienced in [threat detection, vulnerability management, ISO 27001]. [Security clearance level, e.g. SC cleared]."] },
      { title: "Security clearance", lines: ["[e.g. SC – active until MMM YYYY / Eligible for SC / None]"] },
      { title: "Certifications", bullets: ["[CompTIA Security+], [YYYY]", "[e.g. CISSP / CEH / OSCP / ISO 27001 Lead Implementer], [YYYY]"] },
      { title: "Experience", jobs: [
        job("[SOC Analyst / Security Analyst]", "[Company], [City]", "[MMM YYYY] – Present", [
          "Monitored and triaged [number] alerts a day in [Splunk / Microsoft Sentinel].",
          "Led response to [number] incidents, including [phishing / ransomware]; average time to contain down to [X] hours.",
          "Ran [vulnerability scans] with [Nessus / Qualys] and cut critical findings by [X]%.",
          "Wrote [playbooks / policies] aligned to [NIST / ISO 27001 / Cyber Essentials]."]),
        job("[IT / Junior Security role]", "[Company], [City]", "[MMM YYYY] – [MMM YYYY]", [
          "[Security task you did], [result].",
          "[Improvement you made], [result]."]),
      ] },
      { title: "Tools", lines: ["[Splunk, Sentinel, CrowdStrike, Defender, Wireshark, Burp Suite, Nessus, Kali Linux]"] },
      { title: "Education", lines: ["[BSc Cyber Security / Computer Science], [University], [YYYY]"] },
    ],
  },
  {
    id: "it-support", name: "IT Support Engineer", title: "IT Support Engineer", colour: "047857",
    sections: [
      { title: "Profile", lines: ["[2–3 lines] Friendly IT support engineer with [X] years of 1st/2nd line support for [number] users. I fix problems fast and explain them simply. Full UK driving licence [if relevant]."] },
      { title: "Support skills", lines: ["Systems: [Windows 10/11, macOS, Microsoft 365, Active Directory, Intune, Exchange]", "Networking: [TCP/IP, DNS, DHCP, VPN, Wi-Fi, printers]", "Service desk: [ServiceNow, Jira Service Management, Freshservice, ITIL]", "Hardware: [laptop builds, imaging, phones, AV / meeting rooms]"] },
      { title: "Experience", jobs: [
        job("[IT Support Engineer / 2nd Line]", "[Company], [City]", "[MMM YYYY] – Present", [
          "Resolved [number] tickets a week across [phone, email, on-site]; [X]% fixed at first contact.",
          "Managed [number] users in [Active Directory / Entra ID] and [Microsoft 365] (joiners, movers, leavers).",
          "Rolled out [number] laptops with [Intune / Autopilot]; set-up time down from [X] to [Y] hours.",
          "Wrote [number] how-to guides that cut repeat tickets by [X]%."]),
        job("[1st Line Support / Service Desk]", "[Company], [City]", "[MMM YYYY] – [MMM YYYY]", [
          "[What you supported], [number of users].",
          "[Something you improved], [result]."]),
      ] },
      { title: "Customer service", bullets: ["[e.g. 4.8/5 average user rating]", "[e.g. Supported senior leaders and VIP users]"] },
      { title: "Education & certifications", lines: ["[CompTIA A+ / ITIL 4 Foundation / MS-900], [YYYY]", "[Qualification], [School / College], [YYYY]"] },
    ],
  },
];

// ---------- Word file builder ----------
const FONT = "Calibri";
const text = (t: string, o: Record<string, unknown> = {}) => new TextRun({ text: t, font: FONT, size: 21, ...o });

export function buildCv(t: Template): Document {
  const kids: Paragraph[] = [
    new Paragraph({ children: [text("[Your Full Name]", { bold: true, size: 40, color: t.colour })] }),
    new Paragraph({ children: [text(t.title, { size: 26, color: "475569" })], spacing: { after: 60 } }),
    new Paragraph({
      children: [text("[City], UK  |  [07xxx xxxxxx]  |  [you@email.com]  |  linkedin.com/in/[you]  |  [Right to work in the UK]", { size: 18, color: "475569" })],
      border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: t.colour, space: 6 } },
      spacing: { after: 200 },
    }),
  ];
  for (const s of t.sections) {
    kids.push(new Paragraph({
      children: [text(s.title.toUpperCase(), { bold: true, size: 22, color: t.colour, characterSpacing: 20 })],
      border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: "CBD5E1", space: 2 } },
      spacing: { before: 220, after: 100 },
    }));
    for (const l of s.lines ?? []) kids.push(new Paragraph({ children: [text(l)], spacing: { after: 60 } }));
    for (const b of s.bullets ?? []) kids.push(new Paragraph({ children: [text(b)], bullet: { level: 0 }, spacing: { after: 40 } }));
    for (const j of s.jobs ?? []) {
      kids.push(new Paragraph({
        children: [text(j.role, { bold: true }), text("  ·  " + j.place), text("\t" + j.dates, { color: "64748B" })],
        tabStops: [{ type: TabStopType.RIGHT, position: 9900 }],
        spacing: { before: 120, after: 60 },
      }));
      for (const b of j.bullets) kids.push(new Paragraph({ children: [text(b)], bullet: { level: 0 }, spacing: { after: 40 } }));
    }
  }
  kids.push(new Paragraph({ children: [text("References available on request.", { italics: true, color: "64748B", size: 18 })], alignment: AlignmentType.LEFT, spacing: { before: 300 } }));
  return new Document({
    creator: "UK IT Jobs",
    title: `${t.name} CV template`,
    sections: [{ properties: { page: { margin: { top: 900, bottom: 900, left: 1000, right: 1000 } } }, children: kids }],
  });
}

// ---------- Request handler ----------
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

if (typeof Deno !== "undefined") Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const { template_id } = await req.json().catch(() => ({}));
    const t = TEMPLATES.find((x) => x.id === template_id);
    if (!t) return json({ success: false, error: "Template not found." }, 404);

    const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    });
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return json({ success: false, error: "Please sign in first." }, 401);

    const { data: bought } = await userClient.from("cv_template_purchases")
      .select("template_id").eq("user_id", user.id).eq("template_id", t.id).maybeSingle();
    if (!bought) return json({ success: false, error: "Please buy this template first." }, 403);

    // 1) Your own file from the private "cv-templates" bucket, if it is there.
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: own } = await admin.storage.from("cv-templates").download(`${t.id}.docx`);
    // 2) Otherwise the built-in template.
    const bytes = own ? new Uint8Array(await own.arrayBuffer()) : await Packer.toBuffer(buildCv(t));
    return new Response(bytes, {
      headers: {
        ...cors,
        "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Content-Disposition": `attachment; filename="${t.id}-cv-template.docx"`,
      },
    });
  } catch (err) {
    console.error(err);
    return json({ success: false, error: "Could not create the file. Please try again." }, 500);
  }
});
