// dodo-portal: opens Dodo's "Manage plan" page (cancel, change card, invoices).
// Called from ai-cv-studio.html with the user's login. Returns { url }.
// Leave "Enforce JWT verification" ON.
// Secrets needed: DODO_API_KEY, SITE_URL
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "https://ukitjobs.co.uk",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

// Calls Dodo Payments with the secret key. Throws if Dodo says no.
async function dodo(method: string, path: string, body?: unknown) {
  const host = Deno.env.get("DODO_MODE") === "test" ? "test" : "live";
  const res = await fetch(`https://${host}.dodopayments.com/${path}`, {
    method,
    headers: { Authorization: `Bearer ${Deno.env.get("DODO_API_KEY")}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Dodo ${method} ${path}: ${res.status} ${JSON.stringify(data)}`);
  return data;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    if (!Deno.env.get("DODO_API_KEY")) return json({ success: false, error: "Payments are not set up yet." }, 503);
    const siteUrl = (Deno.env.get("SITE_URL") ?? "https://ukitjobs.co.uk").replace(/\/$/, "");

    const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    });
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return json({ success: false, error: "Please sign in first." }, 401);

    const { data: plan, error } = await userClient.from("cv_plans").select("dodo_customer_id").eq("user_id", user.id).maybeSingle();
    if (error) throw error;
    if (!plan?.dodo_customer_id) return json({ success: false, error: "No plan found for this account." }, 404);

    const back = encodeURIComponent(`${siteUrl}/ai-cv-studio.html`);
    const portal = await dodo("POST", `customers/${plan.dodo_customer_id}/customer-portal/session?return_url=${back}`);
    return json({ success: true, url: portal.link });
  } catch (err) {
    console.error(err);
    return json({ success: false, error: "Could not open the plan page. Please try again." }, 500);
  }
});
