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
