// PFBS CRM — Supabase Edge Function "whatsapp-webhook" (Arturo 12/9)
// Rigo sends Spanish voice notes / texts / photos to "PFBS Operaciones" on WhatsApp. This function:
//   GET  → Meta's verification handshake (hub.mode / hub.verify_token / hub.challenge)
//   POST → checks Meta's signature, answers 200 at once, then in the background: transcribes (OpenAI Whisper),
//          translates + reads the fields (Claude), matches the job, asks in Spanish for what's missing, and when the
//          report is done emails it to operations (Microsoft Graph) and says "Recibido ✅" back.
//   POST {"sweep":true} with header x-cron-secret (the every-2-minutes job) or a signed-in office user → finishes
//          reports nobody answered for 15 minutes (3 minutes when nothing is missing).
// Deploy with "Verify JWT" OFF (Meta can't send one): every call is checked here instead.
// Secrets (Supabase → Edge Functions → Secrets), never in the repo or the page:
//   WA_TOKEN, WA_PHONE_ID, WA_APP_SECRET, WA_VERIFY_TOKEN, OPENAI_API_KEY, ANTHROPIC_API_KEY,
//   MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET, MS_SENDER, WA_CRON_SECRET; optional CRM_URL, FIELD_MODEL, STT_MODEL, TTS_MODEL, TTS_VOICE
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { verifySignature, messagesOf } from './logic.ts';
import { handleMessage, sweep, type Deps } from './flow.ts';

const env = (k: string) => Deno.env.get(k) || '';
const GRAPH = 'https://graph.facebook.com/v21.0';
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const admin = () => createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });
const must = <T>(r: { data: T; error: any }) => { if (r.error) throw new Error(r.error.message); return r.data; };

function deps(): Deps {
  const sb = admin(); let msToken: { v: string; exp: number } | null = null;
  return {
    now: () => new Date(),
    crmUrl: env('CRM_URL') || 'https://apps.pfbservices.com/',
    db: {
      sender: async (phone) => (await sb.from('wa_senders').select('*').eq('phone', phone).maybeSingle()).data,
      claimMessage: async (waId, row) => { const r = await sb.from('wa_messages').insert({ wa_id: waId, ...row }); if (r.error && /duplicate|unique/i.test(r.error.message)) return false; if (r.error) throw new Error(r.error.message); return true; },
      updateMessage: async (waId, patch) => { await sb.from('wa_messages').update(patch).eq('wa_id', waId); },
      openReport: async (phone) => (await sb.from('field_reports').select('*').eq('sender_phone', phone).eq('status', 'collecting').order('last_msg_at', { ascending: false }).limit(1).maybeSingle()).data,
      lastFinal: async (phone, since) => (await sb.from('field_reports').select('*').eq('sender_phone', phone).eq('status', 'final').gte('finalized_at', since).order('finalized_at', { ascending: false }).limit(1).maybeSingle()).data,
      newReport: async (row) => must(await sb.from('field_reports').insert(row).select().single()),
      saveReport: async (id, patch) => must(await sb.from('field_reports').update(patch).eq('id', id).select().single()),
      dueReports: async (nowIso) => must(await sb.from('field_reports').select('*').eq('status', 'collecting').lt('due_at', nowIso).limit(20)) || [],
      visits: async (from, to) => must(await sb.from('visits').select('id,num,job_no,visit_date,end_date,techs,supervisor,address,status').eq('kind', 'job').lte('visit_date', to).or(`end_date.gte.${from},visit_date.gte.${from}`).limit(800)) || [],
      visitsByJobNo: async (jn) => (jn ? must(await sb.from('visits').select('id,num,job_no,visit_date,end_date,techs,supervisor,address,status').eq('job_no', jn).limit(50)) : []) || [],
      jobs: async (nums, jobNo) => { const out: any[] = [];
        if (nums.length) out.push(...(must(await sb.from('proposals').select('num,hcp_job,property,site_address,status').in('num', nums.slice(0, 300))) || []));
        const jn = String(jobNo || '').replace(/\D/g, ''); if (jn) out.push(...(must(await sb.from('proposals').select('num,hcp_job,property,site_address,status').eq('hcp_job', jn)) || []));
        return out; },
      upload: async (path, bytes, mime) => { must(await sb.storage.from('field-reports').upload(path, bytes, { contentType: mime, upsert: true }) as any); },
      signedUrl: async (path, secs) => (await sb.storage.from('field-reports').createSignedUrl(path, secs)).data?.signedUrl || null,
      settings: async () => (await sb.from('settings').select('data').limit(1).maybeSingle()).data?.data || {},
    },
    wa: {
      send: async (to, text) => { const r = await fetch(`${GRAPH}/${env('WA_PHONE_ID')}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${env('WA_TOKEN')}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body: text } }) }); if (!r.ok) throw new Error('WhatsApp send ' + r.status + ' ' + (await r.text()).slice(0, 200)); },
      sendAudio: async (to, bytes, mime) => {
        const fd = new FormData(); fd.append('messaging_product', 'whatsapp'); fd.append('type', mime); fd.append('file', new Blob([bytes], { type: mime }), 'pregunta.mp3');
        const up = await (await fetch(`${GRAPH}/${env('WA_PHONE_ID')}/media`, { method: 'POST', headers: { Authorization: `Bearer ${env('WA_TOKEN')}` }, body: fd })).json();
        if (!up?.id) throw new Error('WhatsApp audio upload: ' + (up?.error?.message || 'no id'));
        const r = await fetch(`${GRAPH}/${env('WA_PHONE_ID')}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${env('WA_TOKEN')}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'audio', audio: { id: up.id } }) }); if (!r.ok) throw new Error('WhatsApp audio ' + r.status + ' ' + (await r.text()).slice(0, 200)); },
      media: async (id) => { const meta = await (await fetch(`${GRAPH}/${id}`, { headers: { Authorization: `Bearer ${env('WA_TOKEN')}` } })).json();
        if (!meta?.url) throw new Error('WhatsApp media: no url');
        const f = await fetch(meta.url, { headers: { Authorization: `Bearer ${env('WA_TOKEN')}` } }); if (!f.ok) throw new Error('WhatsApp media ' + f.status);
        return { bytes: new Uint8Array(await f.arrayBuffer()), mime: meta.mime_type || f.headers.get('content-type') || 'application/octet-stream' }; },
    },
    tts: async (text) => { if (!env('OPENAI_API_KEY')) throw new Error('OPENAI_API_KEY is not set');
      const say = text.replace(/[✅📣🎙📷]/gu, '').replace(/#(\d)/g, 'número $1');
      const go = (model: string) => fetch('https://api.openai.com/v1/audio/speech', { method: 'POST', headers: { Authorization: `Bearer ${env('OPENAI_API_KEY')}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, voice: env('TTS_VOICE') || 'alloy', input: say, response_format: 'mp3', ...(model.startsWith('gpt') ? { instructions: 'Habla en español mexicano, claro, amable y a ritmo normal.' } : {}) }) });
      let r = await go(env('TTS_MODEL') || 'gpt-4o-mini-tts'); if (!r.ok) r = await go('tts-1');
      if (!r.ok) throw new Error('Text-to-speech ' + r.status + ' ' + (await r.text()).slice(0, 200));
      return { bytes: new Uint8Array(await r.arrayBuffer()), mime: 'audio/mpeg' }; },
    stt: async (bytes, mime) => { if (!env('OPENAI_API_KEY')) throw new Error('OPENAI_API_KEY is not set');
      const fd = new FormData(); fd.append('file', new Blob([bytes], { type: mime }), /ogg|opus/.test(mime) ? 'note.ogg' : /mp4|m4a|aac/.test(mime) ? 'note.m4a' : 'note.mp3');
      fd.append('model', env('STT_MODEL') || 'whisper-1'); fd.append('language', 'es');
      fd.append('prompt', 'Notas de campo de limpieza de ventanas y edificios: trabajo, número de trabajo, silla, bosun, andamio, columpio, cuerda, protectores de cuerda, elevador, lift, técnicos, horas, terminamos, regresar.');
      const r = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: `Bearer ${env('OPENAI_API_KEY')}` }, body: fd });
      const out = await r.json(); if (!r.ok) throw new Error('Speech-to-text: ' + (out?.error?.message || r.status)); return String(out.text || ''); },
    ai: async (prompt) => { const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST',
        headers: { 'x-api-key': env('ANTHROPIC_API_KEY'), 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({ model: env('FIELD_MODEL') || 'claude-sonnet-5-5', max_tokens: 2500, messages: [{ role: 'user', content: prompt }] }) });
      const out = await r.json(); if (!r.ok) throw new Error('Claude: ' + (out?.error?.message || r.status));
      return (out.content || []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n'); },
    mail: async (to, subject, html) => {
      if (!msToken || msToken.exp < Date.now()) { const fd = new URLSearchParams({ client_id: env('MS_CLIENT_ID'), client_secret: env('MS_CLIENT_SECRET'), grant_type: 'client_credentials', scope: 'https://graph.microsoft.com/.default' });
        const t = await (await fetch(`https://login.microsoftonline.com/${env('MS_TENANT_ID')}/oauth2/v2.0/token`, { method: 'POST', body: fd })).json();
        if (!t.access_token) throw new Error('Microsoft sign-in failed: ' + (t.error_description || t.error || '').slice(0, 200)); msToken = { v: t.access_token, exp: Date.now() + (t.expires_in - 60) * 1000 }; }
      const r = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(env('MS_SENDER'))}/sendMail`, { method: 'POST', headers: { Authorization: `Bearer ${msToken.v}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: { subject, body: { contentType: 'HTML', content: html }, toRecipients: to.map((a) => ({ emailAddress: { address: a } })), importance: /^URGENT/.test(subject) ? 'high' : 'normal' }, saveToSentItems: true }) });
      if (!r.ok) throw new Error('Email ' + r.status + ' ' + (await r.text()).slice(0, 200)); },
  };
}

// the office (signed in to the CRM) may run the sweep too, so reports finish even before the cron job is set up
async function roleOf(req: Request): Promise<string> {
  const auth = req.headers.get('Authorization') || ''; if (!auth.startsWith('Bearer ')) return '';
  const sb = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), { global: { headers: { Authorization: auth } } });
  const { data } = await sb.rpc('my_role'); return String(data || '');
}
async function officeUser(req: Request): Promise<boolean> { return ['Owner', 'Admin', 'Senior Estimator', 'Estimator', 'Accountant'].includes(await roleOf(req)); }

// Settings → WhatsApp field reports → "Connect WhatsApp" (Owner/Admin): checks the phone number ID and tells the
// WhatsApp Business Account to send its messages to this app (POST {waba}/subscribed_apps). Never returns the token.
async function waConnect(given?: string): Promise<any> {
  const G = 'https://graph.facebook.com/v21.0', T = env('WA_TOKEN'), H = { Authorization: `Bearer ${T}` };
  const out: any = { ok: false, steps: [] as string[] };
  if (!T || !env('WA_PHONE_ID')) { out.steps.push('WA_TOKEN or WA_PHONE_ID is missing in Supabase secrets.'); return out; }
  const ph = await (await fetch(`${G}/${env('WA_PHONE_ID')}?fields=display_phone_number,verified_name,code_verification_status,quality_rating`, { headers: H })).json();
  if (ph.error) { out.steps.push('Phone number ID check failed: ' + ph.error.message); return out; }
  out.phone = ph.display_phone_number; out.name = ph.verified_name; out.steps.push(`Phone number ID belongs to ${ph.display_phone_number} (${ph.verified_name || 'no name'}).`);
  // debug_token is read with the app's own token (app id | app secret), which always works; the system user token alone sometimes doesn't
  const app = await (await fetch(`${G}/app?access_token=${encodeURIComponent(T)}`)).json();
  const appTok = app?.id && env('WA_APP_SECRET') ? `${app.id}|${env('WA_APP_SECRET')}` : T;
  let dbg = await (await fetch(`${G}/debug_token?input_token=${encodeURIComponent(T)}&access_token=${encodeURIComponent(appTok)}`)).json();
  if (dbg?.error && appTok !== T) dbg = await (await fetch(`${G}/debug_token?input_token=${encodeURIComponent(T)}&access_token=${encodeURIComponent(T)}`)).json();
  if (dbg?.error) out.steps.push('Token check: ' + dbg.error.message);
  else if (dbg?.data && dbg.data.is_valid === false) out.steps.push('The WA_TOKEN is not valid any more: generate a new one.');
  const perms = (dbg?.data?.scopes || []) as string[];
  if (dbg?.data) out.steps.push('Token permissions: ' + (perms.join(', ') || 'none listed') + '.');
  if (dbg?.data && !perms.includes('whatsapp_business_management')) out.steps.push('The token is missing whatsapp_business_management: generate a new token for the system user and tick BOTH whatsapp_business_management and whatsapp_business_messaging, then save it as WA_TOKEN.');
  const wabas = [...new Set([...(given ? [String(given).replace(/\D/g, '')] : []), ...((dbg?.data?.granular_scopes) || []).filter((g: any) => /^whatsapp_business_(management|messaging)$/.test(g.scope)).flatMap((g: any) => g.target_ids || [])].filter(Boolean))] as string[];
  if (!wabas.length) { out.needWaba = true; out.steps.push('The token has no WhatsApp account attached. In Business settings → System users → Add assets, give it the WhatsApp account (full control), then generate a new token.'); return out; }
  for (const w of wabas) {
    const nums = await (await fetch(`${G}/${w}/phone_numbers?fields=id,display_phone_number`, { headers: H })).json();
    const owns = (nums.data || []).some((n: any) => String(n.id) === String(env('WA_PHONE_ID')));
    const typed = given && String(given).replace(/\D/g, '') === w;
    if (!owns && !typed) { out.steps.push(`WhatsApp account ${w}: not the one with this number${nums.error ? ' (' + nums.error.message + ')' : ''}, skipped.`); continue; }
    if (!owns) out.steps.push(`WhatsApp account ${w}: Meta didn't list this number under it${nums.error ? ' (' + nums.error.message + ')' : ''}; connecting anyway because you typed it.`);
    const sub = await (await fetch(`${G}/${w}/subscribed_apps`, { method: 'POST', headers: H })).json();
    if (sub.error) { out.steps.push(`WhatsApp account ${w}: could not connect: ${sub.error.message}`); continue; }
    const list = await (await fetch(`${G}/${w}/subscribed_apps`, { headers: H })).json();
    out.ok = true; out.steps.push(`WhatsApp account ${w} now sends its messages to: ${(list.data || []).map((a: any) => a?.whatsapp_business_api_data?.name || a?.name || 'app').join(', ') || 'this app'}.`);
  }
  if (!out.ok && !out.steps.some((x: string) => /could not/.test(x))) out.steps.push('None of the WhatsApp accounts on the token has this phone number ID. Check WA_PHONE_ID.');
  return out;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const url = new URL(req.url);
  if (req.method === 'GET') {   // Meta: Webhooks → Verify and save
    if (url.searchParams.get('hub.mode') === 'subscribe' && env('WA_VERIFY_TOKEN') && url.searchParams.get('hub.verify_token') === env('WA_VERIFY_TOKEN'))
      return new Response(url.searchParams.get('hub.challenge') || '', { status: 200 });
    return new Response('forbidden', { status: 403 });
  }
  if (req.method !== 'POST') return new Response('POST only', { status: 405 });
  const raw = await req.text();
  const sig = req.headers.get('x-hub-signature-256');
  if (!sig) {   // not from Meta: only the sweep is allowed
    let body: any = {}; try { body = JSON.parse(raw || '{}'); } catch (_) { /* */ }
    if (body.connect) { const r = await roleOf(req); if (!['Owner', 'Admin'].includes(r)) return json({ error: 'not allowed' }, 401);
      try { return json(await waConnect(body.waba)); } catch (e) { return json({ ok: false, steps: ['Error: ' + (e as Error)?.message] }); } }
    if (!body.sweep) return json({ error: 'not allowed' }, 401);
    const cron = env('WA_CRON_SECRET') && req.headers.get('x-cron-secret') === env('WA_CRON_SECRET');
    if (!cron && !(await officeUser(req))) return json({ error: 'not allowed' }, 401);
    return json({ finished: await sweep(deps()) });
  }
  if (!(await verifySignature(env('WA_APP_SECRET'), raw, sig))) return new Response('bad signature', { status: 401 });
  let body: any; try { body = JSON.parse(raw); } catch (_) { return new Response('ok'); }
  const d = deps();
  const msgs = messagesOf(body); console.log('meta post', msgs.length, 'message(s)', (body?.entry?.[0]?.changes?.[0]?.field) || '');
  const work = (async () => {
    for (const { msg, name } of msgs) { try { console.log('wa', msg.id, msg.type, await handleMessage(msg, name, d)); } catch (e) { console.error('wa message', msg.id, (e as Error)?.message); } }
    try { await sweep(d); } catch (e) { console.error('sweep', (e as Error)?.message); }
  })();
  // answer Meta right away; the work goes on in the background
  // @ts-ignore EdgeRuntime is Supabase's
  if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime.waitUntil) EdgeRuntime.waitUntil(work); else await work;
  return new Response('ok', { status: 200 });
});
