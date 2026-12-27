# Payments with Razorpay: setup steps

- **AI CV Studio Pro:** 3 free checks, then £4.99 every month.
- **CV templates:** £3.99 each, paid once.

Do part A in Razorpay **Test Mode** (no real money). Part B needs a registered Indian business.

## A. Test it

**Do steps 1 to 4 before merging the pull request.** Until it is merged, the website keeps using the old Stripe functions.

1. **Razorpay keys.** Sign up at https://dashboard.razorpay.com and switch to **Test Mode**. Go to **Account & Settings → API Keys** and generate a key. Copy the Key ID and Key Secret.
2. **Database.** Supabase → **SQL Editor** → **New query**. Paste all of `supabase/migrations/20261228_razorpay.sql` → **Run**.
3. **Secrets.** Supabase → **Edge Functions** → **Secrets**. Never put these in GitHub or in a chat.

   | Name | Value |
   |---|---|
   | `RAZORPAY_KEY_ID` | Key ID (`rzp_test_...`) |
   | `RAZORPAY_KEY_SECRET` | Key Secret |
   | `RAZORPAY_WEBHOOK_SECRET` | a long password you make up |

4. **Three functions.** Supabase → **Edge Functions** → **Deploy a new function** → **Via Editor**. Use the folder name as the function name and paste its `index.ts`.

   | Function | Enforce JWT verification |
   |---|---|
   | `razorpay-checkout` | ON |
   | `razorpay-cancel` | ON |
   | `razorpay-webhook` | **OFF** (Razorpay has no Supabase login) |

   Then in Razorpay go to **Account & Settings → Webhooks → Add New Webhook**:
   - URL: `https://mjmbpjulosdywzperdhe.supabase.co/functions/v1/razorpay-webhook`
   - Secret: the same `RAZORPAY_WEBHOOK_SECRET`
   - Events: `order.paid` and every `subscription.` event

5. **Merge the pull request**, then buy one template and one Pro plan with Razorpay's [test cards](https://razorpay.com/docs/payments/payments/test-card-details). Try **Manage plan → Cancel my plan** too.

The £4.99 plan is made in Razorpay automatically the first time someone clicks Pay.
Razorpay may refuse pounds, even in Test Mode, until international payments are switched on for the account.

## B. Go live (after the business is registered)

1. Finish Razorpay's KYC with the business documents.
2. Ask for **international payments** (**Account & Settings → International payments**).
3. Ask Razorpay support to confirm **Subscriptions on foreign cards in GBP** for this account.
4. Check that **Automatic Capture** is on (**Account & Settings → Payments Capture**).
5. In **Live Mode**, make new API keys and a new webhook (same URL and events). Replace the three secrets in Supabase.
6. Clear the test sales **once, before the first real sale**. This deletes every template purchase and Pro plan saved so far:

   ```sql
   delete from public.cv_template_purchases;
   delete from public.cv_pro_payments;
   update public.cv_plans set razorpay_subscription_id = null, pro_status = null, pro_until = null, pro_cancelling = false;
   ```

7. Check that the business name and address on the Terms page match the registration.
8. Delete the four old functions in Supabase: `create-checkout`, `buy-template`, `billing-portal`, `stripe-webhook`.
