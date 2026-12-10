// ONE-FILE COPY for pasting into the Supabase dashboard editor (built from whatsapp-webhook/logic.ts + flow.ts + index.ts).
// Edit the three files in ../whatsapp-webhook, not this one; rebuild with tests/build-wa-single.py.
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

// ---- logic.ts ----
// PFBS CRM — WhatsApp field reports: the parts with no network or database in them, so the tests can run them
// (tests/wa.test.mjs). index.ts wires them to Meta, Supabase, the speech-to-text service, Claude and Microsoft Graph.

export type Fields = {
  job_no?: string | null; address?: string | null;
  status?: 'completed' | 'partial' | 'return' | null; remaining?: string | null;
  next?: { materials?: string[]; equipment?: string[]; techs?: number | null; hours?: number | null; access?: string | null };
  issues?: { safety?: string[]; equipment?: string[]; property?: string[]; none?: boolean };
  crew?: { techs?: number | null; hours_each?: number | null; total_hours?: number | null; names?: string[] };
  client_requests?: string[]; urgent?: boolean; urgent_items?: string[];
  kind?: 'update' | 'report' | null;   // update = mid-job note / asking for something; report = end of the day or job
  needs_now?: string[]; needs_now_es?: string[]; needs_now_sent?: string[];   // things the crew needs TODAY (emailed at once, once each)
  english?: string; summary_en?: string; resumen_es?: string;
};
export type Visit = { id: string; num: string | null; job_no?: string | null; visit_date: string; end_date?: string | null;
  techs?: string[]; supervisor?: string | null; address?: string | null; status?: string };
export type Job = { num: string; hcp_job?: string | null; property?: string | null; site_address?: string | null; status?: string };

export const QUIET_DONE_MIN = 3;      // complete: wait a little for a last photo
export const QUIET_OPEN_MIN = 5;      // a question is open: wait this long for an answer, then send what we have (Settings → fieldWaitMin)

export const normPhone = (p: unknown) => String(p ?? '').replace(/\D/g, '');

// Meta signs the raw body with the app secret: X-Hub-Signature-256: sha256=<hex>
export async function verifySignature(secret: string, raw: string, header: string | null): Promise<boolean> {
  if (!secret || !header || !header.startsWith('sha256=')) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw)));
  const want = Array.from(sig).map((b) => b.toString(16).padStart(2, '0')).join('');
  const got = header.slice(7).toLowerCase();
  if (got.length !== want.length) return false;
  let diff = 0; for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

// the messages inside one webhook call
export function messagesOf(body: any): { msg: any; name: string | null }[] {
  const out: { msg: any; name: string | null }[] = [];
  for (const e of body?.entry || []) for (const c of e?.changes || []) {
    const v = c?.value || {}; const names = new Map((v.contacts || []).map((k: any) => [normPhone(k.wa_id), k?.profile?.name || null]));
    for (const m of v.messages || []) out.push({ msg: m, name: (names.get(normPhone(m.from)) as string) ?? null });
  }
  return out;
}

const DAY = 86400000;
// California dates (the crews' "today")
export function laDate(d: Date): string {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  return p; // YYYY-MM-DD
}
export const addDays = (s: string, n: number) => new Date(Date.parse(s + 'T12:00:00Z') + n * DAY).toISOString().slice(0, 10);

// street key: "1 Post St. 38th floor San Francisco" and "1 post street" → "1 POST"
export function streetKey(a: unknown): string {
  const t = String(a ?? '').toUpperCase().replace(/\n/g, ' ').replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  const m = t.match(/\b(\d{1,6})\s+(?:(?:N|S|E|W|NORTH|SOUTH|EAST|WEST)\s+)?([A-Z0-9]+)/);
  return m ? `${m[1]} ${m[2]}` : '';
}
const onDay = (v: Visit, d: string) => v.visit_date <= d && (v.end_date || v.visit_date) >= d;
const crewOn = (v: Visit, name: string | null | undefined) => !!name && (v.supervisor === name || (v.techs || []).includes(name));

export type Match = { num?: string; visit?: Visit; candidate?: string; candidateVisit?: Visit; why: string; notFound?: string };
// Job # first, then the address against today's / upcoming visits, then "his only job today" (that one is only proposed, never assumed)
export function matchJob(o: { jobNo?: string | null; address?: string | null; crewName?: string | null; today: string; visits: Visit[]; jobs: Job[] }): Match {
  const jn = String(o.jobNo ?? '').replace(/\D/g, '');
  const vis = o.visits.filter((v) => v.num && !['Cancelled', 'Skipped'].includes(v.status || ''));
  const nearest = (L: Visit[]) => [...L].sort((a, b) => Math.abs(Date.parse(a.visit_date) - Date.parse(o.today)) - Math.abs(Date.parse(b.visit_date) - Date.parse(o.today)))[0];
  if (jn) {
    const byVisit = vis.filter((v) => String(v.job_no || '') === jn);
    const job = o.jobs.find((j) => String(j.hcp_job || '') === jn) || (byVisit[0] && o.jobs.find((j) => j.num === byVisit[0].num));
    const num = byVisit[0]?.num || job?.num;
    if (num) return { num, visit: nearest(byVisit.length ? byVisit : vis.filter((v) => v.num === num)), why: `Job #${jn}` };
    return { why: 'job # not found', notFound: jn };
  }
  const key = streetKey(o.address);
  if (key) {
    const near = vis.filter((v) => v.visit_date >= addDays(o.today, -2) && v.visit_date <= addDays(o.today, 14));
    const jobAddr = (v: Visit) => { const j = o.jobs.find((x) => x.num === v.num); return [v.address, j?.site_address, j?.property]; };
    const hits = near.filter((v) => jobAddr(v).some((a) => streetKey(a) === key));
    const nums = [...new Set(hits.map((v) => v.num as string))];
    if (nums.length === 1) return { num: nums[0], visit: nearest(hits), why: `address ${key}` };
    if (nums.length > 1) { const today = hits.filter((v) => onDay(v, o.today)); const tn = [...new Set(today.map((v) => v.num as string))];
      if (tn.length === 1) return { candidate: tn[0], candidateVisit: today[0], why: `address ${key}, several jobs; one today` };
      return { why: `address ${key} matches ${nums.length} jobs` }; }
  }
  const mine = vis.filter((v) => onDay(v, o.today) && crewOn(v, o.crewName));
  const mn = [...new Set(mine.map((v) => v.num as string))];
  if (mn.length === 1) return { candidate: mn[0], candidateVisit: mine[0], why: `${o.crewName}'s only job today` };
  return { why: mn.length ? `${o.crewName} has ${mn.length} jobs today` : 'no match' };
}

export const isYes = (t: string) => /^\s*(s[ií]|sip|yes|correcto|claro|as[ií] es|ese mero|ese|afirmativo|ok)(?!\p{L})/iu.test(t || '');
export const isNo = (t: string) => /^\s*(no|nel|nop|negativo|otro)(?!\p{L})/iu.test(t || '');

// what's still missing: job, status, hours, issues (in that order).
// A mid-job update (still working, asking for material…) only needs the job: hours and problems are asked only when he
// says the job is finished or they have to come back (Arturo 12/10: "it keeps asking how many techs when I only need soap").
export const isUpdate = (f: Fields) => f.kind === 'update' || f.status === 'partial' || (!!f.needs_now?.length && f.status !== 'completed' && f.status !== 'return');
export function missingOf(f: Fields, hasJob: boolean): string[] {
  const m: string[] = [];
  if (!hasJob) m.push('job');
  if (isUpdate(f)) return m;
  if (!f.status) m.push('status');
  const c = f.crew || {};
  if (!(c.techs && (c.hours_each || c.total_hours))) m.push('hours');
  const i = f.issues || {};
  if (!i.none && !(i.safety?.length || i.equipment?.length || i.property?.length)) m.push('issues');
  return m;
}
export const QUESTIONS: Record<string, string> = {
  job: '¿Cuál es el número de trabajo (Job #) o la dirección del edificio?',
  status: '¿Terminaron el trabajo, quedó a medias, o hay que regresar?',
  hours: '¿Cuántos técnicos fueron y cuántas horas trabajaron?',
  issues: '¿Hubo algún problema en el edificio o con el equipo? Si no, responde "no".',
};
export function nextQuestion(missing: string[], asked: string[]): string | null {
  for (const k of missing) if (!asked.includes(k)) return k;
  return null;
}
// "¿Es el trabajo #12345 en 1 Post St?" — the address only, never the client's name, phone or email
export function confirmQuestion(jobNo: string | null | undefined, addr: string | null | undefined): string {
  const a = String(addr || '').split('\n')[0].split(',')[0].trim();
  return `¿Es el trabajo${jobNo ? ' #' + jobNo : ''}${a ? ' en ' + a : ''}? Responde sí o no.`;
}
export const dueAt = (missing: string[], now: Date, openMin = QUIET_OPEN_MIN) => new Date(now.getTime() + (missing.length ? openMin : QUIET_DONE_MIN) * 60000);
export const waitMinOf = (s: Record<string, any> | null | undefined) => { const n = Number(s?.fieldWaitMin); return n >= 1 && n <= 60 ? n : QUIET_OPEN_MIN; };

// the short Spanish "got it" back to the tech: job # + what the next visit needs; nothing about the client
export function confirmEs(f: Fields, jobNo: string | null | undefined, missing: string[]): string {
  const head = jobNo ? `Recibido ✅ Trabajo #${jobNo}` : 'Recibido ✅ La oficina va a revisar a qué trabajo pertenece';
  const body = String(f.resumen_es || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  const miss = missing.filter((k) => k !== 'job').map((k) => ({ status: 'estado del trabajo', hours: 'horas', issues: 'problemas' } as Record<string, string>)[k]).filter(Boolean);
  return `${head}${body ? ': ' + body : '.'}${miss.length ? `\n(No se reportó: ${miss.join(', ')}.)` : ''}`;
}

export function parseJson(text: string): any {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) throw new Error('no JSON in the AI answer');
  return JSON.parse(m[0]);
}

// the prompt for Claude: translate + pull the fields out of everything the tech said so far
export function aiPrompt(transcript: string, ctx: { today: string; crewName?: string | null; jobs?: string }): string {
  return `You read field notes from a window-cleaning / building-services crew lead at PF Building Services (Bay Area).
He speaks Spanish (voice notes, transcribed, may have errors) or types. Today is ${ctx.today}. Sender's crew name: ${ctx.crewName || 'unknown'}.
${ctx.jobs ? `Jobs he may be talking about (Job # · address): ${ctx.jobs}` : ''}
Everything he has sent so far, oldest first (later messages answer our follow-up questions and can correct earlier ones):
"""
${transcript}
"""
Reply with JSON only, no other text. Use null / [] when he did not say it. Never invent anything.
{"job_no":"digits of the Job # he said, latest mention, or null","address":"the street address he said, or null",
 "kind":"update" if this is a quick note while the job is still going (still working, asking for material or help, a heads-up), "report" if he is reporting the end of the day or of the job,
 "status":"completed" | "partial" | "return" | null  (still working / job in progress / quedó a medias = "partial"),
 "remaining":"in English: what is left to do, or null",
 "next":{"materials":["English"],"equipment":["English, e.g. 1 extra bosun chair, rope protectors"],"techs":number|null,"hours":number|null,"access":"English or null"},
 "issues":{"safety":["English"],"equipment":["damaged / worn equipment, English"],"property":["damage or problems at the building, English"],"none":true if he said there were no problems},
 "crew":{"techs":number|null,"hours_each":number|null,"total_hours":number|null,"names":["names he mentioned for the crew"]},
 "client_requests":["anything the client / building asked for on site (possible new work), English"],
 "urgent":true if anything is a safety issue, broken equipment, property damage or needs action today,
 "urgent_items":["English"],
 "needs_now":["English: what the crew needs TODAY to keep working right now, e.g. ran out of chemical, need more rope, need one more tech, the lift was not delivered. Short, one item each. [] if nothing"],
 "needs_now_es":["the same items in short simple Spanish, same order"],
 "english":"a clean, faithful English translation of everything he said, in order",
 "summary_en":"2–3 sentence English summary for operations",
 "resumen_es":"one short sentence in simple Spanish for the crew lead: what the next visit needs (or 'todo listo' if nothing). No client names."}`;
}

// a field from the newest analysis wins, but an empty one never wipes what we already had
export function mergeFields(old: Fields, nu: Fields): Fields {
  const pick = (a: any, b: any) => (b === null || b === undefined || (Array.isArray(b) && !b.length) || b === '' ? a : b);
  const out: any = { ...old };
  for (const k of Object.keys(nu || {}) as (keyof Fields)[]) {
    const a: any = (old as any)[k], b: any = (nu as any)[k];
    if (b && typeof b === 'object' && !Array.isArray(b)) { out[k] = { ...(a || {}) }; for (const kk of Object.keys(b)) out[k][kk] = pick(a?.[kk], b[kk]); }
    else out[k] = pick(a, b);
  }
  return out;
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as Record<string, string>)[c]);
const STATUS: Record<string, string> = { completed: 'Completed', partial: 'Partially completed', return: 'Needs a return visit' };
const MISS: Record<string, string> = { job: 'which job', status: 'job status', hours: 'crew & hours', issues: 'issues on site' };

// "NEEDS NOW": a short email the moment the crew says they need something today (the full report follows later)
export function needsNowEmail(r: { items: string[]; jobNo?: string | null; property?: string | null; address?: string | null; sender?: string | null; said?: string; crmUrl?: string }) {
  const what = r.items.join(', ');
  const subject = `NEEDS NOW: Job #${r.jobNo || '?'} - ${what.length > 70 ? what.slice(0, 67) + '…' : what}`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#111;max-width:720px">
<div style="background:#E65100;color:#fff;padding:10px 14px;border-radius:6px;margin-bottom:12px"><b>NEEDS NOW</b> — the crew needs this today<ul style="margin:6px 0 0">${r.items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>
<p>Job #<b>${esc(r.jobNo || 'not matched yet')}</b>${r.property ? ' · ' + esc(r.property) : ''}${r.address ? '<br>' + esc(r.address) : ''}<br>From: ${esc(r.sender || '')}</p>
${r.said ? `<p style="color:#555;font-size:12px">What he said (Spanish):<br>${esc(r.said)}</p>` : ''}
<p style="font-size:12px">The full field report follows when he's done.${r.crmUrl ? ` <a href="${esc(r.crmUrl)}">Open in the CRM</a>` : ''}</p></div>`;
  return { subject, html };
}
export const recipientsOf = (s: Record<string, any>) => (Array.isArray(s.fieldReportTo) ? s.fieldReportTo : String(s.fieldReportTo || '').split(/[,;\s]+/)).map((x: string) => String(x).trim()).filter((x: string) => x.includes('@'));

// the internal email for operations; English, urgent items first, Rigo's Spanish + audio at the bottom
export function reportEmail(r: { f: Fields; jobNo?: string | null; num?: string | null; property?: string | null; address?: string | null; workDate?: string | null;
  crewLead?: string | null; sender?: string | null; sentAt: string; missing: string[]; transcript: string; audio: string[]; photos: string[]; crmUrl?: string }) {
  const f = r.f || {}; const urgent = !!(f.urgent || f.urgent_items?.length || f.issues?.safety?.length);
  const subject = `${urgent ? 'URGENT: ' : ''}Field ${isUpdate(f) ? 'Update' : 'Report'} - Job #${r.jobNo || '?'} - ${r.property || r.address || 'no job matched'}`;
  const list = (a?: string[]) => (a && a.length ? `<ul>${a.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '<p style="color:#777">None reported.</p>');
  const row = (k: string, v: unknown) => `<tr><td style="padding:3px 10px 3px 0;color:#555;white-space:nowrap">${k}</td><td style="padding:3px 0"><b>${esc(v || '—')}</b></td></tr>`;
  const n = f.next || {}, i = f.issues || {}, c = f.crew || {};
  const hrs = c.total_hours ?? (c.techs && c.hours_each ? c.techs * c.hours_each : null);
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#111;max-width:720px">
${urgent ? `<div style="background:#C62828;color:#fff;padding:10px 14px;border-radius:6px;margin-bottom:12px"><b>URGENT</b><ul style="margin:6px 0 0">${[...(f.urgent_items || []), ...(i.safety || [])].filter((x, k, a) => a.indexOf(x) === k).map((x) => `<li>${esc(x)}</li>`).join('') || '<li>See issues below</li>'}</ul></div>` : ''}
<div style="background:#FFF4E0;border:1px solid #E8A33D;padding:6px 10px;border-radius:6px;margin-bottom:10px;font-size:12px">INTERNAL field report — crew size and hours are internal. Do not forward to clients.</div>
<h2 style="margin:0 0 6px;color:#1F2A5C">Field Report — Job #${esc(r.jobNo || '?')}</h2>
<table style="border-collapse:collapse;margin-bottom:10px">${row('Job #', r.jobNo || 'not matched yet')}${row('Property', r.property)}${row('Address', r.address)}${row('Date', r.workDate)}${row('Crew lead', r.crewLead)}${row('Sent by', r.sender)}${row('Time sent', r.sentAt)}</table>
${r.missing.length ? `<p style="color:#B05A00"><b>Not reported:</b> ${esc(r.missing.map((k) => MISS[k] || k).join(', '))}</p>` : ''}
${f.needs_now?.length ? `<div style="background:#FFF0E0;border:1px solid #E65100;padding:8px 12px;border-radius:6px;margin:8px 0"><b>Needed today (already emailed as NEEDS NOW):</b><ul style="margin:4px 0 0">${f.needs_now.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
<h3 style="color:#1F2A5C;margin:14px 0 4px">Job status</h3><p><b>${esc(STATUS[f.status || ''] || 'Not reported')}</b>${f.remaining ? `<br>What's left: ${esc(f.remaining)}` : ''}</p>
<h3 style="color:#1F2A5C;margin:14px 0 4px">Next visit needs</h3>
<p>Materials:</p>${list(n.materials)}<p>Equipment:</p>${list(n.equipment)}
<p>Extra labor: <b>${n.techs ? esc(n.techs) + ' tech(s)' : '—'}${n.hours ? ' · ' + esc(n.hours) + ' hrs' : ''}</b>${n.access ? `<br>Access: ${esc(n.access)}` : ''}</p>
<h3 style="color:#1F2A5C;margin:14px 0 4px">Issues on site</h3>
${i.none && !(i.safety?.length || i.equipment?.length || i.property?.length) ? '<p>No problems reported.</p>' : `<p>Safety:</p>${list(i.safety)}<p>Damaged / worn equipment:</p>${list(i.equipment)}<p>Property damage / problems:</p>${list(i.property)}`}
<h3 style="color:#1F2A5C;margin:14px 0 4px">Crew &amp; hours (internal)</h3>
<p>${c.techs ? esc(c.techs) + ' tech(s)' : 'Techs not reported'}${c.hours_each ? ' × ' + esc(c.hours_each) + ' hrs' : ''}${hrs ? ` = <b>${esc(hrs)} total hours</b>` : ''}${c.names?.length ? '<br>' + esc(c.names.join(', ')) : ''}</p>
<h3 style="color:#1F2A5C;margin:14px 0 4px">Client requests heard on site (sales leads for Arturo)</h3>${list(f.client_requests)}
<h3 style="color:#1F2A5C;margin:14px 0 4px">Summary</h3><p>${esc(f.summary_en || '')}</p>
<h3 style="color:#1F2A5C;margin:14px 0 4px">English translation</h3><p style="white-space:pre-wrap">${esc(f.english || '')}</p>
<hr><p style="color:#555;font-size:12px">Original (Spanish):</p><p style="white-space:pre-wrap;color:#555;font-size:12px">${esc(r.transcript)}</p>
${r.audio.length ? `<p style="font-size:12px">Audio: ${r.audio.map((u, k) => `<a href="${esc(u)}">voice note ${k + 1}</a>`).join(' · ')} (links work for 30 days; always in the CRM)</p>` : ''}
${r.photos.length ? `<p style="font-size:12px">Photos: ${r.photos.map((u, k) => `<a href="${esc(u)}">photo ${k + 1}</a>`).join(' · ')}</p>` : ''}
${r.crmUrl ? `<p style="font-size:12px"><a href="${esc(r.crmUrl)}">Open in the CRM</a></p>` : ''}</div>`;
  return { subject, html, urgent };
}

// ---- flow.ts ----
// PFBS CRM — WhatsApp field reports: what happens to each message and when a report is finished.
// Everything outside (database, WhatsApp, speech-to-text, Claude, email) comes in through `deps`, so the tests can
// run this with fakes (tests/wa.test.mjs) and index.ts runs it with the real services.

export type Report = { id: string; sender_phone: string; sender_name?: string | null; crew_name?: string | null; status: string; num?: string | null;
  job_no?: string | null; visit_id?: string | null; work_date?: string | null; started_at?: string; last_msg_at?: string; due_at?: string | null;
  transcript_es: string; report: Fields; urgent?: boolean; missing: string[]; asked: string[]; pending_q?: string | null; candidate_num?: string | null;
  audio_paths: string[]; photo_paths: string[]; finalized_at?: string | null };
export type Deps = {
  now: () => Date;
  db: {
    sender(phone: string): Promise<{ phone: string; name: string; crew_name?: string | null; active: boolean } | null>;
    claimMessage(waId: string, row: Record<string, unknown>): Promise<boolean>;   // false = already seen
    updateMessage(waId: string, patch: Record<string, unknown>): Promise<void>;
    openReport(phone: string): Promise<Report | null>;                            // status collecting
    lastFinal(phone: string, since: string): Promise<Report | null>;
    newReport(row: Partial<Report>): Promise<Report>;
    saveReport(id: string, patch: Partial<Report> & Record<string, unknown>): Promise<Report>;
    dueReports(nowIso: string): Promise<Report[]>;
    visits(from: string, to: string): Promise<Visit[]>;
    visitsByJobNo(jobNo: string): Promise<Visit[]>;
    jobs(nums: string[], jobNo?: string | null): Promise<Job[]>;
    upload(path: string, bytes: Uint8Array, mime: string): Promise<void>;
    signedUrl(path: string, seconds: number): Promise<string | null>;
    settings(): Promise<Record<string, any>>;
  };
  wa: { send(to: string, text: string): Promise<void>; media(id: string): Promise<{ bytes: Uint8Array; mime: string }>;
    sendAudio?(to: string, bytes: Uint8Array, mime: string): Promise<void> };
  tts?(text: string): Promise<{ bytes: Uint8Array; mime: string }>;   // questions to the tech as a Spanish voice note (+ the text under it)
  stt(bytes: Uint8Array, mime: string): Promise<string>;
  ai(prompt: string): Promise<string>;
  mail(to: string[], subject: string, html: string): Promise<void>;
  crmUrl?: string;
};

const extOf = (mime: string) => (/ogg|opus/.test(mime) ? 'ogg' : /mpeg|mp3/.test(mime) ? 'mp3' : /mp4|m4a|aac/.test(mime) ? 'm4a' : /png/.test(mime) ? 'png' : /webp/.test(mime) ? 'webp' : /jpe?g|image/.test(mime) ? 'jpg' : 'bin');

// one incoming WhatsApp message
export async function handleMessage(m: any, profileName: string | null, d: Deps): Promise<string> {
  const phone = normPhone(m.from);
  const who = await d.db.sender(phone);
  if (!who || !who.active) return 'ignored: not on the list';            // nothing stored, no reply
  if (!(await d.db.claimMessage(m.id, { from_phone: phone, kind: m.type }))) return 'duplicate';
  const now = d.now(), today = laDate(now);
  try {
    let r = await d.db.openReport(phone);
    if (r && r.due_at && Date.parse(r.due_at) < now.getTime()) { await finalize(r, d); r = null; }   // the sweep didn't get to it yet
    // a photo right after a report was sent goes with that report
    if (!r && m.type === 'image') { const last = await d.db.lastFinal(phone, new Date(now.getTime() - 15 * 60000).toISOString());
      if (last) { const path = await saveMedia(last.id, m, d); await d.db.saveReport(last.id, { photo_paths: [...last.photo_paths, path] });
        await d.db.updateMessage(m.id, { report_id: last.id, media_path: path, body: m.image?.caption || null }); return 'photo added to the last report'; } }
    if (!r) r = await d.db.newReport({ sender_phone: phone, sender_name: who.name || profileName, crew_name: who.crew_name || null, transcript_es: '', report: {}, missing: [], asked: [], audio_paths: [], photo_paths: [] });
    let said = '', patch: Record<string, any> = {};
    if (m.type === 'audio' || m.type === 'voice') {
      const path = await saveMedia(r.id, m, d, m.audio || m.voice); patch.audio_paths = [...r.audio_paths, path];
      const media = await d.wa.media((m.audio || m.voice).id);
      said = (await d.stt(media.bytes, media.mime)).trim();
      await d.db.updateMessage(m.id, { report_id: r.id, media_path: path, body: said || null });
      if (!said) { await d.db.saveReport(r.id, { ...patch, last_msg_at: now.toISOString() }); await sendLogged(phone, 'No pude escuchar bien la nota de voz. ¿La puedes repetir o escribir?', r.id, d, true); return 'audio not understood'; }
      said = '🎙 ' + said;
    } else if (m.type === 'text') { said = String(m.text?.body || '').trim(); await d.db.updateMessage(m.id, { report_id: r.id, body: said });
    } else if (m.type === 'image') { const path = await saveMedia(r.id, m, d); patch.photo_paths = [...r.photo_paths, path]; said = m.image?.caption ? '📷 ' + m.image.caption : '';
      await d.db.updateMessage(m.id, { report_id: r.id, media_path: path, body: m.image?.caption || null });
      if (!said) { await d.db.saveReport(r.id, { ...patch, last_msg_at: now.toISOString() }); return 'photo added'; }
    } else { await d.db.updateMessage(m.id, { report_id: r.id, kind: 'ignored:' + m.type }); return 'type not used: ' + m.type; }

    const transcript = (r.transcript_es ? r.transcript_es + '\n' : '') + said;
    patch.transcript_es = transcript; patch.last_msg_at = now.toISOString();
    let num = r.num || null, cand = r.candidate_num || null, asked = [...(r.asked || [])], visitId = r.visit_id || null, workDate = r.work_date || null, jobNo = r.job_no || null;
    // "¿Es el trabajo #…?" → sí / no
    const plain = said.replace(/^🎙\s*/, '');
    if (cand && isYes(plain)) { num = cand; cand = null; }
    else if (cand && isNo(plain)) { cand = null; asked = asked.filter((k) => k !== 'job'); }

    const visits = await d.db.visits(addDays(today, -3), addDays(today, 14));
    const jobsNear = await d.db.jobs([...new Set(visits.map((v) => v.num).filter(Boolean) as string[])]);
    const f0 = (r.report || {}) as Fields;
    const f = mergeFields(f0, parseJson(await d.ai(aiPrompt(transcript, { today, crewName: r.crew_name,
      jobs: jobsNear.slice(0, 40).map((j) => `#${j.hcp_job || '?'} · ${(j.site_address || j.property || '').split('\n')[0]}`).join('; ') }))) as Fields);

    let ask: string | null = null;
    if (!num) {
      const extra = f.job_no ? await d.db.visitsByJobNo(String(f.job_no).replace(/\D/g, '')) : [];
      const jobs = await d.db.jobs([...new Set([...visits, ...extra].map((v) => v.num).filter(Boolean) as string[])], f.job_no);
      const mt = matchJob({ jobNo: f.job_no, address: f.address, crewName: r.crew_name, today, visits: [...visits, ...extra], jobs });
      if (mt.num) { num = mt.num; cand = null; if (mt.visit) { visitId = mt.visit.id; workDate = today >= mt.visit.visit_date && today <= (mt.visit.end_date || mt.visit.visit_date) ? today : mt.visit.visit_date; } }
      else if (mt.candidate && mt.candidate !== r.candidate_num && !asked.includes('confirm:' + mt.candidate)) {
        cand = mt.candidate; const j = jobs.find((x) => x.num === mt.candidate);
        ask = confirmQuestion(j?.hcp_job || mt.candidateVisit?.job_no, mt.candidateVisit?.address || j?.site_address); asked.push('confirm:' + cand);
      } else if (mt.notFound && !asked.includes('job:' + mt.notFound)) { ask = `No encontré el trabajo #${mt.notFound}. ¿Me das la dirección del edificio?`; asked.push('job:' + mt.notFound); }
    }
    if (num) { const j = (await d.db.jobs([num]))[0]; jobNo = j?.hcp_job || jobNo;
      if (!visitId) { const v = visits.filter((x) => x.num === num).sort((a, b) => Math.abs(Date.parse(a.visit_date) - Date.parse(today)) - Math.abs(Date.parse(b.visit_date) - Date.parse(today)))[0];
        if (v) { visitId = v.id; workDate = today >= v.visit_date && today <= (v.end_date || v.visit_date) ? today : v.visit_date; } } }
    // NEEDS NOW: anything new the crew needs today is emailed right away (once per item), the report goes on as usual
    const nowItems = (f.needs_now || []).filter((x) => x && !(f0.needs_now_sent || []).includes(x));
    if (nowItems.length) {
      const to = recipientsOf(await d.db.settings()); const j = num ? (await d.db.jobs([num]))[0] : null;
      const e = needsNowEmail({ items: nowItems, jobNo: jobNo || j?.hcp_job || f.job_no, property: j?.property, address: (j?.site_address || f.address || '').split('\n')[0],
        sender: r.sender_name, said: plain, crmUrl: d.crmUrl ? `${d.crmUrl}${num ? '#job=' + num : ''}` : undefined });
      let mailed = false;
      try { if (to.length) { await d.mail(to, e.subject, e.html); f.needs_now_sent = [...(f0.needs_now_sent || []), ...nowItems]; mailed = true; } }
      catch (err) { console.error('needs now email', (err as Error)?.message); }
      if (mailed) { const es = (f.needs_now_es || []).length === (f.needs_now || []).length ? (f.needs_now_es || []).filter((_, k) => nowItems.includes((f.needs_now || [])[k])) : [];
        try { await sendLogged(phone, `📣 Ya le avisé a la oficina${es.length ? ': ' + es.join(', ') : ''}.`, r.id, d); } catch (_) { /* the email went out either way */ } }
    } else if (f0.needs_now_sent) f.needs_now_sent = f0.needs_now_sent;
    const prevQ = r.pending_q || null;   // the question he is answering now (read before saving)
    const missing = missingOf(f, !!num);
    if (!ask && !cand) { const k = nextQuestion(missing, asked); if (k) { ask = QUESTIONS[k]; asked.push(k); } }
    const saved = await d.db.saveReport(r.id, { ...patch, report: f, num, job_no: jobNo, visit_id: visitId, work_date: workDate || today,
      candidate_num: cand, asked, missing, pending_q: ask, urgent: !!(f.urgent || f.urgent_items?.length || f.issues?.safety?.length),
      // the long wait is only for an open question; once he has answered, the report goes ~3 minutes after his last message
      due_at: dueAt(ask || cand ? ['open question'] : [], now, waitMinOf(await d.db.settings())).toISOString() });
    if (ask) await sendLogged(phone, ask, saved.id, d, true);
    else if (prevQ && !cand) await sendLogged(phone, 'Anotado ✅. Si quieres agregar algo, mándalo ahora; en unos minutos envío el reporte a la oficina.', saved.id, d);
    return ask ? 'asked: ' + ask : 'saved';
  } catch (e) {
    await d.db.updateMessage(m.id, { error: String((e as Error)?.message || e).slice(0, 500) });
    throw e;
  }
}

async function saveMedia(reportId: string, m: any, d: Deps, part?: any): Promise<string> {
  const p = part || m.image || m.audio || m.voice; const media = await d.wa.media(p.id);
  const path = `${reportId}/${m.id}.${extOf(media.mime || p.mime_type || '')}`;
  await d.db.upload(path, media.bytes, media.mime || p.mime_type || 'application/octet-stream'); return path;
}
// voice = a question: Rigo gets it as a Spanish voice note first, then the same text under it (loud roofs); text only if the voice fails
async function sendLogged(to: string, text: string, reportId: string, d: Deps, voice = false) {
  if (voice && d.tts && d.wa.sendAudio) { try { const a = await d.tts(text); await d.wa.sendAudio(to, a.bytes, a.mime); } catch (e) { console.error('voice question', (e as Error)?.message); } }
  await d.wa.send(to, text);
  try { await d.db.claimMessage('out-' + reportId + '-' + d.now().getTime(), { from_phone: to, kind: 'out', report_id: reportId, body: text }); } catch (_) { /* log only */ }
}

// finish a report: email operations, tell the tech in Spanish, mark it final
export async function finalize(r: Report, d: Deps): Promise<string> {
  const now = d.now(); const f = (r.report || {}) as Fields; const missing = missingOf(f, !!r.num);
  const job = r.num ? (await d.db.jobs([r.num]))[0] : null;
  const visits = r.visit_id ? (await d.db.visits(addDays(r.work_date || laDate(now), -1), addDays(r.work_date || laDate(now), 1))).filter((v) => v.id === r.visit_id) : [];
  const v = visits[0];
  const sign = async (L: string[]) => (await Promise.all(L.map((p) => d.db.signedUrl(p, 30 * 86400)))).filter(Boolean) as string[];
  const s = await d.db.settings();
  const to = recipientsOf(s);
  const mail = reportEmail({ f, jobNo: r.job_no || job?.hcp_job, num: r.num, property: job?.property, address: (v?.address || job?.site_address || f.address || '').split('\n')[0],
    workDate: r.work_date, crewLead: v?.supervisor || r.crew_name || r.sender_name, sender: r.sender_name, missing, transcript: r.transcript_es,
    sentAt: new Date(r.started_at || now).toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }), audio: await sign(r.audio_paths || []), photos: await sign(r.photo_paths || []),
    crmUrl: d.crmUrl ? `${d.crmUrl}${r.num ? '#job=' + r.num : ''}` : undefined });
  let emailed: string | null = null, err: string | null = null;
  if (!to.length) err = 'No recipients: set them in the CRM (Settings → WhatsApp field reports).';
  else { try { await d.mail(to, mail.subject, mail.html); emailed = now.toISOString(); } catch (e) { err = String((e as Error)?.message || e).slice(0, 500); } }
  await d.db.saveReport(r.id, { status: 'final', finalized_at: now.toISOString(), missing, urgent: mail.urgent, emailed_at: emailed, email_to: to, email_error: err, pending_q: null, candidate_num: null });
  try { await sendLogged(r.sender_phone, confirmEs(f, r.job_no || job?.hcp_job, missing), r.id, d); } catch (_) { /* the report is saved either way */ }
  return emailed ? 'emailed' : 'saved, not emailed: ' + err;
}

export async function sweep(d: Deps): Promise<number> {
  const due = await d.db.dueReports(d.now().toISOString()); let n = 0;
  for (const r of due) { try { await finalize(r, d); n++; } catch (e) { console.error('finalize', r.id, (e as Error)?.message); } }
  return n;
}

// ---- index.ts ----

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
