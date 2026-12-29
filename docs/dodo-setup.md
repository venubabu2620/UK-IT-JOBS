# Payments with Dodo Payments: setup steps

- **AI CV Studio Pro:** 3 free checks, then £5.99 every month.
- **CV templates:** £4.99 each, paid once.

Dodo sells to the customer for us, takes care of UK VAT, and pays us the rest.

The pull request can be merged at any point. Until steps 1 to 6 are done and Dodo has approved the account, the Pay buttons say payments are not available.

1. **Products.** In Dodo, make two products in GBP, both with **Tax inclusive pricing** ticked:
   - `AI CV Studio Pro`: subscription, £5.99 every month
   - `IT CV template`: one-time payment, £4.99 (one product covers all 5 templates)
2. **Database.** Supabase → **SQL Editor** → **New query**. Paste all of `supabase/migrations/20261228_dodo.sql` → **Run**. Then the same with `20261229_limits_and_checkouts.sql`.
3. **Webhook.** Dodo → **Developer → Webhooks → Add endpoint**:
   - URL: `https://mjmbpjulosdywzperdhe.supabase.co/functions/v1/dodo-webhook`
   - Events: `payment.succeeded`, `refund.succeeded`, `dispute.accepted`, `dispute.lost` and every `subscription.` event
   - Copy the signing secret (`whsec_...`)
4. **Secrets.** Supabase → **Edge Functions → Secrets**. Never put the API key or webhook secret in GitHub or in a chat.

   | Name | Value |
   |---|---|
   | `DODO_API_KEY` | Dodo → Developer → API Keys (write access) |
   | `DODO_WEBHOOK_SECRET` | the signing secret from step 3 |
   | `DODO_PRODUCT_CV_PRO` | ID of AI CV Studio Pro (`pdt_...`) |
   | `DODO_PRODUCT_TEMPLATE` | ID of IT CV template (`pdt_...`) |
   | `SITE_URL` | `https://ukitjobs.co.uk` (already there) |

   To try it with pretend money, use test keys and test products, and add `DODO_MODE` = `test`. Delete `DODO_MODE` to go live.
5. **Three functions.** Supabase → **Edge Functions → Deploy a new function → Via Editor**. Use the folder name as the function name and paste its `index.ts`.

   | Function | Enforce JWT verification |
   |---|---|
   | `dodo-checkout` | ON |
   | `dodo-portal` | ON |
   | `dodo-webhook` | **OFF** (Dodo has no Supabase login) |
6. **Cancelling.** Dodo → **Settings → Subscriptions → Customer Portal**: turn **Allow Immediate Cancellation** off and leave **Allow Cancellation at Next Billing Date** on. Our Terms say members keep Pro until the end of the paid month.
7. **Wait for Dodo's approval.** Live payments do not work before that.
8. Clear the old Stripe test sales **once, before the first real sale**. This deletes every template purchase and Pro plan saved so far:

   ```sql
   delete from public.cv_template_purchases;
   delete from public.cv_pro_payments;
   update public.cv_plans set pro_status = null, pro_until = null, pro_cancelling = false;
   ```

9. Buy one template and one Pro plan, and cancel the plan with **Manage plan**. Before you pay, go back once and press Pay again: the same payment page must open. Then refund the template in Dodo: it must be locked again on the website.
10. Delete the old functions in Supabase: `create-checkout`, `buy-template`, `billing-portal`, `stripe-webhook`.

## Refunds

Give refunds in Dodo. The website follows by itself: a full refund locks the template again and takes the sale out of the Team Portal; a part refund only lowers the amount. A refund does not stop a Pro plan, so cancel the plan in Dodo too.

## UK rules for monthly plans, from 1 January 2027

These apply to people who start Pro from that day. The key facts are already beside the Pay button. Ask Dodo who sends the reminder about every 6 months and the message when a plan ends. If Dodo does not, we must send them.
