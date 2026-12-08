// PFBS CRM — Supabase Edge Function "team-invite" (Arturo 12/7)
// When the Owner / Admin adds someone in Settings → Team (or a Warehouse login), the CRM calls this so the person's sign-in
// account exists right away — no trip to Supabase → Authentication → Add user. The CRM then emails them a sign-in code.
// Safe by design: only a signed-in Owner / Admin can call it, and it only creates accounts for emails already on the
// team list (team_members) or the warehouse logins. The service key is Supabase's own (provided to Edge Functions
// automatically); it never reaches the page or this repository.
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const caller = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') || '' } } });
    const { data: role } = await caller.rpc('my_role');
    if (!['Owner', 'Admin'].includes(String(role))) return json({ error: 'Only the Owner or an Admin can add people.' }, 403);

    const { email } = await req.json();
    const em = String(email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) return json({ error: 'That email doesn\'t look right.' }, 400);

    const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
    // only people the office already put on a list
    const [t, w] = await Promise.all([
      admin.from('team_members').select('email').eq('email', em).eq('active', true).maybeSingle(),
      admin.from('warehouse_logins').select('email').eq('email', em).maybeSingle(),
    ]);
    if (!t.data && !w.data) return json({ error: `${em} isn't on the team list or the warehouse logins.` }, 403);

    const { error } = await admin.auth.admin.createUser({ email: em, email_confirm: true });
    if (error && !/already|registered|exists/i.test(error.message)) return json({ error: error.message }, 500);
    return json({ ok: true, created: !error });
  } catch (e) {
    return json({ error: String((e as Error)?.message || e) }, 500);
  }
});
