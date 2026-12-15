// create-checkout: starts a Stripe Checkout page for "AI CV Studio Pro" (£4.99/month).
// Called from ai-cv-studio.html with the user's login. Returns { url } to redirect to.
// Secrets needed (Supabase > Edge Functions > Secrets):
//   STRIPE_SECRET_KEY, STRIPE_PRICE_CV_PRO, SITE_URL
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
    const priceId = Deno.env.get("STRIPE_PRICE_CV_PRO");
    const siteUrl = (Deno.env.get("SITE_URL") ?? "https://venubabu2620.github.io/UK-IT-JOBS").replace(/\/$/, "");
    if (!stripeKey || !priceId) return json({ success: false, error: "Payments are not set up yet." }, 503);

    // Who is asking? (uses the login token sent by the browser)
    const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    });
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return json({ success: false, error: "Please sign in first." }, 401);

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const stripe = new Stripe(stripeKey);

    const { data: plan } = await admin.from("cv_plans").select("*").eq("user_id", user.id).maybeSingle();
    if (plan?.pro_status && ["active", "trialing"].includes(plan.pro_status) && plan.pro_until && new Date(plan.pro_until) > new Date()) {
      return json({ success: false, error: "You are already a Pro member." }, 409);
    }

    // One Stripe customer per user, saved so "Manage plan" can find it later.
    let customerId = plan?.stripe_customer_id as string | undefined;
    if (!customerId) {
      const customer = await stripe.customers.create({ email: user.email ?? undefined, metadata: { user_id: user.id } });
      customerId = customer.id;
      await admin.from("cv_plans").upsert({ user_id: user.id, stripe_customer_id: customerId, updated_at: new Date().toISOString() });
    }

    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      customer: customerId,
      client_reference_id: user.id,
      line_items: [{ price: priceId, quantity: 1 }],
      subscription_data: { metadata: { user_id: user.id, plan: "cv_pro" } },
      metadata: { user_id: user.id, plan: "cv_pro" },
      allow_promotion_codes: true,
      success_url: `${siteUrl}/ai-cv-studio.html?pro=success`,
      cancel_url: `${siteUrl}/ai-cv-studio.html?pro=cancelled`,
    });
    return json({ success: true, url: session.url });
  } catch (err) {
    console.error(err);
    return json({ success: false, error: "Could not start payment. Please try again." }, 500);
  }
});
