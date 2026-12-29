import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': 'https://ukitjobs.co.uk',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, 'Content-Type': 'application/json' },
});

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!supabaseUrl || !anonKey || !serviceRoleKey) {
      return json({ error: 'Server configuration is incomplete. Set SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY.' }, 500);
    }

    const authHeader = req.headers.get('Authorization') || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
    if (!token) return json({ error: 'Sign-in required.' }, 401);

    // Validate the caller's JWT with Supabase Auth.
    const callerClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: callerResult, error: callerError } = await callerClient.auth.getUser(token);
    const caller = callerResult?.user;
    if (callerError || !caller) return json({ error: 'Your session is invalid or expired.' }, 401);

    // The service-role client is used only inside this server-side function.
    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: adminRecord, error: roleError } = await adminClient
      .from('admin_users')
      .select('role')
      .eq('user_id', caller.id)
      .maybeSingle();
    if (roleError) return json({ error: 'Could not verify administrator permissions.' }, 500);
    if (adminRecord?.role !== 'super_admin') return json({ error: 'Only Super Admin can access user management.' }, 403);

    const body = await req.json().catch(() => ({}));
    const action = body?.action;

    if (action === 'list') {
      const page = Math.max(1, Math.min(1000, Number.parseInt(String(body.page ?? '1'), 10) || 1));
      const perPage = Math.max(1, Math.min(100, Number.parseInt(String(body.perPage ?? '25'), 10) || 25));
      const { data, error } = await adminClient.auth.admin.listUsers({ page, perPage });
      if (error) return json({ error: error.message }, 400);
      const users = (data.users || []).map((u) => ({
        id: u.id,
        email: u.email ?? null,
        full_name: typeof u.user_metadata?.full_name === 'string'
          ? u.user_metadata.full_name
          : typeof u.user_metadata?.name === 'string' ? u.user_metadata.name : null,
        created_at: u.created_at,
        last_sign_in_at: u.last_sign_in_at ?? null,
        email_confirmed_at: u.email_confirmed_at ?? null,
        is_banned: Boolean(u.banned_until && new Date(u.banned_until).getTime() > Date.now()),
        banned_until: u.banned_until ?? null,
      }));
      return json({ users, page, perPage });
    }

    if (action === 'ban' || action === 'unban') {
      const id = String(body.id || '');
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
        return json({ error: 'A valid user ID is required.' }, 400);
      }
      if (id === caller.id) return json({ error: 'You cannot suspend your own Super Admin account.' }, 400);
      const { data: targetAdmin, error: targetError } = await adminClient
        .from('admin_users')
        .select('role')
        .eq('user_id', id)
        .maybeSingle();
      if (targetError) return json({ error: 'Could not check target account permissions.' }, 500);
      if (targetAdmin?.role === 'super_admin') return json({ error: 'A Super Admin account cannot be suspended from this screen.' }, 403);

      const { data, error } = await adminClient.auth.admin.updateUserById(id, {
        ban_duration: action === 'ban' ? '876000h' : 'none',
      });
      if (error) return json({ error: error.message }, 400);
      return json({ success: true, id: data.user.id, action });
    }

    return json({ error: 'Unsupported action.' }, 400);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : 'Unexpected server error.' }, 500);
  }
});
