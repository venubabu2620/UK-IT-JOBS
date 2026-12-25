// buy-template: starts a Stripe Checkout page to buy ONE CV template for £3.99.
// Called from cv-templates.html with the user's login. Body: { template_id, agreed: true }.
// Returns { url }. Payment is refused unless the "no refunds" box was ticked, and each
// tick is saved in the refund_agreements table before Stripe opens.
// Secrets needed: STRIPE_SECRET_KEY, SITE_URL (already added for Plan 1). No new Stripe product needed.
import Stripe from "npm:stripe@18";
import { createClient } from "npm:@supabase/supabase-js@2";

// Keep this the same as the tick box text in cv-templates.html.
const WORDING = "Send my file now. I agree: no refunds, and I lose my 14-day right to cancel. Terms";
const PRICE_PENCE = 399; // £3.99
const TEMPLATES: Record<string, string> = {
  "software-engineer": "Software Engineer CV template",
  "cloud-devops": "Cloud / DevOps Engineer CV template",
  "data-analyst": "Data Analyst CV template",
  "cyber-security": "Cyber Security Analyst CV template",
  "it-support": "IT Support Engineer CV template",
};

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
    if (!stripeKey) return json({ success: false, error: "Payments are not set up yet (STRIPE_SECRET_KEY missing)." }, 503);

    const { template_id, agreed } = await req.json().catch(() => ({}));
    const name = TEMPLATES[template_id];
    if (!name) return json({ success: false, error: "Template not found." }, 404);
    if (agreed !== true) return json({ success: false, error: "Please tick the no refunds box first." }, 400);

    const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    });
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return json({ success: false, error: "Please sign in first." }, 401);

    const { data: owned } = await userClient.from("cv_template_purchases")
      .select("template_id").eq("user_id", user.id).eq("template_id", template_id).maybeSingle();
    if (owned) return json({ success: false, error: "You already own this template." }, 409);

    // Reuse the Stripe customer from Plan 1 if this user has one.
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: plan } = await admin.from("cv_plans").select("stripe_customer_id").eq("user_id", user.id).maybeSingle();

    const stripe = new Stripe(stripeKey);
    // Save the tick first. If it cannot be saved, the payment does not start.
    const { error: saveError } = await admin.from("refund_agreements")
      .insert({ user_id: user.id, email: user.email, product: "template", template_id, wording: WORDING });
    if (saveError) throw saveError;

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      ...(plan?.stripe_customer_id ? { customer: plan.stripe_customer_id } : { customer_email: user.email ?? undefined }),
      client_reference_id: user.id,
      line_items: [{ quantity: 1, price_data: { currency: "gbp", unit_amount: PRICE_PENCE, product_data: { name } } }],
      metadata: { user_id: user.id, plan: "template", template_id },
      success_url: `${siteUrl}/cv-templates.html?bought=${template_id}`,
      cancel_url: `${siteUrl}/cv-templates.html?cancelled=1`,
    });
    return json({ success: true, url: session.url });
  } catch (err) {
    console.error(err);
    return json({ success: false, error: "Could not start payment. Please try again." }, 500);
  }
});
