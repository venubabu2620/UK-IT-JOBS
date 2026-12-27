// razorpay-checkout: gets a Razorpay payment ready. The page then opens Razorpay's pay window.
// Called with the user's login from:
//   ai-cv-studio.html  { product: "cv_pro", agreed: true }                 £4.99 every month
//   cv-templates.html  { product: "template", template_id, agreed: true }  £3.99 once
// Payment is refused unless the "no refunds" box was ticked, and each tick is saved in
// the refund_agreements table before the pay window opens.
// Leave "Enforce JWT verification" ON.
// Secrets needed: RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET
import { createClient } from "npm:@supabase/supabase-js@2";

const PRO_PENCE = 499; // £4.99 a month
const TEMPLATE_PENCE = 399; // £3.99
const MONTHS = 120; // Razorpay needs an end date, so the plan runs for up to 10 years.

// Keep these the same as the tick box texts in ai-cv-studio.html and cv-templates.html.
const PRO_WORDING = "Start Pro now. I agree: no refunds, except by UK law. Terms";
const TEMPLATE_WORDING = "Send my file now. I agree: no refunds, and I lose my 14-day right to cancel. Terms";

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

type Subscription = {
  id: string;
  plan_id: string;
  status: string; // created, authenticated, active, pending, halted, cancelled, completed, expired
  current_end: number | null;
  notes?: { user_id?: string; plan?: string };
};

// Calls Razorpay with the secret keys. Throws if Razorpay says no.
async function razorpay(method: string, path: string, body?: unknown) {
  const keys = `${Deno.env.get("RAZORPAY_KEY_ID")}:${Deno.env.get("RAZORPAY_KEY_SECRET")}`;
  const res = await fetch(`https://api.razorpay.com/v1/${path}`, {
    method,
    headers: { Authorization: `Basic ${btoa(keys)}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = `Razorpay ${method} ${path}: ${res.status} ${data?.error?.description ?? ""}`;
    throw Object.assign(new Error(message), { status: res.status });
  }
  return data;
}

// Finds our £4.99 monthly plan in Razorpay, or makes it the first time.
async function proPlanId(): Promise<string> {
  const { items = [] } = await razorpay("GET", "plans?count=100");
  // deno-lint-ignore no-explicit-any
  const found = items.find((p: any) =>
    p.period === "monthly" && p.interval === 1 && p.item?.amount === PRO_PENCE &&
    p.item?.currency === "GBP" && p.notes?.plan === "cv_pro"
  );
  if (found) return found.id;
  const plan = await razorpay("POST", "plans", {
    period: "monthly",
    interval: 1,
    item: { name: "AI CV Studio Pro", amount: PRO_PENCE, currency: "GBP" },
    notes: { plan: "cv_pro" },
  });
  return plan.id;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const key = Deno.env.get("RAZORPAY_KEY_ID");
    if (!key || !Deno.env.get("RAZORPAY_KEY_SECRET")) {
      return json({ success: false, error: "Payments are not set up yet." }, 503);
    }

    const { product, template_id, agreed } = await req.json().catch(() => ({}));
    if (product !== "cv_pro" && product !== "template") return json({ success: false, error: "Product not found." }, 404);
    if (product === "template" && !Object.hasOwn(TEMPLATES, template_id ?? "")) {
      return json({ success: false, error: "Template not found." }, 404);
    }
    if (agreed !== true) return json({ success: false, error: "Please tick the no refunds box first." }, 400);

    // Who is asking? (uses the login token sent by the browser)
    const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    });
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return json({ success: false, error: "Please sign in first." }, 401);
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    // Save the tick. If it cannot be saved, the payment does not start.
    const saveTick = async (row: Record<string, string>) => {
      const { error } = await admin.from("refund_agreements").insert({ user_id: user.id, email: user.email, ...row });
      if (error) throw error;
    };

    if (product === "template") {
      const { data: owned, error } = await admin.from("cv_template_purchases")
        .select("template_id").eq("user_id", user.id).eq("template_id", template_id).maybeSingle();
      if (error) throw error;
      if (owned) return json({ success: false, error: "You already own this template." }, 409);

      await saveTick({ product: "template", template_id, wording: TEMPLATE_WORDING });
      const order = await razorpay("POST", "orders", {
        amount: TEMPLATE_PENCE,
        currency: "GBP",
        notes: { user_id: user.id, plan: "template", template_id },
      });
      return json({
        success: true,
        checkout: { key, order_id: order.id, amount: TEMPLATE_PENCE, currency: "GBP", description: TEMPLATES[template_id] },
      });
    }

    const { data: plan, error: planError } = await admin.from("cv_plans").select("*").eq("user_id", user.id).maybeSingle();
    if (planError) throw planError;
    if (["active", "trialing"].includes(plan?.pro_status) && plan.pro_until && new Date(plan.pro_until) > new Date()) {
      return json({ success: false, error: "You are already a Pro member." }, 409);
    }

    // Ask Razorpay about the last plan this user started, so nobody pays twice.
    const planId = await proPlanId();
    let subscriptionId: string | null = null;
    if (plan?.razorpay_subscription_id) {
      // "null" means Razorpay does not know it, such as a test plan after going live.
      const last: Subscription | null = await razorpay("GET", `subscriptions/${plan.razorpay_subscription_id}`)
        .catch((err) => {
          if (err.status === 400 || err.status === 404) return null;
          throw err;
        });
      if (last?.status === "created" && last.plan_id === planId) subscriptionId = last.id; // opened before, never paid
      if (last && ["authenticated", "active"].includes(last.status)) {
        return json({ success: false, error: "Your payment is being processed. Please refresh in a few minutes." }, 409);
      }
      if (last && ["pending", "halted"].includes(last.status)) {
        // The monthly payment failed. Stop that plan before starting a new one.
        await razorpay("POST", `subscriptions/${last.id}/cancel`, { cancel_at_cycle_end: false });
      }
    }

    await saveTick({ product: "cv_pro", wording: PRO_WORDING });
    if (!subscriptionId) {
      const created: Subscription = await razorpay("POST", "subscriptions", {
        plan_id: planId,
        total_count: MONTHS,
        notes: { user_id: user.id, plan: "cv_pro" },
      });
      subscriptionId = created.id;
      const { error } = await admin.from("cv_plans").upsert({
        user_id: user.id,
        razorpay_subscription_id: subscriptionId,
        pro_cancelling: false,
        updated_at: new Date().toISOString(),
      });
      if (error) throw error;
    }
    return json({ success: true, checkout: { key, subscription_id: subscriptionId, description: "AI CV Studio Pro, £4.99 a month" } });
  } catch (err) {
    console.error(err);
    return json({ success: false, error: "Could not start payment. Please try again." }, 500);
  }
});
