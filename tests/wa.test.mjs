// WhatsApp field reports: the whatsapp-webhook logic with fake WhatsApp / speech-to-text / Claude / email / database.
// Made-up data only. Run: node --experimental-strip-types wa.test.mjs   (npm test runs it)
import assert from 'node:assert/strict';
import { verifySignature, messagesOf, matchJob, streetKey, missingOf, confirmEs, reportEmail, isYes, isNo } from '../supabase/functions/whatsapp-webhook/logic.ts';
import { handleMessage, sweep } from '../supabase/functions/whatsapp-webhook/flow.ts';

const RIGO = '16505550101', ME = '15105550102', STRANGER = '14155550199';
const TODAY = '2026-12-09';

function world() {
  let clock = new Date('2026-12-09T22:00:00Z');   // 2:00 pm in California
  const W = { sent: [], voice: [], mails: [], files: {}, ai: [], stt: [], messages: {}, reports: [],
    senders: [{ phone: RIGO, name: 'Rigo', crew_name: 'Rigoberto Perez', active: true }, { phone: ME, name: 'Arturo', crew_name: null, active: true }],
    jobs: [{ num: 'PFBS-0100', hcp_job: '4471', property: 'Test Tower', site_address: '55 Main St, Oakland, CA', status: 'Scheduled' },
      { num: 'PFBS-0101', hcp_job: '4480', property: 'Harbor Plaza', site_address: '9 Bay Rd, Alameda, CA', status: 'Scheduled' }],
    visits: [{ id: 'v1', num: 'PFBS-0100', job_no: '4471', visit_date: TODAY, end_date: null, techs: ['Juan Test'], supervisor: 'Rigoberto Perez', address: '55 Main St, Oakland, CA', status: 'Scheduled' },
      { id: 'v2', num: 'PFBS-0101', job_no: '4480', visit_date: '2026-12-12', end_date: null, techs: ['Juan Test'], supervisor: null, address: '9 Bay Rd, Alameda, CA', status: 'Scheduled' }],
    settings: { fieldReportTo: ['oscar@example.com'] },
    get texts() { return this.sent.filter((x) => x.text != null); },
    tick(min) { clock = new Date(clock.getTime() + min * 60000); } };
  let rid = 0;
  const d = {
    now: () => clock, crmUrl: 'https://crm.example.test/',
    db: {
      sender: async (p) => W.senders.find((s) => s.phone === p) || null,
      claimMessage: async (id, row) => { if (W.messages[id]) return false; W.messages[id] = { ...row }; return true; },
      updateMessage: async (id, patch) => { Object.assign(W.messages[id] || {}, patch); },
      openReport: async (p) => W.reports.filter((r) => r.sender_phone === p && r.status === 'collecting').at(-1) || null,
      lastFinal: async (p, since) => W.reports.filter((r) => r.sender_phone === p && r.status === 'final' && r.finalized_at >= since).at(-1) || null,
      newReport: async (row) => { const r = { id: 'r' + ++rid, status: 'collecting', started_at: clock.toISOString(), ...row }; W.reports.push(r); return r; },
      saveReport: async (id, patch) => { const r = W.reports.find((x) => x.id === id); Object.assign(r, patch); return r; },
      dueReports: async (now) => W.reports.filter((r) => r.status === 'collecting' && r.due_at && r.due_at < now),
      visits: async (from, to) => W.visits.filter((v) => v.visit_date <= to && (v.end_date || v.visit_date) >= from),
      visitsByJobNo: async (jn) => W.visits.filter((v) => v.job_no === jn),
      jobs: async (nums, jn) => W.jobs.filter((j) => nums.includes(j.num) || (jn && j.hcp_job === String(jn).replace(/\D/g, ''))),
      upload: async (path, bytes) => { W.files[path] = bytes.length; },
      signedUrl: async (path) => 'https://files.example.test/' + path,
      settings: async () => W.settings,
    },
    tts: async (text) => { if (W.ttsFail) throw new Error('tts down'); W.voice.push(text); return { bytes: new Uint8Array(5), mime: 'audio/mpeg' }; },
    wa: { sendAudio: async (to, bytes, mime) => { W.sent.push({ to, audio: mime }); }, send: async (to, text) => { W.sent.push({ to, text }); }, media: async (id) => ({ bytes: new Uint8Array(id.startsWith('img') ? 20 : 10), mime: id.startsWith('img') ? 'image/jpeg' : 'audio/ogg; codecs=opus' }) },
    stt: async () => W.stt.shift() ?? '',
    ai: async (prompt) => { W.prompts = [...(W.prompts || []), prompt]; return JSON.stringify(W.ai.shift() || {}); },
    mail: async (to, subject, html) => { W.mails.push({ to, subject, html }); },
  };
  let n = 0;
  W.audio = (from = RIGO) => handleMessage({ id: 'wamid.' + ++n, from, type: 'audio', audio: { id: 'aud' + n, mime_type: 'audio/ogg' } }, 'Rigo', d);
  W.text = (body, from = RIGO) => handleMessage({ id: 'wamid.' + ++n, from, type: 'text', text: { body } }, 'Rigo', d);
  W.photo = (caption, from = RIGO) => handleMessage({ id: 'wamid.' + ++n, from, type: 'image', image: { id: 'img' + n, mime_type: 'image/jpeg', caption } }, 'Rigo', d);
  W.d = d;
  return W;
}
const FULL = { job_no: '4471', status: 'return', remaining: 'East side, floors 10-20', next: { materials: [], equipment: ['1 extra bosun chair', 'rope protectors'], techs: 1, hours: 8, access: 'Roof key from the lobby desk' },
  issues: { safety: [], equipment: [], property: [], none: true }, crew: { techs: 3, hours_each: 7, total_hours: 21, names: [] }, client_requests: ['Manager asked for a quote on the garage pressure washing'],
  urgent: false, urgent_items: [], english: 'Job 4471. We need to come back...', summary_en: 'Crew of 3 worked 7 hours; east side left.', resumen_es: 'necesitan 1 silla extra y protectores de cuerda' };

// 1. signature (Meta signs the raw body with the app secret)
{
  const body = '{"entry":[]}';
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('appsecret'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const hex = Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)))).map((b) => b.toString(16).padStart(2, '0')).join('');
  assert.equal(await verifySignature('appsecret', body, 'sha256=' + hex), true);
  assert.equal(await verifySignature('appsecret', body + ' ', 'sha256=' + hex), false, 'changed body');
  assert.equal(await verifySignature('other', body, 'sha256=' + hex), false, 'wrong secret');
  assert.equal(await verifySignature('appsecret', body, null), false, 'no header');
  assert.deepEqual(messagesOf({ entry: [{ changes: [{ value: { contacts: [{ wa_id: RIGO, profile: { name: 'Rigo' } }], messages: [{ id: 'x', from: RIGO, type: 'text' }] } }] }] }).map((x) => x.name), ['Rigo']);
  assert.equal(streetKey('1 Post St. 38th floor San Francisco'), streetKey('1 post street'));
  assert.ok(isYes('Sí, ese') && isYes('si') && isNo('no, es otro') && !isYes('no'));
}

// 2. a number not on the list: ignored, nothing stored, no reply
{
  const W = world(); W.stt.push('hola'); assert.match(await W.audio(STRANGER), /ignored/);
  assert.deepEqual([W.reports.length, Object.keys(W.messages).length, W.texts.length, Object.keys(W.files).length], [0, 0, 0, 0]);
}

// 3. a voice note with the job #, everything in it → no questions; 3 min later: emailed + "Recibido ✅" in Spanish
{
  const W = world(); W.stt.push('Trabajo 4471, hay que regresar, fuimos 3 y trabajamos 7 horas, sin problemas, necesitamos una silla extra y protectores'); W.ai.push(FULL);
  assert.equal(await W.audio(), 'saved'); const r = W.reports[0];
  assert.deepEqual([r.num, r.job_no, r.visit_id, r.missing.length, r.status], ['PFBS-0100', '4471', 'v1', 0, 'collecting']);
  assert.ok(Object.keys(W.files)[0].endsWith('.ogg'), 'audio kept'); assert.match(r.transcript_es, /^🎙 Trabajo 4471/);
  assert.equal(W.texts.length, 0, 'nothing to ask');
  W.tick(2); assert.equal(await sweep(W.d), 0, 'waits a little for a last photo'); W.tick(2); assert.equal(await sweep(W.d), 1);
  assert.equal(W.mails.length, 1); assert.equal(W.mails[0].subject, 'Field Report - Job #4471 - Test Tower'); assert.deepEqual(W.mails[0].to, ['oscar@example.com']);
  assert.match(W.mails[0].html, /1 extra bosun chair[\s\S]*Crew &amp; hours \(internal\)[\s\S]*3 tech\(s\) × 7 hrs = <b>21 total hours[\s\S]*garage pressure washing[\s\S]*Original \(Spanish\)[\s\S]*voice note 1/);
  assert.match(W.texts[0].text, /^Recibido ✅ Trabajo #4471: necesitan 1 silla extra y protectores de cuerda/);
  assert.equal(r.status, 'final'); assert.ok(r.emailed_at);
  // 4. Meta sends the same message twice → once only
  const again = await handleMessage({ id: 'wamid.1', from: RIGO, type: 'audio', audio: { id: 'aud1' } }, 'Rigo', W.d); assert.equal(again, 'duplicate');
  // a photo right after it was sent goes with that report
  assert.equal(await W.photo(), 'photo added to the last report'); assert.equal(r.photo_paths.length, 1);
}

// 5. address only → matched to the visit at that address
{
  const W = world(); W.stt.push('Estamos en el 9 Bay Road, terminamos'); W.ai.push({ ...FULL, job_no: null, address: '9 Bay Road', status: 'completed' });
  await W.audio(); assert.deepEqual([W.reports[0].num, W.reports[0].visit_id], ['PFBS-0101', 'v2']);
}

// 6. missing info → one Spanish question at a time; answers by text or voice fill them in
{
  const W = world(); W.stt.push('Trabajo 4471'); W.ai.push({ job_no: '4471' });
  assert.match(await W.audio(), /asked: ¿Terminaron/); assert.deepEqual(W.reports[0].missing, ['status', 'hours', 'issues']);
  W.ai.push({ job_no: '4471', status: 'completed' }); assert.match(await W.text('Terminamos todo'), /asked: ¿Cuántos técnicos/);
  W.stt.push('Fuimos 2, 6 horas'); W.ai.push({ job_no: '4471', status: 'completed', crew: { techs: 2, hours_each: 6 } }); assert.match(await W.audio(), /asked: ¿Hubo algún problema/);
  W.ai.push({ job_no: '4471', status: 'completed', crew: { techs: 2, hours_each: 6 }, issues: { none: true } }); assert.equal(await W.text('no'), 'saved');
  assert.deepEqual(W.reports[0].missing, []); assert.equal(W.texts.length, 4, 'three questions, each once, then "Anotado"');
  assert.match(W.texts[3].text, /^Anotado ✅/);
  assert.ok(W.texts.every((s) => s.to === RIGO));
}

// 7. no job said: his only job today is proposed (by address, never the client's name); "sí" links it
{
  const W = world(); W.stt.push('Ya terminamos, fuimos 3, 8 horas, sin problemas'); W.ai.push({ status: 'completed', crew: { techs: 3, hours_each: 8 }, issues: { none: true } });
  assert.match(await W.audio(), /asked: ¿Es el trabajo #4471 en 55 Main St\? Responde sí o no/);
  assert.doesNotMatch(W.texts[0].text, /Test Tower|@|Owner/);
  assert.equal(W.reports[0].num ?? null, null, 'never guessed');
  W.ai.push({ status: 'completed', crew: { techs: 3, hours_each: 8 }, issues: { none: true } }); await W.text('Sí');
  assert.equal(W.reports[0].num, 'PFBS-0100');
  // "no" instead → asks for the job #
  const X = world(); X.stt.push('terminamos'); X.ai.push({ status: 'completed' }); await X.audio(); X.ai.push({ status: 'completed' });
  assert.match(await X.text('no'), /asked: ¿Cuál es el número de trabajo/);
}

// 8. a job # that isn't in the CRM → asks for the address
{
  const W = world(); W.ai.push({ job_no: '9999', status: 'completed' }); assert.match(await W.text('Trabajo 9999 terminado'), /No encontré el trabajo #9999/);
}

// 9. noisy audio → asks to repeat
{
  const W = world(); W.stt.push('   '); assert.equal(await W.audio(), 'audio not understood'); assert.match(W.texts[0].text, /No pude escuchar bien/);
}

// 10. urgent item → "URGENT:" first, red box on top
{
  const W = world(); W.stt.push('Trabajo 4471, se rompió la cuerda de la silla, nadie se lastimó');
  W.ai.push({ ...FULL, urgent: true, urgent_items: ['Bosun chair rope frayed: taken out of service'], issues: { equipment: ['Frayed rope on bosun chair'], safety: [], property: [] } });
  await W.audio(); W.tick(4); await sweep(W.d);
  assert.match(W.mails[0].subject, /^URGENT: Field Report - Job #4471/); assert.match(W.mails[0].html, /^<div[^>]*>\s*<div style="background:#C62828[\s\S]*Bosun chair rope frayed/);
  assert.equal(W.reports[0].urgent, true);
}

// 11. no answer for 5 minutes (Settings can change it) → sent with what's known, the missing parts named (and told to Rigo)
{
  const W = world(); W.ai.push({ job_no: '4471', status: 'return', issues: { none: true } }); await W.text('Trabajo 4471, hay que regresar, sin problemas');
  W.tick(4); assert.equal(await sweep(W.d), 0); W.tick(2); assert.equal(await sweep(W.d), 1);
  const Z = world(); Z.settings.fieldWaitMin = 10; Z.ai.push({ job_no: '4471', status: 'return', issues: { none: true } }); await Z.text('Trabajo 4471, hay que regresar');
  Z.tick(6); assert.equal(await sweep(Z.d), 0, 'waits the minutes set in Settings'); Z.tick(5); assert.equal(await sweep(Z.d), 1);
  assert.match(W.mails[0].html, /Not reported:<\/b> crew &amp; hours/); assert.match(W.texts.at(-1).text, /No se reportó: horas/);
}

// 12. photo with nothing open starts a report; no recipients set → saved, not emailed, error kept for the CRM
{
  const W = world(); W.settings = {}; assert.equal(await W.photo(), 'photo added'); assert.equal(W.reports[0].photo_paths.length, 1);
  W.reports[0].due_at = new Date(W.d.now().getTime() - 1000).toISOString(); await sweep(W.d);
  assert.equal(W.mails.length, 0); assert.match(W.reports[0].email_error, /No recipients/); assert.equal(W.reports[0].status, 'final');
}

// the tech never gets client contact details: a report whose job has a client name in it still confirms with the job # only
assert.equal(confirmEs({ resumen_es: 'todo listo' }, '4471', []), 'Recibido ✅ Trabajo #4471: todo listo');
assert.deepEqual(missingOf({}, false), ['job', 'status', 'hours', 'issues']);
assert.equal(matchJob({ jobNo: null, address: null, crewName: 'Nobody', today: TODAY, visits: [], jobs: [] }).why, 'no match');
assert.match(reportEmail({ f: {}, missing: ['job'], transcript: '', audio: [], photos: [], sentAt: 'now' }).subject, /Job #\? - no job matched/);

// 13. NEEDS NOW: emailed at once (before the report), once per item; Rigo hears that the office knows
{
  const W = world(); W.stt.push('Trabajo 4471, se nos acabó el jabón, necesitamos dos galones hoy');
  W.ai.push({ job_no: '4471', status: 'partial', needs_now: ['2 gallons of soap'], needs_now_es: ['2 galones de jabón'], crew: {}, issues: {} });
  await W.audio();
  assert.equal(W.mails.length, 1, 'emailed right away');
  assert.equal(W.mails[0].subject, 'NEEDS NOW: Job #4471 - 2 gallons of soap'); assert.match(W.mails[0].html, /NEEDS NOW[\s\S]*2 gallons of soap[\s\S]*Test Tower/);
  assert.ok(W.texts.some((x) => /Ya le avisé a la oficina: 2 galones de jabón/.test(x.text)));
  W.stt.push('fuimos 3 técnicos 8 horas, sin problemas');
  W.ai.push({ job_no: '4471', status: 'partial', needs_now: ['2 gallons of soap'], crew: { techs: 3, hours_each: 8 }, issues: { none: true } });
  await W.audio();
  assert.equal(W.mails.length, 1, 'the same item is not emailed twice');
  W.tick(4); await sweep(W.d);
  assert.equal(W.mails.length, 2); assert.match(W.mails[1].subject, /^Field Update - Job #4471/); assert.match(W.mails[1].html, /Needed today \(already emailed as NEEDS NOW\)/);
}

// 14. questions go as a Spanish voice note AND the same text under it; text alone if the voice fails
{
  const W = world(); W.stt.push('Terminamos'); W.ai.push({ status: 'completed', crew: {}, issues: {} });
  await W.audio();
  assert.deepEqual(W.sent.slice(0, 2).map((x) => x.audio ? 'voice' : 'text'), ['voice', 'text'], 'voice first, text under it');
  assert.equal(W.voice[0], W.sent[1].text, 'the voice says the same as the text');
  const V = world(); V.ttsFail = true; V.stt.push('Terminamos'); V.ai.push({ status: 'completed', crew: {}, issues: {} });
  await V.audio(); assert.equal(V.sent.length, 1); assert.ok(V.sent[0].text, 'still asked by text');
  // the "got it" at the end stays text only
  const U = world(); U.stt.push('x'); U.ai.push(FULL); await U.audio(); U.tick(4); await sweep(U.d);
  assert.ok(U.sent.every((x) => x.text), 'confirmation is text only');
}

// 15. job still in progress / asking for material: no hours or problems questions; goes ~3 min later as a "Field Update"
{
  const W = world(); W.stt.push('Trabajo 4471, seguimos trabajando, nos hace falta jabón para dos técnicos');
  W.ai.push({ kind: 'update', job_no: '4471', status: 'partial', needs_now: ['Soap for 2 techs'], needs_now_es: ['jabón para 2 técnicos'], crew: {}, issues: {} });
  await W.audio();
  assert.ok(!W.texts.some((x) => /Cuántos técnicos|Hubo algún problema|Terminaron/.test(x.text)), 'nothing irrelevant asked');
  assert.deepEqual(W.reports[0].missing, []);
  W.tick(4); assert.equal(await sweep(W.d), 1);
  const rep = W.mails.find((m) => /^Field Update - Job #4471/.test(m.subject)); assert.ok(rep, W.mails.map((m) => m.subject).join(' | '));
  assert.doesNotMatch(rep.html, /Not reported/);
  // the same for a quick note with no status at all, only a need
  const X = world(); X.ai.push({ job_no: '4471', needs_now: ['1 more rope'], crew: {}, issues: {} }); await X.text('4471 necesito otra soga');
  assert.ok(!X.texts.some((x) => /Cuántos técnicos|Terminaron/.test(x.text)));
}

console.log('wa: WhatsApp field reports passed');
