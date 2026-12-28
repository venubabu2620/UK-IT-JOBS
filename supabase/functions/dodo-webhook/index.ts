// dodo-webhook: Dodo calls this after a payment, renewal or cancel.
// Plan 1: saves Pro status in cv_plans, and each £5.99 payment in cv_pro_payments.
// Plan 2: saves bought templates in cv_template_purchases.
// Events to tick in Dodo: payment.succeeded, and every "subscription." event.
// IMPORTANT: turn OFF "Enforce JWT verification" for this function (Dodo has no Supabase login).
// Secrets needed: DODO_API_KEY, DODO_WEBHOOK_SECRET
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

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

// Was this message really sent by Dodo, in the last 5 minutes?
// Signature = HMAC-SHA256 of "id.timestamp.body" (standardwebhooks.com).
async function isFromDodo(req: Request, body: string): Promise<boolean> {
  const secret = Deno.env.get("DODO_WEBHOOK_SECRET");
  const id = req.headers.get("webhook-id");
  const time = req.headers.get("webhook-timestamp");
  const signatures = req.headers.get("webhook-signature");
  if (!secret || !id || !time || !signatures) return false;
  if (!(Math.abs(Date.now() / 1000 - Number(time)) < 300)) return false;

  const bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    "raw", bytes(secret.replace(/^whsec_/, "")), { name: "HMAC", hash: "SHA-256" }, false, ["verify"],
  );
  const signed = new TextEncoder().encode(`${id}.${time}.${body}`);
  for (const part of signatures.split(" ")) {
    const [version, value] = part.split(",");
    if (version !== "v1" || !value) continue;
    try {
      if (await crypto.subtle.verify("HMAC", key, bytes(value), signed)) return true;
    } catch { /* not base64: ignore it */ }
  }
  return false;
}

async function saveSubscription(id: string) {
  // Messages can arrive late or in the wrong order, so ask Dodo how the plan is now.
  const sub: Subscription = await dodo("GET", `subscriptions/${id}`);
  const { data: row, error } = await admin.from("cv_plans")
    .select("*").eq("dodo_customer_id", sub.customer.customer_id).maybeSingle();
  if (error) throw error;
  if (!row) return console.warn("No user for this Dodo customer", sub.customer.customer_id);
  // News about an old, ended plan must not switch off a newer one.
  if (row.dodo_subscription_id && row.dodo_subscription_id !== id && sub.status !== "active") return;

  const { error: saveError } = await admin.from("cv_plans").update({
    dodo_subscription_id: id,
    pro_status: sub.status,
    pro_until: sub.next_billing_date,
    pro_cancelling: sub.cancel_at_next_billing_date,
    updated_at: new Date().toISOString(),
  }).eq("user_id", row.user_id);
  if (saveError) throw saveError;
}

// deno-lint-ignore no-explicit-any
async function savePayment(payment: any) {
  if (payment.subscription_id) {
    // CV Pro: first payment and every monthly renewal (for the admin sales chart)
    if (!payment.total_amount) return; // skip £0, such as a card change
    const { data: row, error } = await admin.from("cv_plans")
      .select("*").eq("dodo_customer_id", payment.customer.customer_id).maybeSingle();
    if (error) throw error;
    const { error: saveError } = await admin.from("cv_pro_payments").upsert({
      payment_ref: payment.payment_id,
      user_id: row?.user_id ?? null,
      amount_pence: payment.total_amount,
      paid_at: payment.created_at,
    }, { onConflict: "payment_ref" });
    if (saveError) throw saveError;
    return;
  }
  // One CV template bought for £4.99
  const { user_id, plan, template_id } = payment.metadata ?? {};
  if (plan !== "template" || !user_id || !template_id) return;
  const { error } = await admin.from("cv_template_purchases").upsert({
    user_id, template_id, dodo_payment_id: payment.payment_id, amount_pence: payment.total_amount,
  }, { onConflict: "user_id,template_id" });
  // 23503: the person deleted their account, so there is nobody to unlock it for.
  if (error && error.code !== "23503") throw error;
}

Deno.serve(async (req) => {
  const body = await req.text();
  if (!(await isFromDodo(req, body))) return new Response("Bad signature", { status: 400 });
  try {
    const { type, data } = JSON.parse(body);
    if (type === "payment.succeeded") await savePayment(data);
    else if (type?.startsWith("subscription.")) await saveSubscription(data.subscription_id);
    return new Response(JSON.stringify({ received: true }), { headers: { "Content-Type": "application/json" } });
  } catch (err) {
    console.error(err);
    return new Response("Webhook handler failed", { status: 500 }); // Dodo will try again
  }
});
