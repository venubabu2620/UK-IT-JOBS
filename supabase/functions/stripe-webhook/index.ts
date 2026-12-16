// stripe-webhook: Stripe calls this after a payment, renewal or cancel.
// Plan 1: saves Pro status in cv_plans, and each paid CV Pro invoice in cv_pro_payments.
// Plan 2: saves bought templates in cv_template_purchases.
// Stripe events to send: checkout.session.completed, customer.subscription.created/updated/deleted, invoice.paid
// IMPORTANT: turn OFF "Enforce JWT verification" for this function (Stripe has no Supabase login).
// Secrets needed: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET
import Stripe from "npm:stripe@18";
import { createClient } from "npm:@supabase/supabase-js@2";

const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY") ?? "");
const cryptoProvider = Stripe.createSubtleCryptoProvider();
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

// Newer Stripe API versions keep the period end on the subscription item.
function periodEnd(sub: Stripe.Subscription): string | null {
  // deno-lint-ignore no-explicit-any
  const secs = (sub.items?.data?.[0] as any)?.current_period_end ?? (sub as any).current_period_end;
  return secs ? new Date(secs * 1000).toISOString() : null;
}

async function saveSubscription(sub: Stripe.Subscription, userIdHint?: string | null) {
  const customerId = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
  const userId = userIdHint ?? sub.metadata?.user_id ?? null;
  const fields = {
    stripe_customer_id: customerId,
    stripe_subscription_id: sub.id,
    pro_status: sub.status,
    pro_until: periodEnd(sub),
    updated_at: new Date().toISOString(),
  };
  if (userId) {
    const { error } = await admin.from("cv_plans").upsert({ user_id: userId, ...fields });
    if (error) throw error;
  } else {
    const { error } = await admin.from("cv_plans").update(fields).eq("stripe_customer_id", customerId);
    if (error) throw error;
  }
}

Deno.serve(async (req) => {
  const signature = req.headers.get("Stripe-Signature");
  const body = await req.text();
  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(
      body, signature ?? "", Deno.env.get("STRIPE_WEBHOOK_SECRET") ?? "", undefined, cryptoProvider,
    );
  } catch (err) {
    console.error("Bad signature", err);
    return new Response("Bad signature", { status: 400 });
  }

  try {
    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object as Stripe.Checkout.Session;
        // Plan 2: one CV template bought for £3.99
        if (session.mode === "payment" && session.metadata?.plan === "template" && session.payment_status === "paid") {
          const userId = session.client_reference_id ?? session.metadata?.user_id;
          const templateId = session.metadata?.template_id;
          if (userId && templateId) {
            const { error } = await admin.from("cv_template_purchases").upsert({
              user_id: userId, template_id: templateId, stripe_session_id: session.id, amount_pence: session.amount_total,
            }, { onConflict: "user_id,template_id" });
            if (error) throw error;
          }
          break;
        }
        if (session.mode === "subscription" && session.subscription) {
          const subId = typeof session.subscription === "string" ? session.subscription : session.subscription.id;
          const sub = await stripe.subscriptions.retrieve(subId);
          await saveSubscription(sub, session.client_reference_id);
        }
        break;
      }
      case "invoice.paid": {
        // CV Pro: first payment and every monthly renewal (for the admin sales chart)
        const invoice = event.data.object as Stripe.Invoice;
        if (!invoice.amount_paid) break; // skip £0 invoices
        const customerId = typeof invoice.customer === "string" ? invoice.customer : invoice.customer?.id ?? null;
        let userId: string | null = null;
        if (customerId) {
          const { data } = await admin.from("cv_plans").select("user_id").eq("stripe_customer_id", customerId).maybeSingle();
          userId = data?.user_id ?? null;
        }
        const paidSecs = invoice.status_transitions?.paid_at ?? invoice.created;
        const { error } = await admin.from("cv_pro_payments").upsert({
          stripe_invoice_id: invoice.id,
          user_id: userId,
          stripe_customer_id: customerId,
          amount_pence: invoice.amount_paid,
          paid_at: new Date(paidSecs * 1000).toISOString(),
        }, { onConflict: "stripe_invoice_id" });
        if (error) throw error;
        break;
      }
      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted":
        await saveSubscription(event.data.object as Stripe.Subscription);
        break;
    }
    return new Response(JSON.stringify({ received: true }), { headers: { "Content-Type": "application/json" } });
  } catch (err) {
    console.error(err);
    return new Response("Webhook handler failed", { status: 500 }); // Stripe will retry
  }
});
