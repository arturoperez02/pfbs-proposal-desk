// PFBS CRM — WhatsApp field reports: what happens to each message and when a report is finished.
// Everything outside (database, WhatsApp, speech-to-text, Claude, email) comes in through `deps`, so the tests can
// run this with fakes (tests/wa.test.mjs) and index.ts runs it with the real services.
import { normPhone, laDate, addDays, matchJob, missingOf, nextQuestion, QUESTIONS, confirmQuestion, dueAt, confirmEs, aiPrompt,
  parseJson, mergeFields, reportEmail, needsNowEmail, recipientsOf, waitMinOf, isYes, isNo, QUIET_OPEN_MIN, type Fields, type Visit, type Job } from './logic.ts';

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
