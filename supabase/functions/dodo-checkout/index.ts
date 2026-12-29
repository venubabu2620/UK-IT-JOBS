// dodo-checkout: starts a Dodo Payments checkout page. Returns { url } to go to.
// Called with the user's login from:
//   ai-cv-studio.html  { product: "cv_pro", agreed: true }                 £5.99 every month
//   cv-templates.html  { product: "template", template_id, agreed: true }  £4.99 once
// Payment is refused unless the "no refunds" box was ticked, and each tick is saved in
// the refund_agreements table before the checkout page opens.
// A Dodo payment link works only once, so every press of Pay makes a new checkout page. The page
// before it (open_checkouts table) is closed first, so nobody pays twice for one thing in two tabs.
// Leave "Enforce JWT verification" ON.
// Secrets needed: DODO_API_KEY, DODO_PRODUCT_CV_PRO, DODO_PRODUCT_TEMPLATE, SITE_URL
import { createClient } from "npm:@supabase/supabase-js@2";

// Keep these the same as the tick box texts in ai-cv-studio.html and cv-templates.html.
const PRO_WORDING = "Start Pro now. I agree: no refunds, except by UK law. Terms";
const TEMPLATE_WORDING = "Send my file now. I agree: no refunds, and I lose my 14-day right to cancel. Terms";
const TEMPLATES = ["software-engineer", "cloud-devops", "data-analyst", "cyber-security", "it-support"];

const cors = {
  "Access-Control-Allow-Origin": "https://ukitjobs.co.uk",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

type Subscription = {
  subscription_id: string;
  status: string; // pending, active, on_hold, past_due, paused, cancelled, failed, expired
  next_billing_date: string;
  cancel_at_next_billing_date: boolean;
  customer: { customer_id: string };
};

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
    const { product, template_id, agreed } = await req.json().catch(() => ({}));
    if (product !== "cv_pro" && product !== "template") return json({ success: false, error: "Product not found." }, 404);
    if (product === "template" && !TEMPLATES.includes(template_id)) {
      return json({ success: false, error: "Template not found." }, 404);
    }
    if (agreed !== true) return json({ success: false, error: "Please tick the no refunds box first." }, 400);

    const productId = Deno.env.get(product === "cv_pro" ? "DODO_PRODUCT_CV_PRO" : "DODO_PRODUCT_TEMPLATE");
    if (!Deno.env.get("DODO_API_KEY") || !productId) {
      return json({ success: false, error: "Payments are not set up yet." }, 503);
    }
    const siteUrl = (Deno.env.get("SITE_URL") ?? "https://ukitjobs.co.uk").replace(/\/$/, "");

    // Who is asking? (uses the login token sent by the browser)
    const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    });
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return json({ success: false, error: "Please sign in first." }, 401);
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    const { data: plan, error: planError } = await admin.from("cv_plans").select("*").eq("user_id", user.id).maybeSingle();
    if (planError) throw planError;

    if (product === "template") {
      const { data: owned, error } = await admin.from("cv_template_purchases")
        .select("template_id").eq("user_id", user.id).eq("template_id", template_id).maybeSingle();
      if (error) throw error;
      if (owned) return json({ success: false, error: "You already own this template." }, 409);
    } else {
      if (["active", "trialing"].includes(plan?.pro_status) && plan.pro_until && new Date(plan.pro_until) > new Date()) {
        return json({ success: false, error: "You are already a Pro member." }, 409);
      }
      if (plan?.dodo_customer_id) {
        // Ask Dodo too, so nobody ends up with two plans.
        const { items } = await dodo("GET", `subscriptions?customer_id=${encodeURIComponent(plan.dodo_customer_id)}&page_size=100`);
        const statuses = (items as Subscription[]).map((s) => s.status);
        if (statuses.includes("active")) {
          return json({ success: false, error: "Your payment is being processed. Please refresh in a few minutes." }, 409);
        }
        if (statuses.some((s) => ["on_hold", "past_due", "paused"].includes(s))) {
          return json({ success: false, error: "You already have a plan. Use Manage plan to restart it." }, 409);
        }
      }
    }

    // One Dodo customer per user. The webhook uses it to know whose plan it is.
    let customerId = plan?.dodo_customer_id as string | undefined;
    if (!customerId) {
      const customer = await dodo("POST", "customers", {
        email: user.email,
        name: user.user_metadata?.full_name || user.email,
        metadata: { user_id: user.id },
      });
      // Two payment pages opened at once both get here. Only the first one saves its customer
      // (the "is null" check), and both then use the saved one, so no payment gets lost.
      const { error: rowError } = await admin.from("cv_plans")
        .upsert({ user_id: user.id }, { onConflict: "user_id", ignoreDuplicates: true });
      if (rowError) throw rowError;
      const { error: saveError } = await admin.from("cv_plans")
        .update({ dodo_customer_id: customer.customer_id, updated_at: new Date().toISOString() })
        .eq("user_id", user.id).is("dodo_customer_id", null);
      if (saveError) throw saveError;
      const { data: saved, error: readError } = await admin.from("cv_plans")
        .select("dodo_customer_id").eq("user_id", user.id).single();
      if (readError) throw readError;
      customerId = saved.dodo_customer_id as string;
    }

    // Save the tick. If it cannot be saved, the payment does not start.
    const { error: tickError } = await admin.from("refund_agreements").insert({
      user_id: user.id,
      email: user.email,
      product,
      ...(product === "template" ? { template_id, wording: TEMPLATE_WORDING } : { wording: PRO_WORDING }),
    });
    if (tickError) throw tickError;

    // Did they open a checkout page for this before? A Dodo page works for 24 hours.
    const item = product === "cv_pro" ? "cv_pro" : template_id;
    const savedPage = async () => {
      const { data, error } = await admin.from("open_checkouts")
        .select("session_id, url, created_at").eq("user_id", user.id).eq("item", item).maybeSingle();
      if (error) throw error;
      return data;
    };
    const open = await savedPage();
    if (open && Date.now() - new Date(open.created_at).getTime() < 24 * 3600_000) {
      try {
        await dodo("POST", `checkouts/${open.session_id}/expire`); // close it
      } catch (err) {
        // Dodo refuses when the page has a payment, or is closed already. Was it paid?
        console.warn(err);
        const { payment_status: status } = await dodo("GET", `checkouts/${open.session_id}`)
          .catch((err) => { console.warn(err); return { payment_status: null }; });
        if (status === "succeeded" || status === "processing") {
          return json({ success: false, error: "Your payment is being processed. Please refresh in a few minutes." }, 409);
        }
      }
    }

    const page = product === "cv_pro" ? "ai-cv-studio.html" : "cv-templates.html";
    const session = await dodo("POST", "checkouts", {
      product_cart: [{ product_id: productId, quantity: 1 }],
      customer: { customer_id: customerId },
      billing_currency: "GBP",
      feature_flags: { allow_currency_selection: false, allow_phone_number_collection: false },
      metadata: { user_id: user.id, plan: product, ...(product === "template" ? { template_id } : {}) },
      // Dodo adds &status=succeeded or &status=failed to this address.
      return_url: `${siteUrl}/${page}?${product === "cv_pro" ? "pro=success" : `bought=${template_id}`}`,
      cancel_url: `${siteUrl}/${page}?${product === "cv_pro" ? "pro=cancelled" : "cancelled=1"}`,
    });

    // Pressed in two tabs at the same moment: only the first one is saved, and both get that page.
    const row = {
      user_id: user.id, item, session_id: session.session_id, url: session.checkout_url, created_at: new Date().toISOString(),
    };
    const { error: pageError } = open
      ? await admin.from("open_checkouts").update(row).eq("user_id", user.id).eq("item", item).eq("session_id", open.session_id)
      : await admin.from("open_checkouts").upsert(row, { onConflict: "user_id,item", ignoreDuplicates: true });
    if (pageError) throw pageError;
    return json({ success: true, url: (await savedPage())?.url ?? session.checkout_url });
  } catch (err) {
    console.error(err);
    return json({ success: false, error: "Could not start payment. Please try again." }, 500);
  }
});
