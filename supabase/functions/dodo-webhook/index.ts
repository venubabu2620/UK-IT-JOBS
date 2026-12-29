// dodo-webhook: Dodo calls this after a payment, renewal or cancel.
// Plan 1: saves Pro status in cv_plans, and each £5.99 payment in cv_pro_payments.
// Plan 2: saves bought templates in cv_template_purchases.
// Refunds and lost card disputes: takes the sale (and the template) away again.
// Events to tick in Dodo: payment.succeeded, refund.succeeded, dispute.accepted, dispute.lost,
// and every "subscription." event.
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

type Payment = {
  payment_id: string;
  subscription_id?: string | null;
  total_amount: number;
  created_at: string;
  customer: { customer_id: string };
  metadata?: { user_id?: string; plan?: string; template_id?: string };
  refund_status?: "partial" | "full" | null;
  refunds: { status: string; amount: number | null }[];
  disputes: { dispute_status: string }[];
};

// After a refund they may buy it again, so forget the paid checkout page.
async function forgetCheckout(userId: string | undefined, item: string) {
  if (!userId) return;
  const { error } = await admin.from("open_checkouts").delete().eq("user_id", userId).eq("item", item);
  if (error) throw error;
}

// Messages can arrive late or in the wrong order, so ask Dodo how the payment is now:
// how much of it is left after refunds?
async function savePayment(id: string) {
  const payment: Payment = await dodo("GET", `payments/${id}`);
  const lost = payment.refund_status === "full" ||
    payment.disputes.some((d) => ["dispute_accepted", "dispute_lost"].includes(d.dispute_status));
  const refunded = payment.refunds.filter((r) => r.status === "succeeded").reduce((sum, r) => sum + (r.amount ?? 0), 0);
  const amount = lost ? 0 : payment.total_amount - refunded;
  if (payment.subscription_id) {
    // CV Pro: first payment and every monthly renewal (for the admin sales chart)
    if (amount <= 0) { // refunded, or £0 such as a card change
      const { error } = await admin.from("cv_pro_payments").delete().eq("payment_ref", id);
      if (error) throw error;
      if (payment.total_amount) await forgetCheckout(payment.metadata?.user_id, "cv_pro");
      return;
    }
    const { data: row, error } = await admin.from("cv_plans")
      .select("*").eq("dodo_customer_id", payment.customer.customer_id).maybeSingle();
    if (error) throw error;
    const { error: saveError } = await admin.from("cv_pro_payments").upsert({
      payment_ref: id,
      user_id: row?.user_id ?? null,
      amount_pence: amount,
      paid_at: payment.created_at,
    }, { onConflict: "payment_ref" });
    if (saveError) throw saveError;
    return;
  }
  // One CV template bought for £4.99
  const { user_id, plan, template_id } = payment.metadata ?? {};
  if (plan !== "template" || !user_id || !template_id) return;
  if (amount <= 0) {
    const { error } = await admin.from("cv_template_purchases").delete().eq("dodo_payment_id", id);
    if (error) throw error;
    return await forgetCheckout(user_id, template_id);
  }
  // The first payment stays the one that counts. If someone managed to pay twice, refunding the
  // second payment then leaves the template unlocked.
  const { error } = await admin.from("cv_template_purchases").upsert({
    user_id, template_id, dodo_payment_id: id, amount_pence: amount,
  }, { onConflict: "user_id,template_id", ignoreDuplicates: true });
  // 23503: the person deleted their account, so there is nobody to unlock it for.
  if (error) {
    if (error.code !== "23503") throw error;
    return;
  }
  const { error: amountError } = await admin.from("cv_template_purchases").update({ amount_pence: amount }).eq("dodo_payment_id", id);
  if (amountError) throw amountError;
}

Deno.serve(async (req) => {
  const body = await req.text();
  if (!(await isFromDodo(req, body))) return new Response("Bad signature", { status: 400 });
  try {
    const { type, data } = JSON.parse(body);
    if (["payment.succeeded", "refund.succeeded", "dispute.accepted", "dispute.lost"].includes(type)) {
      await savePayment(data.payment_id);
    } else if (type?.startsWith("subscription.")) await saveSubscription(data.subscription_id);
    return new Response(JSON.stringify({ received: true }), { headers: { "Content-Type": "application/json" } });
  } catch (err) {
    console.error(err);
    return new Response("Webhook handler failed", { status: 500 }); // Dodo will try again
  }
});
