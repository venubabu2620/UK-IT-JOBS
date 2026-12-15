// billing-portal: opens Stripe's "Manage plan" page (cancel, change card, invoices).
// Called from ai-cv-studio.html with the user's login. Returns { url }.
// Secrets needed: STRIPE_SECRET_KEY, SITE_URL
import Stripe from "npm:stripe@18";
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const stripeKey = Deno.env.get("STRIPE_SECRET_KEY");
    const siteUrl = (Deno.env.get("SITE_URL") ?? "https://venubabu2620.github.io/UK-IT-JOBS").replace(/\/$/, "");
    if (!stripeKey) return json({ success: false, error: "Payments are not set up yet." }, 503);

    const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    });
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return json({ success: false, error: "Please sign in first." }, 401);

    const { data: plan } = await userClient.from("cv_plans").select("stripe_customer_id").eq("user_id", user.id).maybeSingle();
    if (!plan?.stripe_customer_id) return json({ success: false, error: "No plan found for this account." }, 404);

    const stripe = new Stripe(stripeKey);
    const portal = await stripe.billingPortal.sessions.create({
      customer: plan.stripe_customer_id,
      return_url: `${siteUrl}/ai-cv-studio.html`,
    });
    return json({ success: true, url: portal.url });
  } catch (err) {
    console.error(err);
    return json({ success: false, error: "Could not open the plan page. Please try again." }, 500);
  }
});
