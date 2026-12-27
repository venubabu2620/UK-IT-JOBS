// razorpay-cancel: stops the user's AI CV Studio Pro plan. They keep Pro until the end of
// the month they paid for. Called from "Manage plan" in ai-cv-studio.html with the user's login.
// Leave "Enforce JWT verification" ON.
// Secrets needed: RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET
import { createClient } from "npm:@supabase/supabase-js@2";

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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    if (!Deno.env.get("RAZORPAY_KEY_ID") || !Deno.env.get("RAZORPAY_KEY_SECRET")) {
      return json({ success: false, error: "Payments are not set up yet." }, 503);
    }
    const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    });
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return json({ success: false, error: "Please sign in first." }, 401);

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: plan, error: planError } = await admin.from("cv_plans").select("*").eq("user_id", user.id).maybeSingle();
    if (planError) throw planError;
    if (!plan?.razorpay_subscription_id) return json({ success: false, error: "No plan found for this account." }, 404);
    if (plan.pro_cancelling) return json({ success: true });

    const sub: Subscription = await razorpay("GET", `subscriptions/${plan.razorpay_subscription_id}`);
    const update: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (sub.status === "active") {
      await razorpay("POST", `subscriptions/${sub.id}/cancel`, { cancel_at_cycle_end: true });
      update.pro_cancelling = true;
    } else if (["pending", "halted"].includes(sub.status)) {
      // The last payment failed, so there is no paid month to finish.
      await razorpay("POST", `subscriptions/${sub.id}/cancel`, { cancel_at_cycle_end: false });
      update.pro_status = "cancelled";
    } else if (sub.status === "authenticated") {
      return json({ success: false, error: "Your plan is still being set up. Please try again in a few minutes." }, 409);
    } else {
      update.pro_status = sub.status; // already ended at Razorpay
    }
    const { error } = await admin.from("cv_plans").update(update).eq("user_id", user.id);
    if (error) throw error;
    return json({ success: true });
  } catch (err) {
    console.error(err);
    return json({ success: false, error: "Could not cancel. Please try again, or email us." }, 500);
  }
});
