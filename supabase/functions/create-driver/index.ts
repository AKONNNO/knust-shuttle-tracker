// Admin-only: create a driver user account (email confirmed) and set role='driver'.
// verify_jwt is false, so we verify the caller's JWT + admin role ourselves.
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
// Pinned intentionally to the app's client version (see package.json) so
// edge runtime and browser share the same Supabase client API.
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.2/+esm";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Content-Type": "application/json",
};

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } }
);

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: corsHeaders,
      });
    }

    const token = authHeader.replace("Bearer ", "");
    const {
      data: { user },
      error: userErr,
    } = await supabase.auth.getUser(token);
    if (userErr || !user) {
      console.error("[create-driver] invalid token", { error: userErr?.message });
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: corsHeaders,
      });
    }

    const { data: profile } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .maybeSingle();
    if (profile?.role !== "admin") {
      return new Response(JSON.stringify({ error: "Forbidden: admin only" }), {
        status: 403,
        headers: corsHeaders,
      });
    }

    const body = await req.json();
    const email: string | undefined = body?.email;
    const password: string | undefined = body?.password;
    const full_name: string | undefined = body?.full_name;

    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return new Response(JSON.stringify({ error: "A valid email is required" }), {
        status: 400,
        headers: corsHeaders,
      });
    }
    if (!password || String(password).length < 6) {
      return new Response(JSON.stringify({ error: "Password must be at least 6 characters" }), {
        status: 400,
        headers: corsHeaders,
      });
    }

    // `admin_created: true` lets the handle_new_user trigger bypass the campus
    // domain allowlist (a driver may legitimately have a non-campus email). It
    // never grants a privileged role by itself — the trigger still creates a
    // student profile, and this function promotes it to driver below.
    const { data: created, error: createErr } = await supabase.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: full_name ?? null, admin_created: true },
    });
    if (createErr) {
      console.error("[create-driver] createUser failed", { error: createErr.message });
      const duplicate =
        (createErr as { code?: string }).code === "email_exists" ||
        /already (been )?registered/i.test(createErr.message);
      return new Response(
        JSON.stringify({
          error: duplicate
            ? "This email already has an account. Use 'Reset password' for that user, or promote the existing account to Driver from the role menu."
            : createErr.message,
        }),
        { status: duplicate ? 409 : 400, headers: corsHeaders }
      );
    }

    // The handle_new_user trigger creates the profile as 'student'; promote to driver.
    const { error: roleErr } = await supabase
      .from("profiles")
      .update({ role: "driver", full_name: full_name ?? null })
      .eq("id", created.user.id);
    if (roleErr) {
      console.error("[create-driver] role update failed", { error: roleErr.message });
    }

    console.log("[create-driver] created", { id: created.user.id, email });
    return new Response(
      JSON.stringify({ ok: true, id: created.user.id, email: created.user.email }),
      { status: 200, headers: corsHeaders }
    );
  } catch (err) {
    console.error("[create-driver] unexpected", { error: String(err) });
    return new Response(JSON.stringify({ error: "Internal error" }), {
      status: 500,
      headers: corsHeaders,
    });
  }
});
