// razorpay-webhook: Razorpay calls this after a payment, renewal or cancel.
// Plan 1: saves Pro status in cv_plans, and each £5.99 payment in cv_pro_payments.
// Plan 2: saves bought templates in cv_template_purchases.
// Events to tick in Razorpay: order.paid, and every "subscription." event.
// IMPORTANT: turn OFF "Enforce JWT verification" for this function (Razorpay has no Supabase login).
// Secrets needed: RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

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

// Was this message really sent by Razorpay? (HMAC-SHA256 of the exact body)
async function isFromRazorpay(body: string, signature: string | null): Promise<boolean> {
  const secret = Deno.env.get("RAZORPAY_WEBHOOK_SECRET");
  if (!secret || !signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const text = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", text.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const bytes = Uint8Array.from(signature.match(/../g)!, (h) => parseInt(h, 16));
  return crypto.subtle.verify("HMAC", key, bytes, text.encode(body));
}

// The person deleted their account: nothing to save, and trying again will not help.
// deno-lint-ignore no-explicit-any
function check(error: any) {
  if (error?.code === "23503") console.warn("User no longer exists", error.message);
  else if (error) throw error;
}

async function saveSubscription(id: string) {
  // Messages can arrive late or in the wrong order, so ask Razorpay how the plan is now.
  const sub: Subscription = await razorpay("GET", `subscriptions/${id}`);
  const userId = sub.notes?.user_id;
  if (sub.notes?.plan !== "cv_pro" || !userId) return;

  const { data: row, error } = await admin.from("cv_plans")
    .select("razorpay_subscription_id").eq("user_id", userId).maybeSingle();
  if (error) throw error;
  const isCurrent = row?.razorpay_subscription_id === sub.id;
  // News about an old, ended plan must not switch off a newer one.
  if (row?.razorpay_subscription_id && !isCurrent && sub.status !== "active") return;

  const { error: saveError } = await admin.from("cv_plans").upsert({
    user_id: userId,
    razorpay_subscription_id: sub.id,
    pro_status: sub.status,
    ...(sub.current_end ? { pro_until: new Date(sub.current_end * 1000).toISOString() } : {}),
    ...(isCurrent ? {} : { pro_cancelling: false }),
    updated_at: new Date().toISOString(),
  });
  check(saveError);
}

Deno.serve(async (req) => {
  const body = await req.text();
  if (!(await isFromRazorpay(body, req.headers.get("X-Razorpay-Signature")))) {
    return new Response("Bad signature", { status: 400 });
  }

  try {
    const event = JSON.parse(body);
    if (event.event === "order.paid") {
      // Plan 2: one CV template bought for £4.99
      const order = event.payload.order.entity;
      const { user_id, plan, template_id } = order.notes ?? {};
      if (plan === "template" && user_id && template_id) {
        const { error } = await admin.from("cv_template_purchases").upsert({
          user_id, template_id, razorpay_order_id: order.id, amount_pence: order.amount_paid,
        }, { onConflict: "user_id,template_id" });
        check(error);
      }
    } else if (event.event?.startsWith("subscription.")) {
      const sub: Subscription = event.payload.subscription.entity;
      await saveSubscription(sub.id);
      const payment = event.payload.payment?.entity;
      if (event.event === "subscription.charged" && sub.notes?.plan === "cv_pro" && payment) {
        // First payment and every monthly renewal (for the admin sales chart)
        const save = (user_id: string | null) =>
          admin.from("cv_pro_payments").upsert({
            payment_ref: payment.id,
            user_id,
            amount_pence: payment.amount,
            paid_at: new Date(payment.created_at * 1000).toISOString(),
          }, { onConflict: "payment_ref" });
        let { error } = await save(sub.notes.user_id ?? null);
        if (error?.code === "23503") ({ error } = await save(null)); // account deleted: still count the sale
        if (error) throw error;
      }
    }
    return new Response(JSON.stringify({ received: true }), { headers: { "Content-Type": "application/json" } });
  } catch (err) {
    console.error(err);
    return new Response("Webhook handler failed", { status: 500 }); // Razorpay will try again
  }
});
