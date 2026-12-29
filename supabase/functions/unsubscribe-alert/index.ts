import "@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

Deno.serve(async (req) => {
  try {
    const url = new URL(req.url);
    const token = url.searchParams.get("token");

    const html = (title: string, message: string, status = 200) => {
      return new Response(
        `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
</head>
<body style="font-family:Arial,sans-serif;background:#f8fafc;padding:40px;text-align:center;">
  <div style="max-width:500px;margin:40px auto;background:white;padding:40px;border-radius:16px;box-shadow:0 4px 20px rgba(0,0,0,.08);">
    <div style="font-size:48px;">&#x2705;</div>
    <h1 style="color:#0f172a;">${title}</h1>
    <p style="color:#64748b;">${message}</p>
  </div>
</body>
</html>`,
        {
          status,
          headers: {
            "Content-Type": "text/html; charset=UTF-8",
          },
        }
      );
    };

    if (!token) {
      return html(
        "Invalid unsubscribe link",
        "No unsubscribe token was provided.",
        400
      );
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const { data, error } = await supabase
      .from("job_alerts")
      .update({ active: false })
      .eq("unsubscribe_token", token)
      .select("id");

    if (error) {
      console.error("Unsubscribe error:", error);
      return html(
        "Something went wrong",
        "Please try again later.",
        500
      );
    }

    if (!data || data.length === 0) {
      return html(
        "Alert not found",
        "This unsubscribe link may be invalid or expired.",
        404
      );
    }

return new Response(null, {
  status: 302,
  headers: {
    "Location": "https://venubabu2620.github.io/UK-IT-JOBS/unsubscribed.html",
  },
});

  } catch (error) {
    console.error("Unexpected error:", error);

    return html(
      "Something went wrong",
      "Please try again later.",
      500
    );
  }
});
