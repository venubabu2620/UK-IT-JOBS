# AI CV Studio Pro – setup steps

Plan 1: 3 free AI CV checks per account, then **£4.99 per month** for unlimited checks.
Do these steps once. Start in Stripe **test mode** (no real money), and switch to live mode when it all works.

## 1. Make a Stripe account (free)

1. Sign up at https://dashboard.stripe.com/register.
2. Keep the **Test mode** switch ON (top right) while testing.

## 2. Create the £4.99 monthly product in Stripe

1. Stripe → **Product catalogue** → **+ Add product**.
2. Name: `AI CV Studio Pro`. Price: `4.99`, currency **GBP**, **Recurring**, **Monthly**. Save.
3. Open the product and copy the **Price ID** (it starts with `price_`).

## 3. Create the database table in Supabase

1. Supabase → **SQL Editor** → **New query**.
2. Paste everything from `supabase/migrations/20261215_cv_pro_plan.sql` and click **Run**.

## 4. Add the three new back-end functions in Supabase

Supabase → **Edge Functions** → **Deploy a new function** → **Via Editor**. Make one function for each folder below. Use the folder name as the function name and paste its `index.ts`:

| Function name     | Code file                                         | "Enforce JWT verification" |
|-------------------|---------------------------------------------------|----------------------------|
| `create-checkout` | `supabase/functions/create-checkout/index.ts`     | ON (leave as is)           |
| `billing-portal`  | `supabase/functions/billing-portal/index.ts`      | ON (leave as is)           |
| `stripe-webhook`  | `supabase/functions/stripe-webhook/index.ts`      | **OFF** (Stripe has no Supabase login) |

(With the Supabase CLI instead: `supabase functions deploy create-checkout`, `supabase functions deploy billing-portal`, `supabase functions deploy stripe-webhook --no-verify-jwt`.)

## 5. Tell Stripe where to send "paid" messages (webhook)

1. Stripe → **Developers** → **Webhooks** → **Add endpoint**.
2. Endpoint URL: `https://mjmbpjulosdywzperdhe.supabase.co/functions/v1/stripe-webhook`
3. Events: `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`.
4. Save, then copy the **Signing secret** (starts with `whsec_`).

## 6. Turn on Stripe's "Manage plan" page

Stripe → **Settings** → **Billing** → **Customer portal** → click **Activate** (allow customers to cancel subscriptions and update payment methods).

## 7. Add the secret keys in Supabase (never in GitHub)

Supabase → **Edge Functions** → **Secrets** → add:

| Name                   | Value                                                   |
|------------------------|---------------------------------------------------------|
| `STRIPE_SECRET_KEY`    | Stripe → Developers → API keys → **Secret key** (`sk_test_...`) |
| `STRIPE_PRICE_CV_PRO`  | the Price ID from step 2 (`price_...`)                  |
| `STRIPE_WEBHOOK_SECRET`| the Signing secret from step 5 (`whsec_...`)            |
| `SITE_URL`             | `https://venubabu2620.github.io/UK-IT-JOBS`             |

## 8. Count free checks in the AI checker (`cv-analyser`)

Supabase → **Edge Functions** → **cv-analyser** → **Code**. Replace all of it with `supabase/functions/cv-analyser/index.ts` → **Deploy**. Leave JWT verification ON.

## 9. Test it (test mode)

1. Sign in on the site and open AI CV Studio. You should see "3 of 3 free CV checks left".
2. Run 3 checks. After the 3rd one, the £4.99 offer appears.
3. Click **Get AI CV Studio Pro** and pay with Stripe's test card `4242 4242 4242 4242`, any future date and any CVC.
4. Back on the site, you should see **⭐ PRO**. **Manage plan** opens Stripe's page, where you can cancel.

## 10. Go live

Switch Stripe to live mode. Then repeat steps 2, 5 and 6 in live mode, and replace the three Stripe secrets with the live ones (`sk_live_...`, the live `price_...` and the live `whsec_...`).

---

# Plan 2: CV templates (£3.99 each) – setup steps

You don't need a new Stripe product, because the price is set in the code. Your 4 secrets from Plan 1 are enough.

1. **Database:** Supabase → **SQL Editor** → **New query**. Paste `supabase/migrations/20261216_cv_template_purchases.sql` → **Run**.
2. **Two new functions:** Supabase → **Edge Functions** → **Deploy a new function** → **Via Editor**:
   - `buy-template`: paste `supabase/functions/buy-template/index.ts`. Leave JWT verification ON.
   - `download-template`: paste `supabase/functions/download-template/index.ts`. Leave JWT verification ON.
3. **Update the webhook:** open **stripe-webhook** → **Code**. Replace all of it with the new `supabase/functions/stripe-webhook/index.ts` → **Deploy**. JWT verification must stay OFF.
4. **Test:** open **CV Templates** on the site → **Buy £3.99** → pay with `4242 4242 4242 4242`. Back on the page, the card shows **✓ Yours** and a **Download** button.

## Use your own template files (optional)

1. Supabase → **Storage** → **New bucket**. Name it `cv-templates`, leave **Public bucket OFF**, and click **Save**.
2. Upload your Word files with these exact names:
   `software-engineer.docx`, `cloud-devops.docx`, `data-analyst.docx`, `cyber-security.docx`, `it-support.docx`
3. That's all. Buyers now get your file. To change one later, upload a new file with the same name (choose to overwrite it). If a file is missing, buyers get the built-in template.

## Admin page: Subscriptions & Sales

1. Supabase → **SQL Editor** → **New query**.
2. Paste everything from `supabase/migrations/20261216_admin_sales_overview.sql` and click **Run**.
3. Open the admin page → **Subscriptions & Sales**. Only admins can see this data.

## Admin Analytics: CV Pro sales per month

So the Analytics "Sales per month" chart can show CV Pro income, every paid CV Pro invoice is saved in a new table.

1. Supabase → **SQL Editor** → **New query** → paste everything from `supabase/migrations/20261216_cv_pro_payments.sql` → **Run**.
2. Supabase → **Edge Functions** → `stripe-webhook` → paste the new code from `supabase/functions/stripe-webhook/index.ts` → **Deploy**. Keep "Enforce JWT verification" OFF.
3. Stripe → **Developers** → **Webhooks** → your webhook → **Edit destination / Select events** → also tick **`invoice.paid`** → Save. (Do the same again later for the live-mode webhook.)

CV Pro payments are counted from this point on. Earlier payments are not added.
