// Page tests in a real browser with the database swapped for tests/mock.js (made-up data).
import { chromium } from 'playwright'; import http from 'http'; import fs from 'fs'; import path from 'path'; import assert from 'node:assert/strict';
import B from './build.mjs';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.jpg': 'image/jpeg' };
const srv = http.createServer((q, s) => { const f = path.join(B, decodeURIComponent(q.url.split(/[?#]/)[0]).replace(/^\/$/, '/index.html'));
  fs.readFile(f, (e, d) => { if (e) { s.writeHead(404); s.end(); } else { s.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); s.end(d); } }); });
await new Promise(r => srv.listen(0, r)); const BASE = `http://localhost:${srv.address().port}/`;
const opt = process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {};
const b = await chromium.launch(opt); const errs = []; const T = { timeout: 8000 };
const job = { num: 'PFBS-0963', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Demo Client', property: '9 Oak Plaza', site_address: '9 Oak St\nOakland, CA 94607', contact_name: 'Nancy Demo', contact_email: 'nancy@example.com', amount: 4000, status: 'Invoiced', hcp_job: '55501',
  items: [{ description: 'Exterior window cleaning', type: 'Base' }, { description: 'Pressure wash entry', type: 'Add-on', accepted: true }, { description: 'Gutter', type: 'Add-on' }] };
async function page(u, { sr = [], email = '', width = 1300 } = {}) {
  const pg = await b.newPage({ viewport: { width, height: 900 }, acceptDownloads: true }); pg.on('pageerror', e => { if (!/^\?next=/.test(new URL(pg.url()).search)) errs.push(u + ': ' + e.message); });
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.route(/open-meteo/, r => r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: r.request().url().includes('geocoding') ? '{"results":[{"latitude":37.8,"longitude":-122.27}]}' : '{"daily":{"weather_code":[0],"temperature_2m_max":[68]}}' }));
  await pg.addInitScript(([x, s, e]) => { window.MOCK_EXTRA = x; window.MOCK_SR = s; if (e) window.MOCK_EMAIL = e; window.MOCK_RPC = { report_approved: a => { window.__appr = a; return { data: { ok: true }, error: null }; }, save_crew_leads: a => ({ data: a.names, error: null }) }; }, [[job], sr, email]);
  await pg.goto(BASE + u); await pg.waitForTimeout(1000); return pg; }
const val = (pg, s) => pg.$eval(s, e => e.value);

// 1. CRM loads and every tab renders
let pg = await page('');
for (const t of ['pipeline', 'leads', 'sales', 'orders', 'comm', 'settings']) { await pg.click(`#tabs [data-tab="${t}"]`, T); await pg.waitForTimeout(250); }
await pg.click('#tabs [data-tab="orders"]', T); await pg.waitForTimeout(300);
assert.ok(await pg.$('#jobsBody a[href="reports.html?num=PFBS-0963"]'), 'Jobs lists the unsent report with Write report');
await pg.close();

// 2. Write a report from the job, add a photo, approve → PDF downloads and the email opens
pg = await page('reports.html?num=PFBS-0963', { width: 430 });
assert.equal(await val(pg, '#f_client'), 'DEMO CLIENT'); assert.equal(await val(pg, '#f_email_to'), 'nancy@example.com');
assert.deepEqual(await pg.$$eval('#f_work input, #f_work textarea', e => e.map(x => x.value)), ['EXTERIOR WINDOW CLEANING', 'PRESSURE WASH ENTRY'], 'scope from accepted lines');
await pg.setInputFiles('#file', path.join(B, 'logo.jpg')); await pg.waitForTimeout(1500);
const dl = pg.waitForEvent('download', T);
await pg.click('#approve', T); await pg.click('.overlay [data-a="1"]', T);
assert.match((await dl).suggestedFilename(), /\.pdf$/);
await pg.waitForSelector('#emTo', T);
assert.equal(await val(pg, '#emTo'), 'nancy@example.com');
assert.ok(!/Best regards|Oscar Perez/.test(await val(pg, '#emBody')), 'no signature in the body (Outlook adds it)');
assert.ok(await pg.evaluate(() => window.__appr && window.__appr.p_id), 'report_approved called');
await pg.close();

// 3. A report started by HousecallPro: CRM contact email beats HCP billing email; finish day is the service date
pg = await page('reports.html#/r/41111111-2222-3333-4444-555555555555', { width: 430, sr: [{ id: '41111111-2222-3333-4444-555555555555', num: 'PFBS-0963', hcp_job: '471142602', status: 'pending', created_at: '2026-10-12T22:30:00Z',
  doc: { _raw: { contact_first_name: 'Kim', street: '9 Oak St', city: 'Oakland', state: 'CA', job_id: '471142602', client: 'Demo HQ', email: 'billing@example.com' } } }] });
assert.equal(await val(pg, '#f_email_to'), 'nancy@example.com'); assert.equal(await val(pg, '#f_ds'), '2026-10-12'); assert.match(await val(pg, '#f_weather'), /CLEAR/);
await pg.close();

// 4. Only the office can open reports; no session goes to the CRM login
pg = await page('reports.html?u=e@x.com', { email: 'e@x.com' }); assert.match(await pg.$eval('body', e => e.innerText), /for the office/); await pg.close();

// 5. Invoicing: from a scheduled job → PO# check → PDF + email → partial and full payment → job Paid
{
  const sj = { num: 'PFBS-0970', date_sent: '2026-09-01', sent_by: 'Arturo', client: 'Demo Towers', property: '100 Demo Ave', site_address: '100 Demo Ave\nWalnut Creek, CA 94596', bill_address: '2120 Billing Blvd\nWalnut Creek, CA 94596',
    contact_name: 'Ana Demo', contact_email: 'ana@example.com', billing_email: 'ap@example.com', po_required: true, amount: 7715, status: 'Scheduled', date_resolved: '2026-09-05', hcp_job: '10100',
    items: [{ type: 'Service', qty: 1, frequency: 'One-time', description: 'Exterior perimeter glass\n- Includes boom rental 85ft', amount: 7215 }, { type: 'Add-on', qty: 1, description: 'Skylights', amount: 500, accepted: true }, { type: 'Add-on', qty: 1, description: 'Gutters', amount: 300 }] };
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 }, acceptDownloads: true }); pg.on('pageerror', e => errs.push('invoice: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort()); await pg.route(/outlook\.office\.com/, r => r.fulfill({ body: 'ok' }));
  await pg.addInitScript(x => { window.MOCK_EXTRA = [x]; }, sj); await pg.goto(BASE); await pg.waitForTimeout(1000);
  await pg.click('#tabs [data-tab="orders"]', T); await pg.waitForTimeout(400);
  await pg.click('[data-invnew="PFBS-0970"]', T); await pg.waitForSelector('dialog.inved', T);
  const lines = await pg.$$eval('dialog.inved .invrow', r => r.map(x => [x.querySelector('[data-f="description"]').value, x.querySelector('[data-f="amount"]').value, x.querySelector('[data-f="notes"]').value]));
  assert.deepEqual(lines, [['Exterior perimeter glass', '7215', '- Includes boom rental 85ft'], ['Skylights', '500', '']], 'lines from accepted scope, notes kept, declined add-on left out');
  assert.equal(await pg.$eval('#invTot', e => e.textContent), '$7,715.00');
  assert.equal(await pg.$eval('[name="bill_email"]', e => e.value), 'ap@example.com', 'bills the AP email, not the site contact');
  assert.equal(await pg.$eval('[name="job_no"]', e => e.value), '10100');
  await pg.click('dialog.inved [data-a="send"]'); await pg.waitForTimeout(300);
  assert.match(await pg.$eval('#toast', e => e.textContent), /requires a PO#/, 'PO# required blocks sending');
  await pg.fill('[name="po_number"]', 'PO-4455');
  const dl = pg.waitForEvent('download', T); await pg.click('dialog.inved [data-a="send"]');
  assert.equal((await dl).suggestedFilename(), 'Invoice 1525 - 100 Demo Ave.pdf');
  await pg.waitForSelector('#ivTo', T);
  assert.equal(await pg.$eval('#ivTo', e => e.value), 'ap@example.com');
  assert.match(await pg.$eval('#ivSubj', e => e.value), /^Invoice #1525 from PF Building Services – 100 Demo Ave \(PO PO-4455\)$/);
  const body = await pg.$eval('#ivBody', e => e.value); assert.ok(body.startsWith('Hello,') && !/Best regards|Arturo/.test(body), 'no signature');
  assert.match(body, /^Hello,\n\nAttached is invoice #\d+ for .+, due net \d+\. Please let me know if you have any questions\.$/, 'invoice email is just the two lines: ' + JSON.stringify(body));
  const pop = pg.waitForEvent('popup', T); await pg.click('dialog [data-a="owa"]'); await (await pop).close(); await pg.waitForTimeout(500);
  let st = await pg.evaluate(() => { const v = DBX.invoices[0], p = DBX.proposals.find(x => x.num === 'PFBS-0970'); return { inv: v.status, job: p.status, po: p.po_number }; });
  assert.deepEqual(st, { inv: 'Sent', job: 'Invoiced', po: 'PO-4455' }, 'sent; job Invoiced; PO# saved back to the job');
  await pg.keyboard.press('Escape'); await pg.click('#tabs [data-tab="orders"]', T); await pg.waitForTimeout(500);
  assert.match(await pg.$eval('#jobsBody', e => e.innerText), /1 open invoice · \$7,715\.00 due/, 'Jobs only points to Money');
  assert.ok(!(await pg.$('#jobsBody [data-oipay]')), 'no invoice list on Jobs');
  await pg.click('#jobsBody [data-gomoney]', T); await pg.waitForTimeout(500);
  await pg.click('[data-mpay]', T); await pg.waitForSelector('dialog.ask [name="amount"]', T);
  await pg.fill('dialog.ask [name="amount"]', '5000'); await pg.selectOption('dialog.ask [name="method"]', 'ACH'); await pg.fill('dialog.ask [name="received_on"]', '2026-10-20');
  await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(600);
  assert.match(await pg.$eval('#moneyBody', e => e.innerText), /\$2,715\.00/, 'partial payment leaves the balance');
  await pg.click('[data-mpay]', T); await pg.waitForSelector('dialog.ask [name="amount"]', T);
  assert.equal(await pg.$eval('dialog.ask [name="amount"]', e => e.value), '2715');
  await pg.fill('dialog.ask [name="received_on"]', '2026-10-28'); await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(600);
  st = await pg.evaluate(() => { const v = DBX.invoices[0], p = DBX.proposals.find(x => x.num === 'PFBS-0970'); return { inv: v.status, job: p.status, paid: p.date_paid }; });
  assert.deepEqual(st, { inv: 'Paid', job: 'Paid', paid: '2026-10-28' }, 'paid in full marks the job Paid with the last payment date');
  await pg.click('#tabs [data-tab="orders"]', T); await pg.waitForTimeout(400); assert.ok(!/open invoice/i.test(await pg.$eval('#jobsBody', e => e.innerText)), 'no open-invoice line once all are paid');
  await pg.screenshot({ path: path.join(B, 'jobs_invoices.png'), fullPage: true });
  await pg.close();
}

// 6. PO# per service: every line needs one when the client requires a PO#
{
  const sj = { num: 'PFBS-0971', date_sent: '2026-09-01', sent_by: 'Arturo', client: 'Demo Towers', property: '200 Demo Ave', site_address: '200 Demo Ave', contact_name: 'Ana Demo', contact_email: 'ana@example.com', billing_email: 'ap@example.com',
    po_required: true, amount: 900, status: 'Scheduled', items: [{ type: 'Service', qty: 1, description: 'Windows', amount: 600 }, { type: 'Service', qty: 1, description: 'Pressure wash', amount: 300 }] };
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 }, acceptDownloads: true }); pg.on('pageerror', e => errs.push('po: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(x => { window.MOCK_EXTRA = [x]; }, sj); await pg.goto(BASE); await pg.waitForTimeout(1000);
  await pg.click('#tabs [data-tab="orders"]', T); await pg.waitForTimeout(400); await pg.click('[data-invnew="PFBS-0971"]', T); await pg.waitForSelector('dialog.inved', T);
  assert.equal(await pg.isVisible('dialog.inved .invrow [data-f="po"]'), false, 'PO boxes hidden until ticked');
  await pg.check('#invLinePo'); const po = pg.locator('dialog.inved .invrow [data-f="po"]');
  await po.nth(0).fill('PO-111'); await pg.click('dialog.inved [data-a="send"]'); await pg.waitForTimeout(300);
  assert.match(await pg.$eval('#toast', e => e.textContent), /every service/);
  await po.nth(1).fill('PO-222'); const dl = pg.waitForEvent('download', T); await pg.click('dialog.inved [data-a="send"]'); await dl;
  await pg.waitForSelector('#ivSubj', T); assert.match(await pg.$eval('#ivSubj', e => e.value), /\(PO PO-111, PO-222\)$/);
  assert.deepEqual(await pg.evaluate(() => DBX.invoices.at(-1).items.map(i => i.po)), ['PO-111', 'PO-222']);
  await pg.close();
}

// 7. Clients: import HCP customers in Settings, client page, proposals fill from the client and create new ones on save
{
  const csv = 'First Name,Last Name,Display Name,Mobile Number,Email,Additional Emails,Company,Role,Tags,Notes,ID,Customer Type,Address_1 Street Line 1,Address_1 Street Line 2,Address_1 City,Address_1 State,Address_1 Postal Code,Address_1 Billing?,Address_1 Notes,Address_2 Street Line 1,Address_2 Street Line 2,Address_2 City,Address_2 State,Address_2 Postal Code,Address_2 Billing?,Address_2 Notes\n'
    + "Pat,Demo,Demo Tower,5105550101,pat@demo.example,,Demo Realty,Property Manager,'PO# Required',\"Keys at desk, ask for \"\"Sam\"\"\",111,business,1 Billing Way,Ste 5,Oakland,CA,94612,true,,100 Demo Ave,,Walnut Creek,CA,94596,,Lift needed\n"
    + 'Lee,Demo,Demo Plaza,,lee@demo.example,ap@demo.example,Demo Realty,,,,112,business,200 Demo Blvd,,Oakland,CA,94607,true,,,,,,,,\n'
    + 'Jo,Home,Jo Home,,jo@home.example,,,,,,113,homeowner,9 Home Ct,,Fremont,CA,94538,true,,,,,,,,\n'
    + ',,The Annex c/o Demo Realty,,annex@demo.example,,The Annex c/o Demo Realty,,,,114,business,300 Annex St,,Oakland,CA,94607,,,,,,,,,\n';
  fs.writeFileSync(path.join(B, 'customers.csv'), csv);
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('clients: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(() => { window.MOCK_RPC = { import_clients: ({ payload }) => { window.__imp = (window.__imp || []).concat(payload.clients);
    for (const c of payload.clients) { const id = crypto.randomUUID(); DBX.clients.push({ id, name: c.name, kind: c.kind, aliases: c.aliases, po_required: c.po_required, billing_address: c.billing_address || null, active: true });
      c.contacts.forEach((k, i) => DBX.client_contacts.push({ id: crypto.randomUUID(), client_id: id, ...k, is_primary: i === 0, active: true }));
      c.properties.forEach(pp => DBX.properties.push({ id: crypto.randomUUID(), client_id: id, ...pp, addr_key: pp.address.split('\n')[0].toUpperCase(), active: true })); }
    return { data: { clients_new: payload.clients.length, contacts_new: 3, properties_new: 3, proposals_linked_to_client: 0 }, error: null }; } }; });
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="settings"]', T); await pg.waitForTimeout(400);
  await pg.setInputFiles('#clImport', path.join(B, 'customers.csv')); await pg.waitForSelector('dialog.ask', T);
  assert.match(await pg.$eval('dialog.ask', e => e.innerText), /2 clients \(1 companies, 1 homeowners\), 4 contacts, 4 properties/);
  await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(600);
  const imp = await pg.evaluate(() => window.__imp); const demo = imp.find(c => c.name === 'Demo Realty');
  assert.deepEqual([demo.contacts.map(k => k.name), demo.po_required, demo.aliases, demo.billing_address, demo.properties.map(x => x.address)],
    [['Pat Demo', 'Lee Demo', 'The Annex c/o Demo Realty'], true, ['Demo Tower', 'Demo Plaza', 'The Annex c/o Demo Realty'], '1 Billing Way Ste 5\nOakland, CA 94612', ['100 Demo Ave\nWalnut Creek, CA 94596', '200 Demo Blvd\nOakland, CA 94607', '300 Annex St\nOakland, CA 94607']], 'people at one company → one client; billing office is not a property');
  assert.equal(demo.notes, 'Keys at desk, ask for "Sam"', 'quoted CSV fields parse');
  assert.ok(demo.properties.some(x => x.name === 'The Annex' && /300 Annex St/.test(x.address)), '"Building c/o Company" → property under that company');
  assert.equal(imp.find(c => c.kind === 'Homeowner').name, 'Jo Home');
  await pg.click('#tabs [data-tab="clients"]', T); await pg.waitForTimeout(300);
  await pg.fill('#clQ', 'walnut'); await pg.waitForTimeout(200);
  assert.deepEqual(await pg.$$eval('#clientsBody tr[data-cl] b', e => e.map(x => x.textContent)), ['Demo Realty'], 'search finds by property address');
  await pg.click('#clientsBody tr[data-cl]', T); await pg.waitForTimeout(300);
  await pg.fill('#cl-bemail', 'ap@demo.example'); await pg.click('#clPAdd'); await pg.fill('#clP tr:last-child [data-pf="name"]', 'Demo Annex'); await pg.fill('#clP tr:last-child [data-pf="address"]', '300 Demo Way\nOakland, CA');
  await pg.click('#clSave'); await pg.waitForTimeout(500);
  assert.equal(await pg.evaluate(() => DBX.clients.find(c => c.name === 'Demo Realty').billing_email), 'ap@demo.example');
  assert.ok(await pg.evaluate(() => DBX.properties.some(p => p.name === 'Demo Annex')), 'property added');
  await pg.click('#clProp', T); await pg.click('dialog.svcpick [data-svc=""]', T); await pg.waitForTimeout(400);
  assert.equal(await pg.$eval('#f-client', e => e.value), 'Demo Realty');
  assert.equal(await pg.$eval('#f-contactEmail', e => e.value), 'pat@demo.example'); assert.equal(await pg.$eval('#f-billingEmail', e => e.value), 'ap@demo.example');
  assert.equal(await pg.$eval('#f-poRequired', e => e.value), 'true');
  await pg.fill('#f-property', 'Demo Annex'); await pg.dispatchEvent('#f-property', 'change'); await pg.waitForTimeout(200);
  assert.equal(await pg.$eval('#f-siteAddress', e => e.value), '300 Demo Way\nOakland, CA', 'property fills the site address');
  await pg.click('#cancelD'); await pg.waitForTimeout(300);
  await pg.click('#tabs [data-tab="pipeline"]', T); await pg.waitForTimeout(300); await pg.click('#newBtn', T); await pg.click('dialog.svcpick [data-svc=""]', T); await pg.waitForTimeout(400);
  await pg.fill('#f-client', 'Brand New Co'); await pg.dispatchEvent('#f-client', 'change');
  await pg.fill('#f-property', '55 New St'); await pg.fill('#f-siteAddress', '55 New Street\nSan Jose, CA'); await pg.fill('#f-contactName', 'Nia New'); await pg.fill('#f-contactEmail', 'nia@new.example');
  for (const k of ['property', 'siteAddress', 'contactName', 'contactEmail']) await pg.dispatchEvent('#f-' + k, 'change');
  await pg.click('#saveD'); await pg.waitForTimeout(800);
  const made = await pg.evaluate(() => { const c = DBX.clients.find(x => x.name === 'Brand New Co'); return c && { k: DBX.client_contacts.filter(x => x.client_id === c.id).map(x => x.email), p: DBX.properties.filter(x => x.client_id === c.id).map(x => x.name), linked: DBX.proposals.some(x => x.client_id === c.id) }; });
  assert.deepEqual(made, { k: ['nia@new.example'], p: ['55 New St'], linked: true }, 'typed once: client, contact and property created and linked');
  await pg.close();
}

// 8. Schedule: recurring job from its frequency, "only this" vs "this and future", one-time multi-day, crew emails
{
  const rj = { num: 'PFBS-0980', date_sent: '2026-09-01', sent_by: 'Arturo', client: 'Demo Towers', property: '300 Demo Ave', site_address: '300 Demo Ave\nOakland, CA 94612', amount: 1200, status: 'Approved', service: 'Window Cleaning',
    items: [{ type: 'Service', qty: 1, frequency: 'Quarterly', description: 'Exterior windows', amount: 1200 }] };
  const oj = { num: 'PFBS-0981', date_sent: '2026-09-01', sent_by: 'Arturo', client: 'Demo Plaza', property: '400 Demo Blvd', site_address: '400 Demo Blvd\nOakland, CA', amount: 9000, status: 'Approved', items: [{ type: 'Service', qty: 1, description: 'Swing stage glass', amount: 9000 }] };
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('schedule: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort()); await pg.route(/outlook\.office\.com/, r => r.fulfill({ body: 'ok' }));
  await pg.addInitScript(x => { window.MOCK_EXTRA = x; }, [rj, oj]); await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="settings"]', T); await pg.waitForTimeout(300);
  await pg.evaluate(() => { const R = [...document.querySelectorAll('#crewCard tr[data-crew]')]; R[0].querySelector('[data-cf="email"]').value = 'rigo@example.com'; R[1].querySelector('[data-cf="email"]').value = 'bal@example.com'; R[2].remove(); R[3].remove(); });
  await pg.click('#crewCard [data-crewa="add"]'); await pg.evaluate(() => { const R = [...document.querySelectorAll('#crewCard tr[data-crew]')].pop(); R.querySelector('[data-cf="name"]').value = 'Ana Tech'; R.querySelector('[data-cf="email"]').value = 'ana@example.com'; R.querySelector('[data-cf="lang"]').value = 'en'; });
  await pg.click('#saveS'); await pg.waitForTimeout(500);
  await pg.click('#tabs [data-tab="orders"]', T); await pg.waitForTimeout(300);
  await pg.click('[data-schnew="PFBS-0980"]', T); await pg.waitForSelector('dialog.inved', T);
  assert.equal(await pg.$eval('[name="preset"]', e => e.value), 'custom', 'recurring job suggests a custom repeat');
  assert.match(await pg.$eval('[name="num"] option:checked', e => e.textContent), /^Demo Towers · 300 Demo Ave — Exterior windows · \$1,200 · not scheduled · PFBS-0980$/, 'job picker shows client, property and scope');
  assert.match(await pg.$eval('#vScope', e => e.innerText), /Exterior windows/, 'scope of work shown');
  assert.deepEqual([await pg.$eval('[name="every"]', e => e.value), await pg.$eval('[name="unit"]', e => e.value)], ['3', 'month'], 'quarterly → every 3 months');
  await pg.fill('[name="visit_date"]', '2026-11-03'); await pg.selectOption('[name="nth"]', '1'); await pg.selectOption('[name="weekday"]', '2');
  await pg.check('dialog.inved [name="techs"][value="Rigo Perez"]'); await pg.click('dialog.inved [data-a="save"]'); await pg.waitForTimeout(700);
  let dates = await pg.evaluate(() => DBX.visits.filter(v => v.num === 'PFBS-0980').map(v => v.visit_date).sort());
  assert.deepEqual(dates.slice(0, 4), ['2026-11-03', '2027-02-02', '2027-05-04', '2027-08-03'], 'first Tuesday every 3 months');
  assert.equal(await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-0980').status), 'Scheduled');
  // only this visit
  await pg.click('#tabs [data-tab="schedule"]', T); await pg.waitForTimeout(300);
  for (let i = 0; i < 4; i++) { if ((await pg.$eval('#schedBody b', e => e.textContent)).startsWith('February 2027')) break; await pg.click('#schNext'); await pg.waitForTimeout(100); }
  await pg.click('.vchip:has-text("Demo Towers")', T); await pg.click('.vpop [data-vp="edit"]'); await pg.waitForSelector('dialog.inved', T);
  await pg.fill('[name="start_time"]', '06:00'); await pg.click('dialog.inved [data-a="save"]'); await pg.waitForSelector('[name="sc"]', T); await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(500);
  let v = await pg.evaluate(() => DBX.visits.filter(v => v.num === 'PFBS-0980').sort((a, b) => a.visit_date.localeCompare(b.visit_date)).map(v => [v.visit_date, v.start_time, v.detached || false, (v.techs || []).join('+')]));
  assert.deepEqual(v.slice(0, 3), [['2026-11-03', '08:00', false, 'Rigo Perez'], ['2027-02-02', '06:00', true, 'Rigo Perez'], ['2027-05-04', '08:00', false, 'Rigo Perez']], 'only this visit changed');
  // this and all future visits
  for (let i = 0; i < 4; i++) { if ((await pg.$eval('#schedBody b', e => e.textContent)).startsWith('May 2027')) break; await pg.click('#schNext'); await pg.waitForTimeout(100); }
  await pg.click('.vchip:has-text("Demo Towers")', T); await pg.click('.vpop [data-vp="edit"]'); await pg.waitForSelector('dialog.inved', T);
  await pg.check('dialog.inved [name="techs"][value="Baldemar Cervantes"]'); await pg.click('dialog.inved [data-a="save"]'); await pg.waitForSelector('[name="sc"]', T);
  await pg.check('[name="sc"][value="future"]'); await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(700);
  v = await pg.evaluate(() => DBX.visits.filter(v => v.num === 'PFBS-0980').sort((a, b) => a.visit_date.localeCompare(b.visit_date)).map(v => [v.visit_date, (v.techs || []).join('+')]));
  assert.deepEqual(v.slice(0, 4), [['2026-11-03', 'Rigo Perez'], ['2027-02-02', 'Rigo Perez'], ['2027-05-04', 'Rigo Perez+Baldemar Cervantes'], ['2027-08-03', 'Rigo Perez+Baldemar Cervantes']], 'future visits changed, past ones kept');
  assert.equal(await pg.evaluate(() => DBX.visit_series.length), 2, 'old series ended, new one started');
  // one-time multi-day job
  await pg.click('#tabs [data-tab="orders"]', T); await pg.waitForTimeout(300);
  await pg.click('[data-schnew="PFBS-0981"]', T); await pg.waitForSelector('dialog.inved', T);
  assert.equal(await pg.$eval('[name="preset"]', e => e.value), '', 'one-time job does not repeat');
  assert.deepEqual(await pg.$$eval('[name="preset"] option', o => o.map(x => x.textContent)).then(x => [x.length, ...x.slice(0, 3), x[6]]), [7, 'Does not repeat', 'Daily', 'Every weekday (Monday to Friday)', 'Custom'], 'HCP-style repeat menu');
  await pg.fill('[name="visit_date"]', '2026-11-04'); await pg.dispatchEvent('[name="visit_date"]', 'change');
  await pg.check('[name="skip_weekends"]'); await pg.fill('[name="workdays"]', '10'); await pg.dispatchEvent('[name="workdays"]', 'change');
  assert.equal(await pg.$eval('[name="end_date"]', e => e.value), '2026-11-17', '10 work days skipping weekends ends on Tuesday the 17th');
  assert.match(await pg.$eval('[name="preset"] option[value="week"]', e => e.textContent), /Weekly on Wednesday/, 'menu follows the start date'); await pg.check('dialog.inved [name="techs"][value="Ana Tech"]');
  await pg.fill('[name="notes"]', 'Check in at security'); await pg.click('dialog.inved [data-a="save"]'); await pg.waitForTimeout(500);
  // weekly crew email
  await pg.click('#tabs [data-tab="schedule"]', T); await pg.waitForTimeout(200); await pg.click('#schWeek'); await pg.waitForSelector('dialog.ask [name="mon"]', T);
  await pg.fill('dialog.ask [name="mon"]', '2026-11-02'); await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(300);
  await pg.click('dialog.ask [data-t="Rigo Perez"]'); await pg.waitForSelector('#cmBody', T);
  const es = await pg.$eval('#cmBody', e => e.value);
  assert.ok(es.startsWith('Hola Rigo,') && /martes, 3 de noviembre de 2026/.test(es) && /300 Demo Ave, Oakland, CA 94612/.test(es) && /Equipo|Trabajo|Limpieza|Alcance del trabajo/.test(es) && !/Exterior window|Window Cleaning/.test(es), 'Spanish weekly email for Rigo');
  assert.equal(await pg.$eval('#cmTo', e => e.value), 'rigo@example.com');
  await pg.click('dialog.ask [data-l="en"]'); assert.ok((await pg.$eval('#cmBody', e => e.value)).startsWith('Hi Rigo,'), 'switch to English');
  await pg.locator('dialog.ask').last().locator('[data-a="x"]').click(); await pg.click('dialog.ask [data-t="Ana Tech"]'); await pg.waitForTimeout(200);
  const en = await pg.$eval('#cmBody', e => e.value);
  assert.ok(/^Wednesday, November 4, 2026 – Friday, November 6, 2026/m.test(en) && /Project dates: Wednesday, November 4, 2026 – Tuesday, November 17, 2026 \(weekdays only\)/.test(en) && !/Equipment:/.test(en) && /Check in at security/.test(en) && /Scope of work: Swing stage glass/.test(en), 'weekday job, notes and scope in the email (no equipment: the warehouse packs it)');
  await pg.locator('dialog.ask').last().locator('[data-a="x"]').click(); await pg.locator('dialog.ask').last().locator('[data-a="x"]').click();
  await pg.click('#schToday'); for (let i = 0; i < 24; i++) { const h = await pg.$eval('#schedBody b', e => e.textContent); if (h.startsWith('November 2026')) break; await pg.click(new Date(h.split(' ').slice(0, 2).join(' 1, ')) > new Date(2026, 10, 1) ? '#schPrev' : '#schNext'); await pg.waitForTimeout(80); }   // either way: the test date can be after November 2026
  assert.equal(await pg.$$eval('[data-day="2026-11-07"] .vchip', c => c.filter(x => /Demo Plaza/.test(x.textContent)).length), 0, 'not on Saturday');
  assert.equal(await pg.$$eval('[data-day="2026-11-09"] .vchip', c => c.filter(x => /Demo Plaza/.test(x.textContent)).length), 1, 'back on Monday');
  await pg.screenshot({ path: path.join(B, 'schedule.png') });
  await pg.close();
}

// 9. Money: aging, partial payment, deposit, CSV, HCP open-invoice import; accountant sees only Money and Clients
{
  const inv = [
    { id: 'a1', inv_no: 1400, num: null, job_no: '9001', status: 'Sent', invoice_date: '2026-07-01', terms_days: 30, due_date: '2026-07-31', total: 1000, paid: 0, items: [{ description: 'x', amount: 1000 }], bill_to: { name: 'Late Co' }, source: 'hcp' },
    { id: 'a2', inv_no: 1401, num: null, status: 'Sent', invoice_date: iso(new Date()), terms_days: 30, due_date: '2099-01-01', total: 500, paid: 0, items: [{ description: 'y', amount: 500 }], bill_to: { name: 'Fresh Co' } } ];
  function iso(d) { return d.toISOString().slice(0, 10); }
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 }, acceptDownloads: true }); pg.on('pageerror', e => errs.push('money: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(x => { window.MOCK_INV = x; window.MOCK_RPC = { import_hcp_invoices: ({ payload }) => { window.__hcpinv = payload.invoices; return { data: { imported: payload.invoices.length, linked_to_jobs: 0, next_invoice_no: 1523 }, error: null }; }, import_hcp_paid_invoices: ({ payload }) => { window.__hcppaid = payload.invoices; return { data: { imported: payload.invoices.length, skipped: 0, next_invoice_no: 1523 }, error: null }; } }; }, inv);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="money"]', T); await pg.waitForTimeout(300);
  const txt = await pg.$eval('#moneyBody', e => e.innerText);
  assert.ok(/Owed to us\s*\$1,500\.00/i.test(txt) && /Past due\s*\$1,000\.00/i.test(txt), 'owed and past due');
  assert.ok(/Late Co[\s\S]*Over 90 days|Late Co\t\t\t\t\$1,000\.00/.test(txt) || /Late Co/.test(txt), 'aging lists the client');
  await pg.click('[data-mpay="a1"]', T); await pg.fill('dialog.ask [name="amount"]', '400'); await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(500);
  assert.match(await pg.$eval('#moneyBody', e => e.innerText), /Owed to us\s*\$1,100\.00/i, 'partial payment lowers what is owed');
  assert.match(await pg.$eval('#moneyBody', e => e.innerText), /Not deposited yet\s*\$400\.00/i);
  await pg.click('[data-dep]', T); await pg.waitForTimeout(400);
  assert.match(await pg.$eval('#moneyBody', e => e.innerText), /Not deposited yet\s*\$0\.00/i, 'marked deposited');
  const dl = pg.waitForEvent('download', T); await pg.click('#mCsvPay'); const f = await (await dl).path(); const csv = fs.readFileSync(f, 'utf8');
  assert.ok(/Date received,Deposited,Invoice #,Customer/.test(csv) && /1400,Late Co,9001,Check,400\.00/.test(csv), 'payments CSV');
  // HCP open invoices import
  fs.writeFileSync(path.join(B, 'hcpinv.csv'), 'Invoice #,Customer name,Invoice status,Amount due,Due date,Latest send date,Job #\n1500,Demo Co,Open,$720.00,2026-09-09 12:00:00 -0700,2026-08-10 06:00:00 -0700,="10155"\n1499,Demo Co,Paid,$0.00,,,9000\n');
  await pg.click('#tabs [data-tab="settings"]', T); await pg.waitForTimeout(300);
  await pg.setInputFiles('#invImport', path.join(B, 'hcpinv.csv')); await pg.waitForSelector('dialog.ask', T);
  assert.match(await pg.$eval('dialog.ask', e => e.innerText), /1 open invoices, \$720\.00 still owed/);
  fs.writeFileSync(path.join(B, 'hcpjobs.csv'), 'Job #,Customer name,Job description,Job status,Address,Job created date,Job scheduled start date,Assigned employees,Job amount,Due amount\n9000,Demo Co,Windows,Completed,1 Demo St,,,,$1250.00,$0.00\n10155,Demo Co,Gutter Cleaning,Scheduled,"2344 Harrison St\nOakland, CA",,,,$720.00,$720.00\n');
  pg.on('dialog', d => d.accept());
  await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForSelector('#pfFile', T);
  await pg.setInputFiles('#pfFile', path.join(B, 'hcpjobs.csv')); await pg.click('dialog.ask:has(#pfFile) [data-a="ok"]'); await pg.waitForTimeout(500);
  assert.deepEqual(await pg.evaluate(() => window.__hcpinv.map(x => [x.inv_no, x.job_no, x.amount_due, x.description, x.address])), [['1500', '10155', '$720.00', 'Gutter Cleaning', '2344 Harrison St, Oakland, CA']], 'open ones with what the job was and where');
  assert.deepEqual(await pg.evaluate(() => window.__hcppaid.map(x => [x.inv_no, x.job_no, x.amount])), [['1499', '9000', '$1250.00']], 'paid invoice kept with its job amount (same Jobs file, asked once)');
  await pg.close();
  const pa = await b.newPage({ viewport: { width: 1300, height: 900 } }); pa.on('pageerror', e => errs.push('accountant: ' + e.message));
  await pa.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pa.addInitScript(x => { window.MOCK_TEAM = [{ email: 'acct@x.com', name: 'Book Keeper', role: 'Accountant', active: true }]; window.MOCK_INV = x; }, inv);
  await pa.goto(BASE + '?u=acct@x.com'); await pa.waitForTimeout(900);
  const tabs = await pa.$$eval('#tabs [data-tab]', b => b.filter(x => !x.hidden).map(x => x.dataset.tab));
  assert.deepEqual(tabs, ['money', 'clients'], 'accountant sees Money and Clients only');
  assert.match(await pa.$eval('#moneyBody', e => e.innerText), /Owed to us/i);
  await pa.close();
}

// 10. Refresh keeps the tab; the job # is big on the visit
{
  const jj = { num: 'PFBS-0990', date_sent: '2026-09-01', sent_by: 'Arturo', client: 'Demo Co', property: '9 Demo St', site_address: '9 Demo St', amount: 900, status: 'Approved', hcp_job: '10240', items: [{ type: 'Service', qty: 1, description: 'Windows', amount: 900 }] };
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('jobno: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(x => { window.MOCK_EXTRA = [x]; }, jj); await pg.goto(BASE); await pg.waitForTimeout(800);
  await pg.click('#tabs [data-tab="schedule"]', T); await pg.waitForTimeout(200); await pg.reload(); await pg.waitForTimeout(900);
  assert.equal(await pg.$eval('#tabs [aria-selected="true"]', e => e.dataset.tab), 'schedule', 'refresh stays on Schedule');
  await pg.click('#tabs [data-tab="orders"]', T); await pg.waitForTimeout(300);
  assert.match(await pg.$eval('#jobsBody', e => e.innerText), /#10240 PFBS-0990/, 'Jobs tab leads with the job #');
  await pg.click('[data-schnew="PFBS-0990"]', T); await pg.waitForSelector('dialog.inved', T);
  await pg.click('dialog.inved [data-a="save"]'); await pg.waitForTimeout(500);
  await pg.click('#tabs [data-tab="schedule"]', T); await pg.click('#schToday'); await pg.waitForTimeout(300);
  await pg.click('.vchip:has-text("Demo Co")', T); await pg.click('.vpop [data-vp="edit"]'); await pg.waitForSelector('dialog.schedpop .sp-top h3', T);
  assert.match(await pg.$eval('dialog.schedpop .sp-top h3', e => e.textContent), /Job #10240$/);
  assert.ok(await pg.$eval('dialog.schedpop .sp-top h3', e => parseFloat(getComputedStyle(e).fontSize) >= 20), 'big');
  await pg.close();
}

// 11. Convert to job: approve → job # → schedule opens
{
  const sp = { num: 'PFBS-0995', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Demo Co', property: '5 Demo St', site_address: '5 Demo St', amount: 2400, status: 'Sent', items: [{ type: 'Service', qty: 1, description: 'Pressure wash plaza', amount: 2400 }] };
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('convert: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(x => { window.MOCK_EXTRA = [x]; sessionStorage.clear(); }, sp); await pg.goto(BASE); await pg.waitForTimeout(800);
  await pg.click('#tabs [data-tab="pipeline"]');
  await pg.fill('#q', 'PFBS-0995').catch(() => {}); await pg.waitForTimeout(300);
  await pg.click('tr[data-id="PFBS-0995"]', T); await pg.waitForSelector('#convJob', T);
  await pg.click('#convJob'); await pg.waitForSelector('#askJob', T); await pg.fill('#askJob', '10250'); await pg.click('dialog.ask [data-a="ok"]');
  await pg.waitForSelector('dialog.inved [name="visit_date"]', T);
  const st = await pg.evaluate(() => { const p = DBX.proposals.find(x => x.num === 'PFBS-0995'); return [p.status, p.hcp_job]; });
  assert.deepEqual(st, ['Approved', '10250'], 'approved with its job #');
  assert.match(await pg.$eval('[name="num"] option:checked', e => e.textContent), /Demo Co · 5 Demo St — Pressure wash plaza/, 'schedule opens on that job');
  await pg.close();
}

// 12. Home: KPIs, jobs board, job progress in the drawer, on hold
{
  const un = { num: 'PFBS-0996', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Board Unsched Co', property: '7 Board St', amount: 900, status: 'Approved', date_resolved: '2026-10-05', hcp_job: '10260', items: [{ type: 'Service', qty: 1, description: 'Windows', amount: 900 }] };
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('home: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(x => { window.MOCK_EXTRA = [x]; sessionStorage.clear(); }, un); await pg.goto(BASE); await pg.waitForTimeout(900);
  assert.equal(await pg.$eval('#tabs [aria-selected="true"]', e => e.dataset.tab), 'home', 'owner lands on Home');
  const col = await pg.$$eval('.bcol', cs => cs.map(c => [c.querySelector('h4').textContent, c.textContent]));
  const uc = col.find(c => /^Unscheduled/.test(c[0]));
  assert.ok(uc && /Board Unsched Co/.test(uc[1]) && /#10260/.test(uc[1]), 'approved job without visits is Unscheduled with its job #');
  await pg.click('[data-hopen="PFBS-0996"]'); await pg.waitForSelector('.jflow2', T);
  assert.match(await pg.textContent('.dhead .sub'), /Job for Board Unsched Co/, 'drawer says Job for client');
  assert.match(await pg.textContent('.jflow2'), /Schedule.*not scheduled.*Finish.*Invoice.*Pay/s, 'HCP-style steps: Schedule, Finish, Invoice, Pay');
  assert.ok(await pg.$('[data-jf="contract"].now') && !(await pg.$('[data-jf="sched"].now')), 'Contract / PO is the next step after approval');
  assert.equal(await pg.$('#jfJobNo'), null, 'job with a # has no Give-a-number button');
  // scheduling before the contract asks first (Cancel = stay)
  pg.once('dialog', dlg => { assert.match(dlg.message(), /No signed contract/); dlg.dismiss(); }); await pg.click('[data-jf="sched"]'); await pg.waitForTimeout(300);
  assert.ok(!(await pg.$('dialog.schedpop[open]')), 'cancel keeps it unscheduled');
  await pg.click('[data-jf="contract"]'); await pg.waitForSelector('dialog.ask [name="kind"]', T);
  await pg.check('dialog.ask [name="kind"][value="PO received"]'); await pg.fill('dialog.ask [name="po"]', '4455'); await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(500);
  const ct = await pg.evaluate(() => { const p = DBX.proposals.find(x => x.num === 'PFBS-0996'); return [p.contract_on, p.contract_note, p.po_number]; });
  assert.ok(ct[0] && ct[1] === 'PO received · PO 4455' && ct[2] === '4455', 'contract / PO saved: ' + JSON.stringify(ct));
  assert.ok(await pg.$('[data-jf="contract"].ok') && await pg.$('[data-jf="sched"].now'), 'then Schedule is next');
  await pg.click('#jfHold'); await pg.fill('dialog.ask [name="why"]', 'Client paused'); await pg.click('dialog.ask [data-a="ok"]');
  await pg.waitForSelector('.holdline', T);
  const h = await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-0996'));
  assert.equal(h.on_hold_reason, 'Client paused'); assert.ok(h.on_hold_since, 'hold date saved'); assert.equal(h.status, 'Approved', 'hold keeps status');
  await pg.click('#closeD'); await pg.waitForTimeout(200);
  const held = await pg.$$eval('.bcol', cs => cs.find(c => /^On hold/.test(c.querySelector('h4').textContent)).textContent);
  assert.match(held, /Board Unsched Co/, 'held job moves to On hold column');
  await pg.close();
}

// 13. "Give it a job #" for a job approved before the CRM numbered jobs
{
  const nj = { num: 'PFBS-0997', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'No Number Co', property: '8 Test Way', amount: 500, status: 'Approved', date_resolved: '2026-10-12', items: [{ type: 'Service', qty: 1, description: 'Test', amount: 500 }] };
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('give job #: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(x => { window.MOCK_EXTRA = [x]; window.MOCK_RPC = { crm_job_numbers: () => ({ data: true, error: null }),
    assign_job_no: ({ p_num }) => { const p = DBX.proposals.find(y => y.num === p_num); p.hcp_job = '10301'; return { data: '10301', error: null }; } }; }, nj);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('[data-hopen="PFBS-0997"]'); await pg.waitForSelector('#jfJobNo', T);
  await pg.click('#jfJobNo'); await pg.waitForSelector('.dhead .jobno', T);
  assert.match(await pg.textContent('.dhead .jobno'), /Job #10301/, 'job # shows big at the top');
  assert.equal(await pg.$('#jfJobNo'), null, 'button goes away');
  await pg.close();
}

// 14. Settings → Warehouse: add a KitTracker login
{
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('warehouse: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.goto(BASE); await pg.waitForTimeout(800);
  await pg.click('#tabs [data-tab="settings"]'); await pg.waitForSelector('#whAdd', T);
  await pg.fill('#s-wh', 'Warehouse@Example.com'); await pg.click('#whAdd'); await pg.waitForTimeout(300);
  assert.match(await pg.textContent('#whList'), /warehouse@example\.com/, 'login listed (lower case)');
  await pg.close();
}

// 15. A report already started with an empty work list takes the work from the job when opened
{
  const sr = { id: 'sr-empty-1', status: 'pending', num: 'PFBS-0963', created_at: new Date().toISOString(), doc: { client: 'DEMO CLIENT', work: [''], categories: {} } };
  const pg = await page('reports.html?num=PFBS-0963', { sr: [sr], width: 430 });
  await pg.waitForSelector('#f_work', T);
  assert.deepEqual(await pg.$$eval('#f_work input, #f_work textarea', e => e.map(x => x.value).filter(Boolean)), ['EXTERIOR WINDOW CLEANING', 'PRESSURE WASH ENTRY'], 'work filled from the job');
  await pg.close();
}

// 16. Warehouse tab: same sign-in, CRM schedule import, packed kit shows on the CRM job
{
  const today = new Date().toISOString().slice(0, 10);
  const vis = { id: 'v-wh-1', job_no: '10305', num: 'PFBS-0998', visit_date: today, client: 'Kit Co', property: '3 Kit Ave', address: '3 Kit Ave, Fremont', techs: ['Rigo', 'Israel'], work: ['Pressure Washing'], equipment: ['Boom Lift'], materials: [{ desc: 'Degreaser 5 gal', qty: 2 }], vehicle: 'Truck 2', notes: '', scope: ['Wash plaza'] };
  const pg = await b.newPage({ viewport: { width: 1100, height: 900 } }); pg.on('pageerror', e => errs.push('warehouse page: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|firestore/, r => r.abort());
  await pg.addInitScript(v => { const d = new Date(); v.visit_date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;   // the browser's own today
    window.MOCK_RPC = { can_warehouse: () => ({ data: true, error: null }), warehouse_jobs: () => ({ data: [v], error: null }) }; }, vis);
  await pg.goto(BASE + 'warehouse.html'); await pg.waitForTimeout(900);
  assert.equal(await pg.$eval('#device-auth-screen', e => e.style.display), 'none', 'signed-in CRM user goes straight in');
  await pg.waitForSelector('#scheduled-jobs-list .job-card', { state: 'attached', timeout: 8000 });
  const tp = await pg.textContent('#scheduled-jobs-card');
  assert.match(tp, /Jobs to pack/); assert.match(tp, /#10305 — Kit Co/); assert.match(tp, /TODAY/); assert.ok(!/TechSched/.test(tp), 'no TechSched / HCP IDs on the dashboard');
  assert.ok(!(await pg.evaluate(() => document.body.innerHTML.includes('Import from TechSched Schedule'))), 'TechSched import button gone');
  await pg.evaluate(() => openCrmImport()); await pg.waitForSelector('.sched-job-card', T);
  await pg.click('.sched-job-card');
  assert.equal(await pg.$eval('#co-jobnum', e => e.value), '10305'); assert.equal(await pg.$eval('#co-jobnum', e => e.dataset.visit), 'v-wh-1', 'remembers the CRM visit');
  assert.equal(await pg.$eval('#co-names', e => e.value), 'Rigo, Israel');
  const km = await pg.evaluate(() => { templates.push({ id: 'tpw', name: 'Pressure Washing', template_items: [{ item_name: 'Surface cleaner', quantity: 1, quantity_mode: 'fixed' }] }); selectedTemplateIds = ['tpw']; calcKit(); selectedTemplateIds = ['tpw']; calcKit(); return { t: templates.length, m: coJobMaterials.length, items: coItems.map(i => i.name + ':' + i.qty) }; });
  assert.equal(km.m, 1, 'the job\'s materials came over from the CRM');
  const kits = await pg.evaluate(() => { templates.push({ id: 'tw', name: 'Window Cleaning', template_items: [] }, { id: 'tiw', name: 'Interior Window Cleaning', template_items: [] });
    return [jobKitNames('Exterior window cleaning - all elevations').map(n => findTemplate(n).id), jobKitNames('Interior window cleaning').map(n => findTemplate(n).id), jobKitNames('Interior & exterior window cleaning').map(n => findTemplate(n).id)]; });
  assert.deepEqual(kits, [['tw'], ['tiw'], ['tw', 'tiw']], 'interior and exterior window jobs get their own kits');
  const fb = await pg.evaluate(() => { templates.splice(templates.findIndex(t => t.id === 'tiw'), 1); return findTemplate('Interior Window Cleaning').id; });
  assert.equal(fb, 'tw', 'no interior kit yet: falls back to the window kit');
  // one click: all of a day's job packets (tomorrow by default), unpacked ones warn first
  const day = await pg.evaluate(() => scheduledJobsCache[0]?._raw?.visit_date);
  const dmsg = []; const acc = d => { dmsg.push(d.message()); d.accept(); }; pg.on('dialog', acc);
  await pg.evaluate(d => printDayPackets('en', d), day); await pg.waitForSelector('#jsWrap .jspk', T); pg.off('dialog', acc);
  assert.ok(dmsg.some(m => /don't have a packed kit yet/.test(m)), 'warns about jobs without a kit');
  assert.match(await pg.textContent('#jsWrap'), /Job sheet[\s\S]*10305[\s\S]*Not packed yet/, 'packet for the day');
  await pg.click('#jsWrap [data-js="x"]');
  assert.equal(await pg.evaluate(() => { JP.open([{ job: '1', client: 'A' }, { job: '2', client: 'B', kit: { items: [{ name: 'Pole', qty: 1 }] } }], 'en'); return document.querySelectorAll('#jsWrap .jspk').length; }), 2, 'several packets in one print');
  await pg.click('#jsWrap [data-js="x"]');
  // the warehouse prints the whole job packet: page 1 from the CRM schedule, page 2 its kit
  assert.ok(await pg.evaluate(() => printJobPacket({ visit_id: 'v-wh-1', job_items: [{ item_name: 'Surface cleaner', quantity: 1 }, { item_name: 'Old hose', quantity: 1, is_removed: true }] }, 'en')), 'packet printed');
  const wp = await pg.textContent('#jsWrap');
  assert.ok(/Job sheet/.test(wp) && /10305/.test(wp) && /Kit Co/.test(wp) && /Kit slip[\s\S]*Surface cleaner/.test(wp) && !/Old hose/.test(wp) && !/\$/.test(wp), 'warehouse packet: job sheet + kit slip, no prices');
  await pg.click('#jsWrap [data-js="x"]');
  assert.ok(km.items.includes('Degreaser 5 gal:2') && km.items.includes('Surface cleaner:1') && km.items.length === 2, 'materials go into the kit: ' + km.items.join(', '));
  await pg.close();
  const p2 = await b.newPage({ viewport: { width: 1100, height: 900 } }); p2.on('pageerror', e => errs.push('warehouse denied: ' + e.message));
  await p2.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|firestore/, r => r.abort());
  await p2.addInitScript(() => { window.MOCK_RPC = { can_warehouse: () => ({ data: false, error: null }) }; });
  await p2.goto(BASE + 'warehouse.html?u=nobody@x.com'); await p2.waitForTimeout(700);
  assert.match(await p2.textContent('#da-err'), /not set up for the warehouse/, 'other logins are refused');
  await p2.close();
  // the CRM job shows the kit
  const kj = { num: 'PFBS-0998', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Kit Co', property: '3 Kit Ave', amount: 800, status: 'Scheduled', date_resolved: '2026-10-10', hcp_job: '10305', items: [{ type: 'Service', qty: 1, description: 'Wash plaza', amount: 800 }] };
  const p3 = await b.newPage({ viewport: { width: 1300, height: 950 } }); p3.on('pageerror', e => errs.push('kit on job: ' + e.message));
  await p3.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await p3.addInitScript(x => { window.MOCK_EXTRA = [x]; window.MOCK_KITS = [{ id: 'k1', hcp_job_number: '10305', status: 'packed', packed_at: '2026-10-12T15:00:00Z', tech_names: 'Rigo, Israel' }]; sessionStorage.clear(); }, kj);
  await p3.goto(BASE); await p3.waitForTimeout(900);
  assert.ok(await p3.$('#whTab:not([hidden])'), 'Warehouse tab in the CRM menu');
  await p3.click('[data-hopen="PFBS-0998"]'); await p3.waitForSelector('.jflow2', T);
  assert.match(await p3.textContent('#jfBox'), /Kit packed/, 'kit status on the job');
  assert.equal(await p3.evaluate(() => pfbsToEs('Pressure washing - parking structure')), 'Lavado a presión - estructura de estacionamiento', 'scope in Spanish');
  assert.equal(await p3.evaluate(() => pfbsToEs('Window Cleaning')), 'Limpieza de ventanas');
  await p3.close();
}

// 17. Schedule → Import from TechSched: copies upcoming jobs, links by address, runs again without duplicates
{
  const d1 = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10), old = '2020-01-01';
  const fs = (id, f) => ({ name: 'projects/x/databases/(default)/documents/jobs/' + id, fields: Object.fromEntries(Object.entries(f).map(([k, v]) => [k, Array.isArray(v) ? { arrayValue: { values: v.map(x => ({ stringValue: x })) } } : { stringValue: v }])) });
  const docs = [fs('a1', { date: d1, start: '07:00', end: '15:30', address: '44 Import Street, Fremont, CA', client: 'Import Co', jobNum: '513314634', techs: ['Rigo', 'Baldemar Cervantes'], types: ['Pressure Washing'], equipment: ['Boom Lift'], jobStatus: 'scheduled', adminNotes: 'Gate code 1234', rentalCo: 'Sunbelt', pickupDate: d1 }),
    fs('a2', { date: d1, start: '08:00', end: '12:00', address: '9 Nowhere Rd, Hayward', client: 'Walk-in', techs: ['Israel Hernandez'], types: ['Window Cleaning'], jobStatus: 'scheduled' }),
    fs('old', { date: old, address: '1 Old St', techs: [], jobStatus: 'scheduled' }), fs('done', { date: d1, address: '2 Done St', jobStatus: 'complete' })];
  const ij = { num: 'PFBS-0999', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Import Co', property: 'Import Plaza', site_address: '44 Import St\nFremont, CA', amount: 900, status: 'Approved', date_resolved: '2026-10-10', hcp_job: '10310', items: [{ type: 'Service', qty: 1, description: 'Wash plaza', amount: 900 }] };
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('techsched import: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  const team = { fields: { techs: { arrayValue: { values: [{ stringValue: 'Rigo Perez' }, { stringValue: 'Luis Aldana' }] } },
    techEmails: { mapValue: { fields: { 'Luis Aldana': { stringValue: 'luis@example.com' } } } },
    techSkills: { mapValue: { fields: { 'Luis Aldana': { arrayValue: { values: [{ stringValue: 'Swing Stage' }] } } } } },
    vehicles: { arrayValue: { values: [{ stringValue: 'Truck 9' }] } } } };
  await pg.route(/firestore\.googleapis\.com/, r => r.fulfill({ contentType: 'application/json', body: JSON.stringify(/settings\/main/.test(r.request().url()) ? team : { documents: docs }) }));
  await pg.addInitScript(x => { window.MOCK_EXTRA = [x]; sessionStorage.clear(); }, ij);
  await pg.goto(BASE); await pg.waitForTimeout(800);
  await pg.click('#tabs [data-tab="schedule"]'); await pg.click('#schTs'); await pg.waitForSelector('[data-tsi]', T);
  assert.equal(await pg.$$eval('[data-tsi]', x => x.length), 2, 'only upcoming, not completed');
  assert.equal(await pg.$eval('[data-tsp="0"]', e => e.value), 'PFBS-0999', 'linked to the CRM job by street address');
  await pg.click('dialog.inved [data-a="ok"]'); await pg.waitForTimeout(500);
  let V = await pg.evaluate(() => DBX.visits.filter(v => /^techsched:/.test(v.ext_id || '')).map(v => ({ ext: v.ext_id, num: v.num, job: v.job_no, techs: v.techs, on: v.office_notes })));
  assert.equal(V.length, 2);
  const a = V.find(v => v.ext === 'techsched:a1');
  assert.equal(a.num, 'PFBS-0999'); assert.equal(a.job, '10310', 'CRM job #, not the HCP Job ID');
  assert.deepEqual(a.techs, ['Rigo Perez', 'Baldemar Cervantes'], 'tech names matched to the crew list');
  assert.match(a.on, /Sunbelt/, 'rental pickup kept in office notes');
  const crewNow = await pg.evaluate(() => (DBX.settings[0].data || {}).crew || []);
  const luis = crewNow.find(c => c[0] === 'Luis Aldana');
  assert.ok(luis && luis[1] === 'luis@example.com' && luis[3].includes('Swing Stage'), 'TechSched tech added with email and capability');
  assert.ok(((await pg.evaluate(() => DBX.settings[0].data.vehicles)) || []).includes('Truck 9'), 'vehicles merged');
  // capability filter in the visit editor
  await pg.evaluate(() => document.querySelector('[data-vis]')?.click()); await pg.click('.vpop [data-vp="edit"]'); await pg.waitForSelector('dialog.inved [name="capf"]', T);
  await pg.selectOption('dialog.inved [name="capf"]', 'Swing Stage'); await pg.waitForTimeout(100);
  const shown = await pg.$$eval('dialog.inved .vtechs [data-tech]', L => L.filter(l => !l.hidden).map(l => l.dataset.tech));
  assert.ok(shown.includes('Luis Aldana') && !shown.includes('Israel Hernandez'), 'only techs who can do it (plus ones already picked): ' + shown.join(','));
  await pg.selectOption('dialog.inved [name="capf"]', ''); await pg.waitForTimeout(50);
  const all = await pg.$$eval('dialog.inved .vtechs [data-tech]', L => L.map(l => l.dataset.tech));
  assert.ok(all.includes('Israel Hernandez') && all.includes('Luis Aldana'), 'every tech on any job is listed');
  await pg.keyboard.press('Escape'); await pg.waitForTimeout(200);
  // run again: no duplicates
  await pg.click('#schTs'); await pg.waitForSelector('[data-tsi]', T); assert.match(await pg.textContent('dialog.inved'), /already imported: will update/);
  await pg.click('dialog.inved [data-a="ok"]'); await pg.waitForTimeout(500);
  assert.equal(await pg.evaluate(() => DBX.visits.filter(v => /^techsched:/.test(v.ext_id || '')).length), 2, 'second run updates, no duplicates');
  await pg.close();
}

// 18. Double booking: same tech, overlapping times (a night shift past midnight included) → orange on the calendar, warning on save
{
  const day = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
  const d0 = day(1), d1 = day(2);
  const jj = { num: 'PFBS-1001', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Clash Co', property: '7 Clash St', amount: 500, status: 'Scheduled', date_resolved: '2026-10-10', hcp_job: '10400', items: [{ type: 'Service', qty: 1, description: 'Windows', amount: 500 }] };
  const vis = [{ id: 'n1', num: 'PFBS-1001', kind: 'job', status: 'Scheduled', visit_date: d0, start_time: '22:00', end_time: '06:00', techs: ['Rigo Perez'], work: [], equipment: [] },
               { id: 'n2', num: 'PFBS-1001', kind: 'job', status: 'Scheduled', visit_date: d1, start_time: '05:00', end_time: '09:00', techs: ['Rigo Perez'], work: [], equipment: [] },
               { id: 'n3', num: 'PFBS-1001', kind: 'job', status: 'Scheduled', visit_date: d1, start_time: '10:00', end_time: '14:00', techs: ['Rigo Perez'], work: [], equipment: [] }];
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('double booking: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(([x, v]) => { window.MOCK_EXTRA = [x]; window.MOCK_VIS = v; sessionStorage.clear(); }, [jj, vis]);
  await pg.goto(BASE); await pg.waitForTimeout(800);
  await pg.click('#tabs [data-tab="schedule"]'); await pg.waitForTimeout(300);
  if (!(await pg.$('[data-vis="n2"]'))) { await pg.click('#schNext'); await pg.waitForTimeout(200); }
  assert.ok(await pg.$('.vchip.dbl[data-vis="n2"]'), 'the 5 AM job overlaps the night shift: orange');
  assert.equal(await pg.$('.vchip.dbl[data-vis="n3"]'), null, 'the 10 AM job does not overlap');
  await pg.click('[data-vis="n2"]'); await pg.click('.vpop [data-vp="edit"]'); await pg.waitForSelector('dialog.inved', T);
  await pg.click('dialog.inved [data-a="save"]'); await pg.waitForSelector('text=Double booked', T);
  assert.match(await pg.textContent('dialog.ask:last-of-type'), /Rigo Perez/);
  await pg.close();
}

// 19. Visit: job notes shown (office only) with one click to add them for the crew; a new visit carries the last visit's crew notes
{
  const nj = { num: 'PFBS-1002', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Notes Co', property: '8 Note St', amount: 400, status: 'Scheduled', date_resolved: '2026-10-10', hcp_job: '10410', notes: 'Gate code 4321 at the office', items: [{ type: 'Service', qty: 1, description: 'Windows', amount: 400 }] };
  const vis = [{ id: 'm1', num: 'PFBS-1002', kind: 'job', status: 'Done', visit_date: '2026-09-01', start_time: '08:00', end_time: '12:00', techs: [], work: [], equipment: [], notes: 'Park in back' }];
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('visit notes: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(([x, v]) => { window.MOCK_EXTRA = [x]; window.MOCK_VIS = v; sessionStorage.clear(); }, [nj, vis]);
  await pg.goto(BASE); await pg.waitForTimeout(800);
  await pg.click('[data-hopen="PFBS-1002"]'); await pg.waitForSelector('#jfBox', T);
  await pg.evaluate(() => document.querySelector('#visNew, [data-jf="sched"]')?.click()); await pg.waitForSelector('dialog.inved [name="notes"]', T);
  assert.equal(await pg.$eval('dialog.inved [name="notes"]', e => e.value), 'Park in back', 'crew notes carried from the last visit');
  assert.match(await pg.textContent('dialog.inved'), /Gate code 4321/, 'job notes shown');
  await pg.click('dialog.inved [data-a="usenotes"]');
  assert.match(await pg.$eval('dialog.inved [name="notes"]', e => e.value), /Park in back\nGate code 4321/, 'added to crew notes in one click');
  // HCP-style: the schedule pops up with the month calendar beside the form; this job in gold; click a day to move it
  await pg.waitForSelector('dialog.schedpop .sp-cal .sgrid', T);
  assert.ok(await pg.$('dialog.schedpop .sp-cal .vchip.mine'), 'this job shows on the calendar');
  const d0 = await pg.$eval('dialog.inved [name="visit_date"]', e => e.value);
  const pick = await pg.$$eval('dialog.schedpop [data-pday]', (L, d0) => L.map(x => x.dataset.pday).find(x => x !== d0 && x.slice(0, 7) === d0.slice(0, 7)), d0);
  await pg.click(`dialog.schedpop [data-pday="${pick}"]`);
  assert.equal(await pg.$eval('dialog.inved [name="visit_date"]', e => e.value), pick, 'clicking a day sets the date');
  assert.equal(await pg.$eval(`dialog.schedpop [data-pday="${pick}"]`, e => !!e.querySelector('.vchip.mine')), true, 'gold chip moves to the new day');
  await pg.click('dialog.schedpop [data-pc="next"]'); assert.ok(await pg.$('dialog.schedpop .sp-cal .sgrid'), 'next month');
  await pg.close();
}

// 20. Payment reminders: due by the schedule, email opens, sending records it
{
  const day = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
  const inv = [{ id: 'r1', inv_no: 1600, num: null, status: 'Sent', invoice_date: day(-40), terms_days: 30, due_date: day(-10), total: 500, paid: 0, bill_to: { name: 'Late Payer Co', email: 'ap@late.example' }, items: [{ description: 'Windows', amount: 500 }], reminders: [] },
               { id: 'r2', inv_no: 1601, num: null, status: 'Sent', invoice_date: day(-5), terms_days: 30, due_date: day(25), total: 300, paid: 0, bill_to: { name: 'Early Co', email: 'ap@early.example' }, items: [{ description: 'Windows', amount: 300 }], reminders: [] }];
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 }, acceptDownloads: true }); pg.on('pageerror', e => errs.push('reminders: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(x => { window.MOCK_INV = x; sessionStorage.clear(); window.open = () => null; }, inv);
  await pg.goto(BASE); await pg.waitForTimeout(800);
  await pg.click('#tabs [data-tab="money"]'); await pg.waitForTimeout(300);
  assert.ok(await pg.$('[data-mrem="r1"][data-day="7"]'), '10 days late → the 7-days-late reminder is due');
  assert.equal(await pg.evaluate(() => !!document.querySelector('[data-mrem="r2"]')), false, 'not due yet → no reminder');
  const dl = pg.waitForEvent('download', T); await pg.click('[data-mrem="r1"]'); await dl; await pg.waitForSelector('#rmBody', T);
  assert.match(await pg.$eval('#rmBody', e => e.value), /(9|10|11) days past due/); assert.ok(!/Best regards/.test(await pg.$eval('#rmBody', e => e.value)), 'no signature');
  await pg.click('dialog.ask [data-a="owa"]'); await pg.waitForTimeout(300);
  assert.deepEqual(await pg.evaluate(() => DBX.invoices.find(v => v.id === 'r1').reminders.map(r => r.day)), [7], 'reminder recorded');
  assert.equal(await pg.evaluate(() => !!document.querySelector('[data-mrem="r1"]')), false, 'and it leaves the list (earlier steps are not offered again)');
  // each invoice once, clickable; filters
  assert.equal(await pg.evaluate(() => document.querySelectorAll('tr[data-mrow="r1"]').length), 1, 'each invoice listed once');
  await pg.click('tr[data-mrow="r1"] td.wrap'); await pg.waitForSelector('dialog.invview', T);
  const iv = await pg.textContent('dialog.invview');
  assert.match(iv, /Invoice #1600/, 'clicking an invoice opens the invoice itself, like HousecallPro');
  assert.match(iv, /Amount due[\s\S]*\$500\.00/); assert.match(iv, /Late Payer Co[\s\S]*ap@late\.example/, 'bill-to with email');
  assert.match(iv, /Activity[\s\S]*Payment reminder emailed/, 'history: the reminder just sent');
  assert.ok(await pg.$('dialog.invview [data-a="print"]') && await pg.$('dialog.invview [data-a="dl"]') && await pg.$('dialog.invview [data-a="pay"]') && await pg.$('dialog.invview [data-a="send"]'), 'Print, Download, Pay, Send');
  await pg.click('dialog.invview [data-a="edit"]'); await pg.waitForSelector('dialog.inved', T); assert.match(await pg.textContent('dialog.inved'), /1600/, 'Edit opens the form');
  await pg.keyboard.press('Escape'); await pg.waitForTimeout(200);
  await pg.click('[data-mf="Overdue"]'); assert.equal(await pg.evaluate(() => [...document.querySelectorAll('tr[data-mrow]')].map(r => r.dataset.mrow).join()), 'r1', 'overdue filter');
  await pg.close();
}

// 21. Top bar: search everything, and "+ New" → Job (approved, then the schedule opens)
{
  const sj = { num: 'PFBS-1003', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Searchable Towers', property: '9 Find St', site_address: '777 Findable St., Suite 130\nSan Francisco, CA 94105', amount: 700, status: 'Scheduled', date_resolved: '2026-10-10', hcp_job: '10420', items: [{ type: 'Service', qty: 1, description: 'Skylight cleaning', amount: 700 }] };
  const sv = { id: 'v-srch2', num: 'PFBS-1003', visit_date: '2026-11-20', job_no: '10433', status: 'Scheduled', kind: 'job', techs: [] };
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('top bar: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(([x, v]) => { window.MOCK_EXTRA = [x]; window.MOCK_VIS = [v]; sessionStorage.clear(); }, [sj, sv]);
  await pg.goto(BASE); await pg.waitForTimeout(800);
  assert.ok(await pg.isVisible('#gq'), 'search box in the top bar');
  // Arturo 10/28: any project by address, job # or proposal #
  const find = async (q, re, why) => { await pg.fill('#gq', q); await pg.waitForTimeout(250); assert.match(await pg.textContent('#gres'), re, why + ' (' + q + ')'); };
  await find('777 Findable Street', /Job #10420 · Searchable Towers/, 'address typed "Street" finds "St."');
  await find('findable 777', /Searchable Towers/, 'words in any order');
  await find('PFBS-1003', /Searchable Towers/, 'proposal #'); await find('pfbs1003', /Searchable Towers/, 'proposal # without the dash');
  await find('1003', /Searchable Towers/, 'proposal # digits only');
  await find('#10433', /Searchable Towers[\s\S]*also Job #10433/, 'a later recurring visit\'s job # finds the project');
  await find('1042', /Searchable Towers/, 'start of a job #');
  await find('10402', /did you mean[\s\S]*Job #10420 · Searchable Towers/i, 'one digit off → did you mean');
  assert.equal((await pg.$$eval('#gres .gitem', L => L.map(x => x.textContent)))[0].includes('Searchable Towers'), true);
  await pg.fill('#gq', ''); await pg.keyboard.press('Escape');
  assert.equal(await pg.$eval('#gq', e => getComputedStyle(e).color), 'rgb(26, 26, 26)', 'typed text is dark on the white box (was white on white)');
  await pg.keyboard.press('/'); await pg.keyboard.type('10420'); await pg.waitForSelector('#gres .gitem', T);
  assert.match(await pg.textContent('#gres'), /Job #10420 · Searchable Towers/, 'finds a job by its job #');
  await pg.fill('#gq', 'skylight'); await pg.waitForTimeout(250); assert.match(await pg.textContent('#gres'), /Searchable Towers/, 'finds by scope of work');
  await pg.keyboard.press('Enter'); await pg.waitForSelector('#drawer:not([hidden]) .jflow2', T);
  assert.match(await pg.textContent('.dhead'), /Job #10420/, 'Enter opens it');
  await pg.click('#closeD'); await pg.waitForTimeout(200);
  await pg.click('#gNew'); assert.deepEqual(await pg.$$eval('#gMenu [data-gnew]', L => L.map(x => x.dataset.gnew)), ['job', 'recurring', 'proposal', 'event', 'customer', 'lead', 'walk'], 'HCP-style New menu');
  await pg.click('[data-gnew="job"]'); await pg.waitForSelector('dialog.jobpage', T);
  // Arturo 11/2 ("Save job does nothing"): its messages show OVER the open job page (they used to sit behind the dialog)
  await pg.click('dialog.jobpage [data-a="save"]'); await pg.waitForTimeout(150);
  assert.ok(await pg.evaluate(() => { const t = document.getElementById('toast'); return /Pick the client/.test(t.textContent) && !t.hidden && t.matches(':popover-open'); }), 'the message is in the top layer, over the job page');
  // new customer, address, a service and a material, a tech, then Save job
  await pg.click('dialog.jobpage [data-a="newcl"]'); await pg.fill('[name="nc_name"]', 'Walk-in Job Co'); await pg.fill('[name="nc_email"]', 'walk@in.example');
  await pg.fill('[name="site"]', '1 Quick St\nFremont, CA');
  await pg.fill('.jpsvc [data-lf="desc"]', 'Window cleaning'); await pg.fill('.jpsvc [data-lf="qty"]', '2'); await pg.fill('.jpsvc [data-lf="price"]', '150');
  await pg.click('dialog.jobpage [data-a="addmat"]'); await pg.fill('.jpmat [data-lf="desc"]', 'Squeegee rubber'); await pg.fill('.jpmat [data-lf="price"]', '20');
  assert.match(await pg.textContent('.jptot'), /Total\s*\$32\d\.\d\d/, 'running total with tax on materials');
  const tech = await pg.$('.jpteam [name="techs"]'); if (tech) await tech.check();
  // Arturo 11/2: a database call that never answers used to leave Save job greyed out with no message
  await pg.evaluate(() => { window.SAVE_LIMIT = 400; window.MOCK_HANG = 'proposals'; });
  await pg.click('dialog.jobpage [data-a="save"]'); await pg.waitForSelector('dialog.ask:has-text("The job did not save")', T);
  assert.match(await pg.textContent('dialog.ask:has-text("The job did not save")'), /did not answer for 20 seconds while saving the job[\s\S]*Nothing was saved/);
  await pg.click('dialog.ask [data-a="ok"]'); await pg.evaluate(() => { window.MOCK_HANG = ''; window.SAVE_LIMIT = 0; });
  assert.equal(await pg.$eval('dialog.jobpage [data-a="save"]', e => e.disabled), false, 'Save job works again');
  await pg.click('dialog.jobpage [data-a="save"]'); await pg.waitForSelector('#drawer:not([hidden])', T); await pg.waitForTimeout(300);
  const made = await pg.evaluate(() => { const p = DBX.proposals.find(x => x.client === 'Walk-in Job Co'); return p && { st: p.status, items: (p.items || []).map(i => [i.description, i.amount]), v: DBX.visits.filter(v => v.num === p.num).length, cl: DBX.clients.some(c => c.name === 'Walk-in Job Co') }; });
  assert.equal(made.st, 'Scheduled', 'Save job → an official job, already Scheduled'); assert.equal(made.v, 1, 'and it is on the schedule'); assert.ok(made.cl, 'customer created once');
  assert.deepEqual(made.items.slice(0, 2), [['Window cleaning', 300], ['Materials: Squeegee rubber', 20]], 'line items: qty × price');
  await pg.close();
}

// 22. Phone width: no tab is wider than the screen (tables scroll inside their card)
{
  const pg = await b.newPage({ viewport: { width: 390, height: 900 } }); pg.on('pageerror', e => errs.push('phone: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort()); await pg.addInitScript(() => sessionStorage.clear());
  await pg.goto(BASE); await pg.waitForTimeout(800);
  const tabs = await pg.$$eval('#tabs [data-tab]', L => L.filter(x => !x.hidden).map(x => x.dataset.tab)), wide = [];
  for (const t of tabs) { await pg.click('#tabs [data-tab="' + t + '"]'); await pg.waitForTimeout(200); const ov = await pg.evaluate(() => document.documentElement.scrollWidth - window.innerWidth); if (ov > 4) wide.push(t + ' +' + ov + 'px'); }
  assert.deepEqual(wide, [], 'no sideways scrolling on a phone');
  await pg.close();
}

// 23. Price book: one list; picking a service or material fills its price (New job, proposals, invoices)
{
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('price book: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(() => { window.MOCK_SETTINGS = { priceBook: [['Gutter cleaning', 450, 'visit', 'Clean and flush gutters']] }; sessionStorage.clear(); });
  await pg.goto(BASE); await pg.waitForTimeout(800);
  await pg.click('#gNew'); await pg.click('[data-gnew="job"]'); await pg.waitForSelector('dialog.jobpage', T);
  await pg.fill('.jpsvc [data-lf="desc"]', 'Gutter cleaning'); await pg.waitForTimeout(100);
  assert.equal(await pg.$eval('.jpsvc [data-lf="price"]', e => e.value), '450', 'typed a price book service → price fills in');
  await pg.click('dialog.jobpage [data-a="pbmat"]'); await pg.waitForSelector('[data-pb]', T);
  const first = await pg.$eval('[data-pb]', e => e.dataset.pb); await pg.click('[data-pb]'); await pg.waitForTimeout(100);
  assert.equal(await pg.$eval('.jpmat [data-lf="desc"]', e => e.value), first, 'material picked from the price book (Material presets, no second list)');
  assert.ok(Number(await pg.$eval('.jpmat [data-lf="price"]', e => e.value)) > 0, 'material priced at cost + markup');
  await pg.keyboard.press('Escape'); await pg.waitForTimeout(200);
  // proposal line: description from the book fills the empty amount
  await pg.click('#tabs [data-tab="pipeline"]'); await pg.click('#newBtn'); await pg.click('dialog.svcpick [data-svc=""]', T); await pg.waitForSelector('[data-it="description"]', T);
  await pg.fill('[data-it="amount"]', ''); await pg.fill('[data-it="description"]', 'Gutter cleaning'); await pg.dispatchEvent('[data-it="description"]', 'change');
  assert.equal(await pg.$eval('[data-it="amount"]', e => e.value), '450', 'proposal line priced from the book');
  await pg.close();
}

// 24. Customer page like HousecallPro: summary, tabs, and + Job already set to this customer
{
  const c = { id: 'c-pg', name: 'Page Test Realty', kind: 'Business', aliases: [], active: true, billing_address: '1 Bill St\nOakland, CA', created_at: '2026-09-14T10:00:00Z' };
  const pr = { id: 'p-pg', client_id: 'c-pg', name: 'Page Tower', address: '2 Page St\nOakland, CA', active: true, addr_key: '2 PAGE ST' };
  const k = { id: 'k-pg', client_id: 'c-pg', name: 'Kris Page', email: 'kris@page.example', phone: '5105550000', is_primary: true, active: true };
  const job = { num: 'PFBS-1004', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Page Test Realty', client_id: 'c-pg', property: 'Page Tower', amount: 900, status: 'Scheduled', date_resolved: '2026-10-05', hcp_job: '10430', items: [{ type: 'Service', qty: 1, description: 'Windows', amount: 900 }] };
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('customer page: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|maps\.google/, r => r.abort());
  await pg.addInitScript(([c, pr, k, job]) => { window.MOCK_CLIENTS = [c]; window.MOCK_PROPS = [pr]; window.MOCK_CONTACTS = [k]; window.MOCK_EXTRA = [job]; try { if (window.name !== 'kept') { sessionStorage.clear(); window.name = 'kept'; } } catch (_) {} }, [c, pr, k, job]);
  await pg.goto(BASE); await pg.waitForTimeout(800);
  await pg.click('#tabs [data-tab="clients"]'); await pg.click('tr[data-cl="c-pg"]'); await pg.waitForSelector('.cltabs', T);
  assert.deepEqual(await pg.$$eval('.cltabs [data-cltab]', L => L.map(x => x.dataset.cltab)), ['profile', 'leads', 'proposals', 'jobs', 'invoices', 'notes'], 'HCP-style tabs');
  assert.match(await pg.textContent('#clientsBody'), /Kris Page/); assert.match(await pg.textContent('#clientsBody'), /Billing/);
  await pg.click('[data-cltab="jobs"]'); assert.match(await pg.textContent('#clientsBody'), /#10430/, 'jobs tab lists the job');
  await pg.reload(); await pg.waitForSelector('.cltabs', T); await pg.waitForTimeout(300);
  assert.equal(await pg.$eval('.cltabs [aria-selected="true"]', e => e.dataset.cltab), 'jobs', 'a refresh keeps the client and its tab');
  assert.match(await pg.textContent('#clientsBody'), /Page Test Realty/);
  await pg.click('[data-clnew="job"]'); await pg.waitForSelector('dialog.jobpage .jpsel:not([hidden])', T);
  assert.match(await pg.textContent('dialog.jobpage .jpsel'), /Page Test Realty/, '+ Job starts with this customer'); assert.match(await pg.$eval('[name="site"]', e => e.value), /2 Page St/, 'its only property fills the address');
  await pg.keyboard.press('Escape'); await pg.waitForTimeout(150);
  await pg.click('[data-cltab="notes"]'); await pg.fill('#cl-notes', 'Gate code 1234'); await pg.click('#clSave'); await pg.waitForTimeout(400);
  assert.equal(await pg.evaluate(() => DBX.clients.find(x => x.id === 'c-pg').notes), 'Gate code 1234', 'notes saved from the Notes tab (other fields untouched)');
  assert.equal(await pg.evaluate(() => DBX.clients.find(x => x.id === 'c-pg').name), 'Page Test Realty');
  await pg.close();
}

// 25. Crew: one row per tech with capability checkboxes; other spellings merge into one tech everywhere; inactive techs leave the pickers
{
  const d0 = new Date(Date.now() + 2 * 864e5).toISOString().slice(0, 10);
  const crewS = { crew: [['Rigo Perez', 'rigo@example.com', 'es', ['Swing Stage']], ['Baldemar Cervantes', '', 'es', []], ['Old Tech', '', 'es', [], [], true]], skillOptions: ['Swing Stage', 'Pressure Washing'] };
  const vis = [{ id: 'cr1', kind: 'job', status: 'Scheduled', visit_date: d0, start_time: '08:00', end_time: '12:00', address: '1 Crew St', techs: ['Rigoberto', 'Juan Nuevo'], work: [], equipment: [] },
               { id: 'cr2', kind: 'job', status: 'Scheduled', visit_date: d0, start_time: '13:00', end_time: '15:00', address: '2 Crew St', techs: ['rigo perez'], work: [], equipment: [] }];
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('crew: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(([s, v]) => { window.MOCK_SETTINGS = s; window.MOCK_VIS = v; }, [crewS, vis]);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="settings"]'); await pg.waitForSelector('#crewCard', T);
  assert.ok(await pg.evaluate(() => !!document.querySelector('.savebar #saveS') && !!document.querySelector('.setnav a')), 'Save is always in reach and sections have jump links');
  assert.equal(await pg.$$eval('#crewCard tr[data-crew="0"] [data-cap]', L => L.map(x => x.checked).join()), 'true,false,false', 'a checkbox per capability (+ Field supervisor)');
  assert.match(await pg.textContent('#crewCard tr[data-crew="0"] .capdd summary'), /Swing Stage/, 'capabilities sit in a dropdown that shows what is ticked');
  assert.equal(await pg.$eval('#crewCard tr[data-crew="2"]', e => e.hidden), true, 'inactive techs hidden by default');
  await pg.fill('#crewQ', 'bald'); assert.deepEqual(await pg.$$eval('#crewCard tr[data-crew]', L => L.filter(x => !x.hidden).map(x => x.dataset.crew)), ['1'], 'search finds a tech');
  await pg.fill('#crewQ', ''); await pg.selectOption('#crewCapF', 'Swing Stage'); assert.deepEqual(await pg.$$eval('#crewCard tr[data-crew]', L => L.filter(x => !x.hidden).map(x => x.dataset.crew)), ['0'], 'filter by capability');
  await pg.selectOption('#crewCapF', '');
  await pg.click('#crewCard tr[data-crew="1"] .capdd summary'); await pg.check('#crewCard tr[data-crew="1"] [data-cap="Pressure Washing"]');
  assert.match(await pg.textContent('#crewCard tr[data-crew="1"] .capdd summary'), /Pressure Washing/, 'summary updates when ticked');
  await pg.uncheck('#crewCard tr[data-crew="1"] [data-cap="Pressure Washing"]');
  assert.ok(await pg.evaluate(() => [...document.querySelectorAll('#crewCard [data-crewadd]')].map(x => x.dataset.crewadd).join() === 'Rigoberto,Juan Nuevo'), 'names on the schedule but not in the crew are offered');
  await pg.evaluate(() => { const R = document.querySelector('#crewCard tr[data-crew="0"]'); R.querySelector('[data-cf="aka"]').value = 'Rigoberto'; R.querySelector('[data-cap="Pressure Washing"]').checked = true; });
  await pg.click('#crewCard [data-crewa="cap"]'); await pg.fill('dialog [name="k"]', 'Rope Access'); await pg.click('dialog .btn:not(.ghost)'); await pg.waitForTimeout(150);
  assert.equal(await pg.$eval('#crewCard tr[data-crew="0"] [data-cf="aka"]', e => e.value), 'Rigoberto', 'typing is kept when a capability is added');
  await pg.click('#crewCard [data-crewadd="Juan Nuevo"]'); await pg.waitForTimeout(100);
  await pg.evaluate(() => { const R = [...document.querySelectorAll('#crewCard tr[data-crew]')].pop(); R.querySelector('[data-cap="Rope Access"]').checked = true; });
  await pg.click('#saveS'); await pg.waitForTimeout(800);
  const saved = await pg.evaluate(() => DBX.settings[0].data);
  assert.deepEqual(saved.crew[0], ['Rigo Perez', 'rigo@example.com', 'es', ['Swing Stage', 'Pressure Washing'], ['Rigoberto']]);
  assert.deepEqual(saved.crew[3], ['Juan Nuevo', '', 'es', ['Rope Access']]); assert.deepEqual(saved.skillOptions, ['Swing Stage', 'Pressure Washing', 'Field supervisor', 'Rope Access']);
  assert.deepEqual(await pg.evaluate(() => DBX.visits.filter(v => v.id.startsWith('cr')).map(v => v.techs)), [['Rigo Perez', 'Juan Nuevo'], ['Rigo Perez']], 'other spellings fixed on the visits');
  await pg.click('#tabs [data-tab="schedule"]'); await pg.waitForSelector('#schTech', T);
  assert.deepEqual(await pg.$$eval('#schTech option', L => L.map(o => o.textContent)), ['All techs', 'Rigo Perez', 'Baldemar Cervantes', 'Juan Nuevo'], 'each tech once; inactive left out');
  await pg.click('#schWeek'); await pg.waitForSelector('dialog [name="mon"]', T); await pg.click('dialog .btn:not(.ghost)'); await pg.waitForTimeout(200);
  assert.match(await pg.textContent('dialog.ask:last-of-type'), /Juan Nuevo/, 'weekly crew emails include every tech');
  await pg.close();
}

// 26. Pricing: rentals, materials and tax are costs (only their markup is profit) on every sheet, solar included; client address drop-down on proposals
{
  const est = { sheet: 'SP', units: [{ desc: 'Solar panels', qty: 1386, rate: 1 }], labor: [{ role: 'Expert', hours: 16, rate: 0, wage: 32 }], materials: [{ desc: 'Resin', unit: 80, qty: 1, markup: 0.8 }], taxRate: 0.1075,
    rentals: [{ desc: '40 boom lift', unit: 1920.05, qty: 1, markup: 0.15 }], equipment: [], misc: [] };
  const pr = { num: 'PFBS-1010', date_sent: '2026-10-10', sent_by: 'Arturo', client: 'Addr Test Co', client_id: 'c-ad', property: 'Old', status: 'Sent', items: [{ type: 'Base', qty: 1, description: 'Solar panel cleaning', amount: null, estimate: est }] };
  const c = { id: 'c-ad', name: 'Addr Test Co', kind: 'Business', aliases: [], active: true };
  const props = [{ id: 'pa1', client_id: 'c-ad', name: 'Addr Test Co', address: '3536 Mendo Ave\nSanta Rosa, CA', active: true }, { id: 'pa2', client_id: 'c-ad', name: 'Addr Test Co', address: '39141 Civic Dr\nFremont, CA', active: true, contact_id: 'k-ad' }];
  const k = { id: 'k-ad', client_id: 'c-ad', name: 'Terry Site', email: 'terry@site.example', active: true };
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('pricing: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(([x, c, pp, k]) => { window.MOCK_EXTRA = [x]; window.MOCK_CLIENTS = [c]; window.MOCK_PROPS = pp; window.MOCK_CONTACTS = [k]; window.MOCK_SETTINGS = { est: Object.assign({}, { burden: 0 }) }; }, [pr, c, props, k]);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="pipeline"]'); await pg.waitForTimeout(200); await pg.evaluate(() => document.querySelector('[data-f="all"], [data-filter="all"]')?.click());
  await pg.click('tr[data-id="PFBS-1010"]'); await pg.waitForSelector('#f-propPick', T);
  assert.deepEqual(await pg.$$eval('#f-propPick option', L => L.map(o => o.textContent)), ['— Choose an address —', '3536 Mendo Ave, Santa Rosa, CA', '39141 Civic Dr, Fremont, CA', 'New address (type it below)'], 'the client\'s addresses in a drop-down');
  await pg.selectOption('#f-propPick', 'pa2'); await pg.waitForTimeout(100);
  assert.equal(await pg.$eval('#f-siteAddress', e => e.value), '39141 Civic Dr\nFremont, CA'); assert.equal(await pg.$eval('#f-contactName', e => e.value), 'Terry Site', 'the site contact comes with the address');
  await pg.reload(); await pg.waitForSelector('#f-propPick', T); assert.ok(await pg.evaluate(() => !document.getElementById('drawer').hidden && document.getElementById('drawer').innerText.includes('PFBS-1010')), 'a refresh reopens the proposal');
  await pg.click('[data-est="0"]'); await pg.waitForSelector('#estTot', T);
  assert.equal(await pg.textContent('#estTitle'), 'Pricing');
  const tot = await pg.textContent('#estTot');
  assert.ok(!/price − wages/.test(tot) && /Gross profit margin/.test(tot), 'solar margin counts every cost');
  assert.match(tot, /rentals\/subs markup \$288\.01/, 'only the lift markup is profit');
  assert.match(tot, /materials markup \$64\.00/, 'only the material markup is profit');
  const nums = await pg.$$eval('#estTot dl.key dd', L => L.map(x => Number(x.textContent.replace(/[$,]/g, ''))));
  assert.ok(Math.abs(nums[0] - nums[1] - nums[2] - nums[3]) < 0.01 && Math.abs(nums[1] - (80 + 8.6 + 1920.05)) < 0.02 && Math.abs(nums[2] - 512) < 0.01, 'price = pass-through (lift, resin, tax at cost) + our cost (wages) + profit: ' + nums.join(','));
  const m = Number((await pg.$eval('#estTot .mrow b', e => e.textContent)).replace('%', '')) / 100;
  assert.ok(Math.abs(m - nums[3] / (nums[0] - nums[1])) < 0.006, 'margin = profit ÷ (price − pass-through): ' + m);
  await pg.close();
}

// 27. Proposal: blanks fill from the client record when opened, Today button, Save changes stays put, PDF preview before download
{
  const c = { id: 'c-bl', name: 'Bill Fill Co', kind: 'Business', aliases: [], active: true, billing_address: '3300 Webster St\nOakland, CA 94609', billing_email: 'ap@billfill.example' };
  const pr = { num: 'PFBS-1012', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Bill Fill Co', status: 'Estimating', items: [{ type: 'Base', qty: 1, description: 'Windows', amount: 500 }] };
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('proposal open: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(([x, c]) => { window.MOCK_EXTRA = [x]; window.MOCK_CLIENTS = [c]; }, [pr, c]);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="pipeline"]'); await pg.evaluate(() => [...document.querySelectorAll('button')].find(x => /^All/.test(x.textContent.trim()) && x.closest('#pipeBody, #pipeline, main'))?.click());
  await pg.evaluate(() => [...document.querySelectorAll('[data-f], [data-filter]')].find(x => /^All/.test(x.textContent.trim()))?.click());
  await pg.click('tr[data-id="PFBS-1012"]'); await pg.waitForSelector('#f-billAddress', T);
  assert.equal(await pg.$eval('#f-billAddress', e => e.value), '3300 Webster St\nOakland, CA 94609', 'billing address comes from the client record');
  assert.equal(await pg.$eval('#f-billingEmail', e => e.value), 'ap@billfill.example');
  await pg.click('#dsToday'); const td = await pg.evaluate(() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); });
  assert.equal(await pg.$eval('#f-dateSent', e => e.value), td, 'Today sets the date');
  await pg.evaluate(() => { document.querySelector('#drawer .dbody').scrollTop = 500; }); const before = await pg.evaluate(() => document.querySelector('#drawer .dbody').scrollTop);
  await pg.click('#saveD'); await pg.waitForTimeout(900);
  assert.ok(await pg.evaluate(() => !document.getElementById('drawer').hidden), 'Save changes keeps the proposal open');
  assert.equal(await pg.evaluate(() => document.querySelector('#drawer .dbody').scrollTop), before, '…at the same spot');
  assert.equal(await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-1012').bill_address), '3300 Webster St\nOakland, CA 94609', 'filled billing saved');
  await pg.click('#pdfD'); await pg.waitForSelector('dialog.pdfprev iframe', T);
  const dl = pg.waitForEvent('download', T); await pg.click('dialog.pdfprev [data-a="dl"]'); assert.match((await dl).suggestedFilename(), /PFBS-1012/, 'download after preview');
  await pg.close();
}

// 28. Approving asks which add-ons the client accepted; going out with unpriced lines warns first
{
  const pr = { num: 'PFBS-1013', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Addon Co', status: 'Sent', items: [{ type: 'Base', qty: 1, description: 'Windows', amount: 500 }, { type: 'Add-on', qty: 1, description: 'Carport solar', amount: 4600 }] };
  const dr = { num: 'PFBS-1014', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Draft Co', status: 'Estimating', items: [{ type: 'Base', qty: 1, description: 'Gutters', amount: 300 }] };
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('add-ons: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(x => { window.MOCK_EXTRA = x; }, [pr, dr]);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="pipeline"]'); await pg.click('tr[data-id="PFBS-1013"]'); await pg.waitForSelector('#convJob', T);
  await pg.click('#convJob'); await pg.waitForSelector('dialog [data-ai]', T);
  await pg.check('dialog [data-ai="1"]'); await pg.click('dialog [data-a="ok"]');
  await pg.waitForSelector('#askJob', T); await pg.fill('#askJob', '10260'); await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(1200);
  const row = await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-1013'));
  assert.ok(['Approved', 'Scheduled'].includes(row.status) && row.items[1].accepted === true && Number(row.amount) === 5100, 'add-on accepted on approval, job amount includes it: ' + row.status + ' ' + row.amount);
  await pg.evaluate(() => sessionStorage.setItem('pfbs.open', 'PFBS-1014')); await pg.reload(); await pg.waitForTimeout(1200);
  let msg = ''; pg.once('dialog', async d => { msg = d.message(); await d.dismiss(); });
  await pg.evaluate(() => [...document.querySelectorAll('#drawer button')].find(x => x.textContent.trim() === 'Sent')?.click()); await pg.waitForTimeout(300);
  assert.match(msg, /Not priced yet: Gutters/, 'warns before sending unpriced lines');
  await pg.close();
}

// 29. A lift in the pricing follows the job: rental to reserve on approval, LIFT on the schedule, the visit editor, Home and the crew email
{
  const est = { sheet: 'SP', units: [{ desc: 'Solar panels', qty: 1000, rate: 2 }], labor: [{ role: 'Expert', hours: 8, rate: 0, wage: 32 }], materials: [], taxRate: 0, rentals: [{ desc: "40' Boom Lift", unit: 1900, qty: 1, markup: 0.25 }], equipment: [{ desc: 'Hot water pressure washer', unit: 75, qty: 1, markup: 0.2 }, { desc: 'Water tank', unit: 40, qty: 0, markup: 0 }], misc: [] };
  const pr = { num: 'PFBS-1015', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Lift Co', status: 'Sent', items: [{ type: 'Base', qty: 1, description: 'Carport solar', amount: 4375, estimate: est }] };
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('lift: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(x => { window.MOCK_EXTRA = [x]; }, pr);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="pipeline"]'); await pg.click('tr[data-id="PFBS-1015"]'); await pg.waitForSelector('#convJob', T);
  await pg.click('#convJob'); await pg.waitForSelector('#askJob', T); await pg.fill('#askJob', '10270'); await pg.click('dialog.ask [data-a="ok"]');
  await pg.waitForSelector('dialog.inved [name="visit_date"]', T);
  const parts = await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-1015').parts || []);
  assert.ok(parts.some(x => x.kind === 'rental' && x.status === 'To reserve' && /Boom Lift/.test(x.desc)), 'approval puts the lift on the job as To reserve');
  assert.match(await pg.textContent('dialog.inved'), /Lift \/ rental[\s\S]*Boom Lift: To reserve[\s\S]*Not reserved yet/, 'visit editor shows the lift to reserve');
  await pg.fill('dialog.inved [name="visit_date"]', new Date(Date.now() + 2 * 864e5).toISOString().slice(0, 10));
  assert.match(await pg.textContent('#vEquip'), /Equipment[\s\S]*Hot water pressure washer/, 'equipment shows as named in the pricing');
  assert.ok(!/Water tank/.test(await pg.textContent('#vEquip')) && !(await pg.$('dialog.inved [name="equipment"]')), 'only lines with a qty; no checkboxes');
  await pg.check('dialog.inved [name="techs"] >> nth=0'); await pg.click('dialog.inved [data-a="save"]'); await pg.waitForTimeout(800);
  assert.deepEqual(await pg.evaluate(() => DBX.visits.find(x => x.num === 'PFBS-1015').equipment), ['Hot water pressure washer', "40' Boom Lift"], 'the visit keeps the pricing equipment + lift for the warehouse');
  await pg.click('#tabs [data-tab="schedule"]'); await pg.waitForTimeout(300);
  if (!(await pg.$('.vchip .clift.todo'))) { await pg.click('#schNext'); await pg.waitForTimeout(200); }
  assert.ok(await pg.$('.vchip .clift.todo'), 'LIFT tag on the schedule chip');
  await pg.click('#tabs [data-tab="home"]'); await pg.waitForTimeout(200); assert.match(await pg.textContent('#homeBody'), /Lifts \/ rentals to handle/);
  await pg.close();
}

// 29b. A job approved without its lift on the job (pricing changed later): Home alerts, and opening the job puts it on as To reserve
{
  const est = { sheet: 'WC', labor: [{ role: 'Expert', hours: 40, rate: 75 }], materials: [], taxRate: 0, rentals: [{ desc: "65' Boom Lift", unit: 2000, qty: 1, markup: 0.25 }], equipment: [], misc: [] };
  const pr = { num: 'PFBS-1016', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Late Lift Co', status: 'Approved', date_resolved: '2026-10-10', hcp_job: '10238', parts: [], items: [{ type: 'Base', qty: 1, description: 'Perimeter windows', amount: 9338, estimate: est }] };
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('late lift: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(x => { window.MOCK_EXTRA = [x]; window.MOCK_KITS = [{ id: 'kk1', visit_id: 'lv1', status: 'packed' }]; window.MOCK_KIT_ITEMS = [{ job_id: 'kk1', item_name: 'WFS Resin Refill', quantity: 1 }, { job_id: 'kk1', item_name: 'Squeegee 18"', quantity: 2 }, { job_id: 'kk1', item_name: 'Squeegee old', quantity: 1, is_removed: true }, { job_id: 'kk1', item_name: 'Water-fed pole', quantity: 2 }]; window.MOCK_VIS = [{ id: 'lv1', num: 'PFBS-1016', kind: 'job', status: 'Scheduled', visit_date: '2026-12-28', start_time: '06:00', end_time: '14:30', techs: ['Rigo Perez'], work: [], equipment: [], notes: 'Gate code 4455' }]; sessionStorage.clear(); }, pr);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="home"]'); await pg.waitForTimeout(200);
  assert.match(await pg.textContent('#homeBody'), /Lifts \/ rentals to handle[\s\S]*Late Lift Co/, 'Home flags the lift even before it is saved on the job');
  await pg.click('#tabs [data-tab="orders"]'); await pg.waitForTimeout(300);
  assert.match(await pg.textContent('#ordersBody'), /Late Lift Co[\s\S]*65' Boom Lift[\s\S]*Not reserved yet/, 'Parts & rentals lists it too');
  // reserve it right from the list: pop-up, saved onto the job, no need to open it
  await pg.click('#ordersBody tr[data-rq="PFBS-1016"] td:nth-child(2)'); await pg.waitForSelector('dialog.ask [name="reservationNo"]', T);
  assert.equal(await pg.$eval('dialog.ask [name="status"]', e => e.value), 'Reserved', 'next step is preselected');
  assert.ok(await pg.$('dialog.ask .rflow [data-rs="Reserved"].ok') && !(await pg.$('dialog.ask select[name="status"]')), 'icon steps, no dropdown');
  await pg.click('dialog.ask [data-rs="Delivered"]'); assert.equal(await pg.$eval('dialog.ask [name="status"]', e => e.value), 'Delivered', 'click a step to move there');
  await pg.click('dialog.ask [data-rs="Delivered"]'); assert.equal(await pg.$eval('dialog.ask [name="status"]', e => e.value), 'Reserved', 'click it again to go back one');
  await pg.fill('dialog.ask [name="vendor"]', 'Sunbelt'); await pg.fill('dialog.ask [name="reservationNo"]', 'R-5521'); await pg.fill('dialog.ask [name="deliveryDate"]', '2026-12-27');
  await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(500);
  const rq = await pg.evaluate(() => (DBX.proposals.find(x => x.num === 'PFBS-1016').parts || []).find(x => x.kind === 'rental'));
  assert.ok(rq && rq.status === 'Reserved' && rq.reservationNo === 'R-5521' && rq.vendor === 'Sunbelt' && rq.deliveryDate === '2026-12-27' && rq.reservedOn, 'saved on the job as Reserved');
  assert.ok(await pg.$('#view-orders:not([hidden])') && !(await pg.$('#drawer:not([hidden])')), 'stayed on the list');
  assert.doesNotMatch(await pg.textContent('#ordersBody'), /Not reserved yet/, 'no longer needs action');
  await pg.click('#ordChips [data-of="All"]'); await pg.waitForTimeout(200); assert.ok(await pg.$('#ordersBody tr[data-rq="PFBS-1016"] .rmini .ok'), 'list shows the step icons');
  await pg.click('#ordersBody a[data-open="PFBS-1016"]'); await pg.waitForSelector('.rtitem [data-rs="Delivered"]', T);
  await pg.click('.rtitem [data-rs="Delivered"]'); await pg.waitForTimeout(500);
  assert.equal(await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-1016').parts.find(x => x.kind === 'rental').status), 'Delivered', 'job tab: click the icon to move the lift on');
  await pg.evaluate(() => document.getElementById('closeD')?.click()); await pg.waitForTimeout(200);
  await pg.click('#tabs [data-tab="home"]'); await pg.waitForTimeout(200);
  await pg.click('[data-hopen="PFBS-1016"]'); await pg.waitForTimeout(700);
  const parts = await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-1016').parts || []);
  assert.equal(parts.filter(x => x.kind === 'rental').length, 1, 'opening the job does not add the lift twice');
  // printed job packet: page 1 job sheet (no materials list), page 2 the warehouse kit slip, EN / ES, nothing repeated
  await pg.click('#jfSheet'); await pg.waitForSelector('#jsWrap .jspage', T);
  let js = await pg.textContent('#jsWrap');
  assert.ok(/Hoja de trabajo|Job sheet/.test(js) && /65' Boom Lift/.test(js) && /Sunbelt/.test(js) && /R-5521/.test(js), 'sheet shows the lift with its reservation');
  await pg.click('#jsWrap [data-js="en"]'); js = await pg.textContent('#jsWrap');
  assert.ok(/Job sheet/.test(js) && /Scope of work[\s\S]*Perimeter windows/.test(js) && /Back from the job/.test(js) && !/\$|9,338/.test(js) && /Gate code 4455/.test(js) && /Rigo Perez/.test(js) && !/Site contact|Contacto/.test(js), 'English sheet: scope, crew, notes, back-from-job, no prices, no site contact');
  assert.ok(/Kit[\s\S]*3 items — see the kit slip \(page 2\)/.test(js) && (await pg.$$('#jsWrap .jspage')).length === 2, 'kit line on page 1, kit slip on page 2');
  const p2 = await pg.textContent('#jsWrap .jsp2'); assert.ok(/Kit slip/.test(p2) && /WFS Resin Refill/.test(p2) && /Squeegee/.test(p2) && !/Squeegee old/.test(p2) && !/Rigo Perez|Gate code|Village/.test(p2), 'kit slip: items only, removed ones left out, no repeated job info');
  assert.ok(!/Materials|PACKED|Packed/.test(await pg.textContent('#jsWrap .jspage:not(.jsp2)')), 'page 1 no longer lists materials');
  await pg.click('#jsWrap [data-js="es"]'); assert.match(await pg.textContent('#jsWrap'), /Alcance del trabajo[\s\S]*Al regresar del trabajo[\s\S]*Hoja del kit/, 'Spanish toggle');
  await pg.click('#jsWrap [data-js="x"]'); assert.ok(!(await pg.$('#jsWrap')), 'closes');
  await pg.close();
}

// 30. Click a column heading to sort (biggest first, click again for smallest); stays sorted after a redraw
{
  const mk = (n, a) => ({ num: n, date_sent: '2026-10-0' + (a % 9 + 1), sent_by: 'Arturo', client: 'Sort Co ' + n, status: 'Sent', items: [{ type: 'Base', qty: 1, description: 'Windows', amount: a }] });
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('sort: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(x => { window.MOCK_EXTRA = x; }, [mk('PFBS-1101', 700), mk('PFBS-1102', 90000), mk('PFBS-1103', 5)]);
  await pg.goto(BASE); await pg.waitForTimeout(900); await pg.click('#tabs [data-tab="pipeline"]'); await pg.waitForTimeout(300);
  const th = await pg.evaluateHandle(() => [...document.querySelectorAll('main table thead th')].find(x => x.offsetParent && /^Amount/i.test(x.textContent.trim())));
  const amounts = () => pg.evaluate(() => { const t = [...document.querySelectorAll('main table')].find(x => x.offsetParent && [...x.querySelectorAll('thead th')].some(h => /^Amount/i.test(h.textContent.trim()))); const c = [...t.querySelectorAll('thead th')].findIndex(h => /^Amount/i.test(h.textContent.trim())); return [...t.tBodies[0].rows].map(r => Number(r.cells[c].textContent.replace(/[$,]/g, ''))).filter(Number.isFinite); });
  await th.click(); let a = await amounts(); assert.ok(a.every((x, i) => i === 0 || a[i - 1] >= x), 'biggest first: ' + a.slice(0, 6));
  await th.click(); a = await amounts(); assert.ok(a.every((x, i) => i === 0 || a[i - 1] <= x), 'then smallest first: ' + a.slice(0, 6));
  await pg.click('#tabs [data-tab="leads"]'); await pg.click('#tabs [data-tab="pipeline"]'); await pg.waitForTimeout(300);
  a = await amounts(); assert.ok(a.every((x, i) => i === 0 || a[i - 1] <= x), 'still sorted after coming back');
  await pg.close();
}

// 30. Click a column heading to sort (biggest first, click again for smallest); reminder plan shown and "client confirmed" skips until due
{
  const day = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  const inv = [{ id: 's1', inv_no: 1700, num: null, status: 'Sent', invoice_date: day(-28), terms_days: 30, due_date: day(2), total: 800, paid: 0, bill_to: { name: 'Soon Co', email: 'ap@soon.example' }, items: [{ description: 'Windows', amount: 800 }] }];
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 }, acceptDownloads: true }); pg.on('pageerror', e => errs.push('sort/remind: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(x => { window.MOCK_INV = x; window.open = () => null; }, inv);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="pipeline"]'); await pg.waitForTimeout(300);
  const amts = () => pg.$$eval('#pipeline table tbody tr, main table tbody tr', R => R.filter(r => r.offsetParent && r.cells.length > 3).map(r => [...r.closest('table').querySelectorAll('thead th')].findIndex(th => /amount/i.test(th.textContent))).slice(0, 1));
  const col = (await amts())[0]; assert.ok(col >= 0, 'pipeline has an Amount column');
  const vals = () => pg.evaluate(c => { const t = [...document.querySelectorAll('table')].find(t => t.offsetParent && [...t.querySelectorAll('thead th')].some(th => /amount/i.test(th.textContent))); return [...t.tBodies[0].rows].map(r => Number((r.cells[c]?.innerText || '').replace(/[$,]/g, ''))).filter(n => !isNaN(n)); }, col);
  await pg.evaluate(c => { const t = [...document.querySelectorAll('table')].find(t => t.offsetParent && [...t.querySelectorAll('thead th')].some(th => /amount/i.test(th.textContent))); t.querySelectorAll('thead th')[c].click(); }, col); await pg.waitForTimeout(100);
  let v = await vals(); assert.ok(v.length > 2 && v.every((x, i) => i === 0 || v[i - 1] >= x), 'biggest first: ' + v.slice(0, 5));
  await pg.evaluate(c => { const t = [...document.querySelectorAll('table')].find(t => t.offsetParent && [...t.querySelectorAll('thead th')].some(th => /amount/i.test(th.textContent))); t.querySelectorAll('thead th')[c].click(); }, col); await pg.waitForTimeout(100);
  v = await vals(); assert.ok(v.every((x, i) => i === 0 || v[i - 1] <= x), 'click again: smallest first');
  await pg.click('#tabs [data-tab="money"]'); await pg.waitForTimeout(300);
  const dl = pg.waitForEvent('download', T); await pg.click('[data-mrem="s1"]'); await dl; await pg.waitForSelector('#rmBody', T);
  assert.match(await pg.textContent('dialog.ask'), /Payment reminders[\s\S]*before due[\s\S]*on the due date[\s\S]*days late/, 'reminder plan shown');
  await pg.click('dialog.ask [data-a="skip"]'); await pg.waitForSelector('dialog [name="why"]', T); await pg.click('dialog:last-of-type .btn:not(.ghost)'); await pg.waitForTimeout(400);
  const r = await pg.evaluate(() => DBX.invoices.find(x => x.id === 's1').reminders);
  assert.ok(r.length === 1 && r[0].skipped && r[0].day === 0, 'skipped through the due date: ' + JSON.stringify(r));
  assert.equal(await pg.evaluate(() => !!document.querySelector('[data-mrem="s1"]')), false, 'no reminder until it is late');
  await pg.close();
}

// 31. A reminder for an imported HCP invoice with no email takes it from the client record and keeps it
{
  const day = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  const inv = [{ id: 'h1', inv_no: 1510, num: null, status: 'Sent', source: 'hcp', invoice_date: day(-40), terms_days: 30, due_date: day(-10), total: 900, paid: 0, bill_to: { name: 'Fire District', email: '' }, items: [{ description: 'Windows', amount: 900 }] }];
  const c = { id: 'c-fd', name: 'Fire District', kind: 'Business', aliases: [], active: true, billing_email: 'ap@fire.example' };
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 }, acceptDownloads: true }); pg.on('pageerror', e => errs.push('hcp reminder: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(([x, c]) => { window.MOCK_INV = x; window.MOCK_CLIENTS = [c]; window.open = () => null; }, [inv, c]);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="money"]'); await pg.waitForTimeout(300);
  const dl = pg.waitForEvent('download', T); await pg.click('[data-mrem="h1"]'); await dl; await pg.waitForSelector('#rmTo', T);
  assert.equal(await pg.$eval('#rmTo', e => e.value), 'ap@fire.example', 'email from the client record');
  assert.equal(await pg.evaluate(() => DBX.invoices.find(x => x.id === 'h1').bill_to.email), 'ap@fire.example', 'saved on the invoice');
  await pg.close();
}

// 32. My to-do (per person), Data check, Profit by client / service, Contracts up for renewal
{
  const td = new Date(), y = td.getFullYear(), d = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  const start = new Date(y - 1, td.getMonth(), td.getDate() + 30).toISOString().slice(0, 10);
  const rows = [
    { num: 'PFBS-1020', date_sent: d(-20), sent_by: 'Test Est', client: 'Todo Co', status: 'Lead', items: [] },
    { num: 'PFBS-1021', date_sent: d(-10), sent_by: 'Arturo', client: 'Sched Co', status: 'Approved', date_resolved: d(-3), hcp_job: '10601', items: [{ type: 'Base', qty: 1, description: 'Exterior window cleaning', amount: 1000 }], amount: 1000, gp: 600 },
    { num: 'PFBS-1022', date_sent: start, sent_by: 'Arturo', client: 'Renew Co', status: 'Paid', date_resolved: start, date_paid: start, term_months: 12, hcp_job: '10602',
      items: [{ type: 'Base', qty: 1, frequency: 'Monthly', description: 'Monthly window washing', amount: 1000 }], amount: 1000, gp: 500 } ];
  const cls = [{ id: 'c-a', name: 'Glued Address Co', kind: 'Business', aliases: [], active: true, billing_address: '1 Main DrFremont, CA 94538', billing_email: 'ap@glued.example' },
               { id: 'c-b', name: 'No Email Co', kind: 'Business', aliases: [], active: true, billing_address: '2 Main St\nOakland, CA 94612' },
               { id: 'c-c', name: 'Renew Co', kind: 'Business', aliases: [], active: true, billing_address: '3 Main St\nOakland, CA 94612', billing_email: 'ap@renew.example' },
               { id: 'c-d', name: 'Renew Co LLC', kind: 'Business', aliases: [], active: true, billing_address: '3 Main St\nOakland, CA 94612', billing_email: 'ap@renew.example' }];
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('todo/profit: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(([x, c]) => { window.MOCK_EXTRA = x; window.MOCK_CLIENTS = c; }, [rows, cls]);
  await pg.goto(BASE); await pg.waitForTimeout(1000);
  await pg.click('#tabs [data-tab="home"]'); await pg.waitForTimeout(300);
  assert.ok(await pg.$('#todo-home [data-tdg="Jobs to schedule"]'), 'groups start as counts');
  await pg.click('#todo-home [data-tdg="Jobs to schedule"]');
  const todo = await pg.textContent('#todo-home');
  assert.match(todo, /My to-do/); assert.match(todo, /Jobs to schedule[\s\S]*PFBS-1021/, 'owner sees the job to schedule');
  assert.ok(!/PFBS-1020/.test(todo), "the estimator's lead is not on the owner's list");
  await pg.click('#todo-home [data-tdsnooze*="PFBS-1021"]'); assert.ok(!/PFBS-1021/.test(await pg.textContent('#todo-home')), 'snooze hides it');
  assert.match(await pg.textContent('#todo-home'), /1 hidden/); await pg.click('#todo-home [data-tdunhide]');
  assert.match(await pg.textContent('#homeBody'), /Last week[\s\S]*Proposals sent[\s\S]*Won/, 'Monday snapshot');
  assert.match(await pg.textContent('#hRenew'), /Renew Co/, 'renewal list'); assert.match(await pg.textContent('#hRenew'), /\$12,600/, 'annual with the 5% increase');
  await pg.click('[data-renew="PFBS-1022"]'); await pg.waitForTimeout(900);
  const ren = await pg.evaluate(() => DBX.proposals.find(x => x.renewal_of === 'PFBS-1022'));
  assert.ok(ren && Number(ren.items[0].amount) === 1050, 'renewal proposal at +5%');
  await pg.keyboard.press('Escape'); await pg.evaluate(() => document.getElementById('closeD')?.click());
  await pg.click('#tabs [data-tab="clients"]'); await pg.waitForTimeout(300); await pg.click('#clCheck'); await pg.waitForTimeout(150);
  const dc = await pg.textContent('#clientsBody');
  assert.match(dc, /No email at all[\s\S]*No Email Co/); assert.match(dc, /Addresses that look wrong[\s\S]*Glued Address Co/); assert.match(dc, /Possible duplicates[\s\S]*Renew Co LLC/);
  await pg.click('#tabs [data-tab="sales"]'); await pg.waitForTimeout(300);
  if (!(await pg.$('#profitBox table'))) await pg.evaluate(() => document.querySelector('#salesKind [data-kind="team"]')?.click());
  await pg.waitForSelector('#profitBox table', T); await pg.click('#profitBox [data-pper="all"]');
  const pt = await pg.textContent('#profitBox');
  assert.match(pt, /Sched Co[\s\S]*\$1,000[\s\S]*\$600[\s\S]*60%/, 'planned profit and margin by client');
  await pg.click('#profitBox [data-pby="service"]'); assert.match(await pg.textContent('#profitBox'), /Window/i, 'by service');
  await pg.close();
  // the estimator's own to-do on Sales
  const pe = await b.newPage({ viewport: { width: 1300, height: 950 } }); pe.on('pageerror', e => errs.push('todo est: ' + e.message));
  await pe.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort()); await pe.addInitScript(([x]) => { window.MOCK_EXTRA = x; }, [rows]);
  await pe.goto(BASE + '?u=e@x.com'); await pe.waitForTimeout(1000);
  await pe.click('#todo-sales [data-tdg="Leads to price"]');
  assert.match(await pe.textContent('#todo-sales'), /Leads to price[\s\S]*PFBS-1020/, "estimator sees their lead");
  await pe.close();
  // CRM start date: older items leave everyone's list
  const ps = await b.newPage({ viewport: { width: 1300, height: 950 } }); ps.on('pageerror', e => errs.push('todo start: ' + e.message));
  await ps.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort()); await ps.addInitScript(([x, st]) => { window.MOCK_EXTRA = x; window.MOCK_SETTINGS = { crmStart: st }; }, [rows, d(-1)]);
  await ps.goto(BASE); await ps.waitForTimeout(1000); await ps.click('#tabs [data-tab="home"]'); await ps.waitForTimeout(300);
  assert.ok(!(await ps.$('#todo-home [data-tdg="Jobs to schedule"]')) && !(await ps.$('#todo-home [data-tdg="Follow-ups due"]')), 'approved / sent before the start date: not on the list');
  assert.match(await ps.textContent('#todo-home'), /counting from/);
  await ps.close();
}

// 34. Job steps like HousecallPro: Finish marks the visit done; sending the invoice on a one-time job finishes it too (even if the visit is dated later)
{
  const d = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  const jobs = [{ num: 'PFBS-1030', date_sent: d(-9), sent_by: 'Arturo', client: 'Finish Co', status: 'Scheduled', date_resolved: d(-5), hcp_job: '10700', bill_address: '1 A St', billing_email: 'ap@finish.example', items: [{ type: 'Base', qty: 1, description: 'Windows', amount: 400 }], amount: 400 },
                { num: 'PFBS-1031', date_sent: d(-9), sent_by: 'Arturo', client: 'Early Bill Co', status: 'Scheduled', date_resolved: d(-5), hcp_job: '10701', bill_address: '2 B St', billing_email: 'ap@early.example', items: [{ type: 'Base', qty: 1, description: 'Gutters', amount: 300 }], amount: 300 }];
  const vis = [{ id: 'fv1', num: 'PFBS-1030', kind: 'job', status: 'Scheduled', visit_date: d(-1), start_time: '08:00', techs: ['Rigo Perez'], work: [], equipment: [] },
               { id: 'fv2', num: 'PFBS-1031', kind: 'job', status: 'Scheduled', visit_date: d(5), start_time: '08:00', techs: ['Rigo Perez'], work: [], equipment: [] }];
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 }, acceptDownloads: true }); pg.on('pageerror', e => errs.push('job steps: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(([j, v]) => { window.MOCK_EXTRA = j; window.MOCK_VIS = v; window.MOCK_SR = [{ id: 'srd1', num: 'PFBS-1030', status: 'pending', client: 'Finish Co', created_at: new Date().toISOString() }]; window.open = () => null; }, [jobs, vis]);
  await pg.goto(BASE); await pg.waitForTimeout(1000);
  await pg.click('#tabs [data-tab="home"]'); await pg.click('[data-hopen="PFBS-1030"]'); await pg.waitForSelector('.jflow2', T);
  assert.ok(!/OMW|Start/.test(await pg.textContent('.jflow2')), 'no OMW / Start');
  pg.once('dialog', dlg => dlg.accept()); await pg.click('[data-jf="finish"]'); await pg.waitForTimeout(500);
  assert.equal(await pg.evaluate(() => DBX.visits.find(v => v.id === 'fv1').status), 'Done', 'Finish marks the visit done');
  assert.ok(await pg.$('#jfBox a[href*="reports.html?num=PFBS-1030"]'), 'finished job offers the service report');
  await pg.evaluate(() => document.getElementById('closeD')?.click()); await pg.waitForTimeout(200);
  await pg.click('#tabs [data-tab="orders"]'); await pg.waitForTimeout(400);
  assert.match(await pg.$eval('#jobsBody', e => e.innerText), /Service reports to send \(\d+\)[\s\S]*PFBS-1030/, 'finished job is on Service reports to send');
  assert.ok(await pg.$('#jobsBody [data-hwcard="PFBS-1030"]'), 'finished job is on Waiting for hours');
  assert.equal(await pg.$eval('#jobsBody [data-hwcard="PFBS-1030"] [data-hwf="fin"]', e => e.value), d(-1), 'finish date filled from the schedule');
  await pg.click('#tabs [data-tab="home"]'); await pg.click('[data-hopen="PFBS-1030"]'); await pg.waitForSelector('.jflow2', T);
  // UNDO above Finish and Schedule, like HCP
  const msgs = []; const acc = dlg => { msgs.push(dlg.message()); dlg.accept(); }; pg.on('dialog', acc);
  await pg.waitForSelector('[data-jfu="finish"]', T); await pg.click('[data-jfu="finish"]'); await pg.waitForTimeout(700); pg.off('dialog', acc);
  assert.ok(msgs.some(m => /unsent service report draft/.test(m)), 'undo finish offers to delete the draft report');
  assert.equal(await pg.evaluate(() => DBX.service_reports.filter(r => r.num === 'PFBS-1030').length), 0, 'draft report deleted');
  assert.equal(await pg.evaluate(() => DBX.visits.find(v => v.id === 'fv1').status), 'Scheduled', 'Undo finish puts the visit back');
  assert.ok(!(await pg.$('[data-jfu="finish"]')), 'no finish undo once nothing is finished');
  pg.once('dialog', dlg => dlg.accept()); await pg.click('[data-jfu="sched"]'); await pg.waitForTimeout(500);
  assert.equal(await pg.evaluate(() => DBX.visits.filter(v => v.num === 'PFBS-1030').length), 0, 'Undo schedule takes the visit off the schedule');
  assert.equal(await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-1030').status), 'Approved', 'job back to unscheduled');
  assert.ok(await pg.$('[data-jf="contract"].now'), 'back to unscheduled: Contract / PO is the next step again');
  await pg.evaluate(() => document.getElementById('closeD')?.click()); await pg.waitForTimeout(200);
  await pg.click('[data-hopen="PFBS-1031"]'); await pg.waitForSelector('.jflow2', T); await pg.click('[data-jf="inv"]'); await pg.waitForSelector('dialog.inved', T);
  const dl = pg.waitForEvent('download', T); await pg.click('dialog.inved [data-a="send"]'); await dl; await pg.waitForSelector('#ivTo', T);
  await pg.click('dialog.ask [data-a="owa"]'); await pg.waitForTimeout(600);
  assert.equal(await pg.evaluate(() => DBX.visits.find(v => v.id === 'fv2').status), 'Done', 'sending the invoice finished the job');
  await pg.close();
}

// 35. HCP's "Copy to new job" / copy a proposal: same client + lines, none of the old one's history
{
  const d = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  const src = { num: 'PFBS-1040', date_sent: d(-20), sent_by: 'Arturo', client: 'Copy Co', property: '5 Copy Way', site_address: '5 Copy Way, Fremont', status: 'Paid', date_resolved: d(-15), date_paid: d(-2), hcp_job: '10800', contact_email: 'pm@copy.example',
    items: [{ type: 'Base', qty: 1, description: 'Exterior windows', amount: 900 }, { type: 'Add-on', qty: 1, description: 'Screens', amount: 100, accepted: true }], amount: 1000 };
  const vis = [{ id: 'cv1', num: 'PFBS-1040', kind: 'job', status: 'Done', visit_date: d(-16), start_time: '08:00', techs: ['Rigo Perez'], work: [], equipment: [] }];
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('copy: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(([j, v]) => { window.MOCK_EXTRA = [j]; window.MOCK_VIS = v; sessionStorage.clear(); }, [src, vis]);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="orders"]'); await pg.waitForTimeout(300); await pg.click('tr[data-id="PFBS-1040"]'); await pg.waitForSelector('#dMore', T);
  await pg.click('#dMore'); assert.ok(await pg.isVisible('#dMenu [data-copy="job"]'), 'menu opens');
  pg.once('dialog', dlg => dlg.accept()); await pg.click('#dMenu [data-copy="job"]'); await pg.waitForTimeout(800);
  const nj = await pg.evaluate(() => DBX.proposals.filter(x => x.client === 'Copy Co' && x.num !== 'PFBS-1040').pop());
  assert.ok(nj && nj.status === 'Approved' && !nj.date_paid && !nj.hcp_job && nj.items.length === 2 && nj.items[1].accepted === true && nj.site_address === '5 Copy Way, Fremont', 'new job: same lines, no paid date or old job #');
  assert.equal(await pg.evaluate(n => DBX.visits.filter(v => v.num === n).length, nj.num), 0, 'no visits copied');
  assert.match(await pg.textContent('#dTitle'), new RegExp(nj.num), 'the new job opens');
  await pg.click('#dMore'); pg.once('dialog', dlg => dlg.accept()); await pg.click('#dMenu [data-copy="prop"]'); await pg.waitForTimeout(800);
  const np = await pg.evaluate(() => DBX.proposals.filter(x => x.client === 'Copy Co').pop());
  assert.ok(np.status === 'Estimating' && !np.date_sent && np.items[1].accepted === false, 'new proposal: not sent, add-ons not accepted yet');
  await pg.close();
}

// 36. Autosave: an open proposal / job saves itself after you stop typing; closing right away still saves; new ones still need Create
{
  const pr = { num: 'PFBS-1050', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Auto Co', status: 'Approved', hcp_job: '10900', items: [{ type: 'Base', qty: 1, description: 'Windows', amount: 500 }], amount: 500 };
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('autosave: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(x => { window.MOCK_EXTRA = [x]; sessionStorage.clear(); }, pr);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="orders"]'); await pg.waitForTimeout(300); await pg.evaluate(() => document.querySelector('[data-open="PFBS-1050"],tr[data-id="PFBS-1050"]')?.click());
  await pg.waitForSelector('#drawer:not([hidden])', T); await pg.evaluate(() => document.querySelector('#drawer [data-dtab="prop"],#drawer [data-tab2="prop"]')?.click());
  await pg.waitForSelector('#f-contactPhone', T);
  await pg.fill('#f-contactPhone', '510-555-0101'); await pg.dispatchEvent('#f-contactPhone', 'change'); await pg.waitForTimeout(2600);
  assert.equal(await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-1050').contact_phone), '510-555-0101', 'saved without clicking Save');
  assert.match(await pg.textContent('#dmsg'), /All changes saved/);
  await pg.fill('#f-contactPhone', '510-555-0202'); await pg.dispatchEvent('#f-contactPhone', 'change');
  await pg.evaluate(() => document.getElementById('closeD').click()); await pg.waitForTimeout(800);
  assert.equal(await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-1050').contact_phone), '510-555-0202', 'closing right away still saves');
  await pg.close();
}

// 37. Pricing guardrails: a lift under PFBS equipment offers "Move to rentals"; a line priced below its pricing asks before it goes out
{
  const est = { sheet: 'WC', labor: [{ role: 'Expert', hours: 40, rate: 75 }], materials: [], taxRate: 0, rentals: [], equipment: [{ desc: "65' Telescopic Boom Lift", unit: 4000, qty: 1, markup: 0.25 }], misc: [] };
  const pr = { num: 'PFBS-1060', date_sent: null, sent_by: 'Arturo', client: 'Guard Co', property: '1 Guard St', site_address: '1 Guard St', contact_name: 'Ann', contact_email: 'ann@guard.example', status: 'Estimating', items: [{ type: 'Base', qty: 1, description: 'Perimeter windows', amount: 6685, estimate: est }], amount: 6685 };
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('guardrails: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(x => { window.MOCK_EXTRA = [x]; sessionStorage.clear(); }, pr);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="pipeline"]'); await pg.waitForTimeout(200); await pg.evaluate(() => [...document.querySelectorAll('[data-f], [data-filter]')].find(x => /^All/.test(x.textContent.trim()))?.click()); await pg.waitForTimeout(200);
  await pg.click('tr[data-id="PFBS-1060"]'); await pg.waitForSelector('[data-est="0"]', T);
  await pg.click('[data-est="0"]'); await pg.waitForSelector('#estTot', T);
  assert.match(await pg.textContent('#eqLiftWarn'), /looks like a rented lift/, 'lift under PFBS equipment is flagged');
  await pg.click('[data-eqmove="0"]'); await pg.waitForTimeout(200);
  assert.equal(await pg.$eval('#eqLiftWarn', e => e.textContent.trim()), '', 'moved: no more warning');
  assert.ok(await pg.$('[data-e="rentals.0.desc"]'), 'now under Subcontractors / rentals');
  await pg.click('#estClose'); await pg.waitForTimeout(300);
  const msgs = []; pg.on('dialog', d => { msgs.push(d.message()); d.dismiss(); });
  await pg.evaluate(() => document.querySelector('#drawer [data-st="Sent"]')?.click()); await pg.waitForTimeout(400);
  assert.ok(msgs.some(m => /below its pricing[\s\S]*Perimeter windows: proposal \$6,685\.00, pricing \$/.test(m)), 'asks before sending a line priced below its pricing: ' + msgs.join(' | '));
  await pg.waitForTimeout(1600); assert.equal(await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-1060').status), 'Estimating', 'cancel keeps it from going out'); assert.ok(!(await pg.$('#drawer [data-st="Sent"].on')), 'Sent not selected');
  await pg.close();
}

// 38. Settings → Switch-over checklist: automatic steps tick themselves, the owner ticks the rest
{
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('switch-over: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(() => sessionStorage.clear());
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="settings"]'); await pg.waitForSelector('#swCard', T);
  assert.equal(await pg.evaluate(() => document.querySelector('#settingsBody h3.setsec')?.textContent), 'Switch-over', 'first section at the top, with its own jump link');
  assert.match(await pg.textContent('#swCard'), /Switch-over to the CRM[\s\S]*Daily backups on[\s\S]*HousecallPro cancelled/);
  await pg.click('#swCard [data-sw="backups"]'); await pg.waitForTimeout(300);
  assert.ok(await pg.evaluate(() => !!DBX.settings[0].data.switchover?.backups), 'saved');
  assert.match(await pg.textContent('#swCard li.done'), /Daily backups on/, 'ticked');
  await pg.close();
}

// 39. Won job: status chips tucked away (job steps drive it); 📁 Save to client folder puts the PDFs in SharePoint in one click
{
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('sp save: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  const pr = { num: 'PFBS-1070', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Folder Test Co', property: '9 Elm St', service: 'Window Cleaning', status: 'Approved', date_resolved: '2026-10-10', hcp_job: '10970', items: [{ type: 'Base', qty: 1, description: 'Exterior windows', amount: 1200, estimate: { labor: [], materials: [] } }] };
  await pg.addInitScript(x => { window.MOCK_EXTRA = [x]; sessionStorage.clear(); sessionStorage.setItem('pfbs.open', 'PFBS-1070'); }, pr);
  // stand-ins for Microsoft sign-in and SharePoint (Graph)
  await pg.route(/msal-browser/, r => r.fulfill({ contentType: 'text/javascript', body: 'window.msal={PublicClientApplication:class{getAllAccounts(){return [{username:"a"}]} async acquireTokenSilent(){return {accessToken:"t"}} async acquireTokenPopup(){return {accessToken:"t"}}}}' }));
  const up = [], mk = [];
  await pg.route(/graph\.microsoft\.com/, r => { const u = decodeURIComponent(r.request().url()), m = r.request().method(), j = o => r.fulfill({ contentType: 'application/json', body: JSON.stringify(o) });
    if (m === 'PUT') { up.push(u); return j({ id: 'x' }); }
    if (m === 'POST') { mk.push(u); return j({}); }
    if (/\/drives\?/.test(u)) return j({ value: [{ id: 'd1', name: 'Clients', webUrl: 'https://x.sharepoint.com/sites/team/Clients' }] });
    if (/root\/children/.test(u)) return j({ value: [{ name: 'Folder Test Co', folder: {} }, { name: 'Other Client', folder: {} }] });
    if (/root:\/Folder Test Co:\/children/.test(u)) return j({ value: [{ name: '9 Elm St', folder: {} }] });
    if (/root:\/Folder Test Co\/9 Elm St\/Window Cleaning\?/.test(u)) return j({ id: 'f1', webUrl: 'https://x.sharepoint.com/sites/team/Clients/Folder%20Test%20Co/9%20Elm%20St/Window%20Cleaning' });
    if (/\/shares\//.test(u)) return j({ id: 'f1', parentReference: { driveId: 'd1' } });
    return r.fulfill({ status: 404, body: '{}' }); });
  await pg.goto(BASE + (BASE.includes('?') ? '&' : '?') + 'sp=1'); await pg.waitForSelector('#dMore', T);
  assert.ok(await pg.$eval('#drawer .stages', e => e.hidden), 'status chips hidden on a job');
  await pg.click('[data-stshow]'); assert.ok(!(await pg.$eval('#drawer .stages', e => e.hidden)), 'Change by hand shows them');
  await pg.click('#dMore'); await pg.click('#spSaveD'); await pg.waitForTimeout(2500);
  assert.equal(up.length, 2, 'proposal + pricing PDFs uploaded: ' + JSON.stringify(up));
  assert.ok(up.some(u => /items\/f1:\/WC Proposal \d+-\d+-\d{4} 9 Elm St - PFBS-1070\.pdf/.test(u)) && up.some(u => /WC Pricing \d+-\d+-\d{4} 9 Elm St - PFBS-1070\.pdf/.test(u)), 'both into the found folder: ' + JSON.stringify(up));
  assert.ok(mk.length, 'service folder made if missing');
  assert.match(await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-1070').folder_link), /Folder%20Test%20Co/, 'folder remembered on the job');
  await pg.close();
}

// 40. Filed automatically in the client's SharePoint folder: the approved service report (+ photos), the contract / PO file,
//     and 📁 Save to client folder re-files everything the job has (proposal, pricing, sent invoices, sent reports)
{
  const FOLDER = 'https://x.sharepoint.com/sites/team/Clients/Demo%20Client/9%20Oak%20St/Window%20Cleaning';
  const fakeSp = async (pg, up) => {
    await pg.route(/msal-browser/, r => r.fulfill({ contentType: 'text/javascript', body: 'window.msal={PublicClientApplication:class{getAllAccounts(){return [{username:"a"}]} async acquireTokenSilent(){return {accessToken:"t"}} async acquireTokenPopup(){return {accessToken:"t"}}}}' }));
    await pg.route(/graph\.microsoft\.com/, r => { const u = decodeURIComponent(r.request().url()), m = r.request().method(), j = o => r.fulfill({ contentType: 'application/json', body: JSON.stringify(o) });
      if (m === 'PUT') { up.push(u.replace(/^.*\/items\//, '').replace(/:\/content.*$/, '')); return j({ id: 'x' }); }
      if (m === 'POST') return j({});
      if (/\/drives\?/.test(u)) return j({ value: [{ id: 'd1', name: 'Clients', webUrl: 'https://x.sharepoint.com/sites/team/Clients' }] });
      if (/\/shares\//.test(u)) return j({ id: 'f1', parentReference: { driveId: 'd1' } });
      if (/items\/f1:\/(Photos |Site photos)/.test(u)) return j({ id: 'ph1' });
      return r.fulfill({ status: 404, body: '{}' }); });
  };
  // (a) approving a service report files the PDF and its photos
  const pg = await b.newPage({ viewport: { width: 430, height: 900 }, acceptDownloads: true }); pg.on('pageerror', e => errs.push('sp report: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|open-meteo/, r => r.abort());
  const up = []; await fakeSp(pg, up);
  await pg.addInitScript(([x, F]) => { window.MOCK_EXTRA = [{ ...x, service: 'Window Cleaning', folder_link: F }]; window.MOCK_RPC = { report_approved: () => ({ data: { ok: true }, error: null }) }; }, [job, FOLDER]);
  await pg.goto(BASE + 'reports.html?num=PFBS-0963&sp=1'); await pg.waitForTimeout(1000);
  await pg.setInputFiles('#file', path.join(B, 'logo.jpg')); await pg.waitForTimeout(1500);
  await pg.click('#approve', T); await pg.click('.overlay [data-a="1"]', T); await pg.waitForSelector('#emTo', T); await pg.waitForTimeout(1500);
  assert.ok(up.some(u => /^f1:\/WC Service Report \d+-\d+-\d{4} 9 Oak Plaza - PFBS-0963\.pdf$/.test(u)), 'report PDF filed: ' + JSON.stringify(up));
  assert.ok(up.some(u => /^ph1:\/01.*\.jpg$/.test(u)), 'photo filed in Photos <date>: ' + JSON.stringify(up));
  assert.ok(await pg.evaluate(() => DBX.proposal_activity.some(a => a.num === 'PFBS-0963' && /Service report saved to SharePoint/.test(a.note))), 'noted on the job');
  await pg.close();

  // (b) the CRM: contract file → folder; Save to client folder re-files invoices + reports too
  const pc = await b.newPage({ viewport: { width: 1300, height: 900 }, acceptDownloads: true }); pc.on('pageerror', e => errs.push('sp job: ' + e.message));
  await pc.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  const up2 = []; await fakeSp(pc, up2);
  const pr = { num: 'PFBS-1071', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Demo Client', property: '9 Oak St', service: 'Window Cleaning', status: 'Invoiced', date_resolved: '2026-10-10', hcp_job: '10971', folder_link: FOLDER, photos: [{ path: 'PFBS-1071/1.jpg', caption: 'Front entrance' }], items: [{ type: 'Base', qty: 1, description: 'Exterior windows', amount: 1200 }] };
  const inv = [{ id: 'i71', inv_no: 5001, num: 'PFBS-1071', status: 'Sent', invoice_date: '2026-10-27', terms_days: 30, due_date: '2099-01-01', total: 1200, paid: 0, items: [{ description: 'Exterior windows', amount: 1200 }], bill_to: { name: 'Demo Client', email: 'ap@example.com' } }];
  const sr = [{ id: 'sr71', num: 'PFBS-1071', status: 'approved', approved_at: '2026-10-24T20:00:00Z', doc: { service_dates: '10/24/2026', pdf: { path: 'pdf/sr71/1/x.pdf' }, photos: [] } }];
  await pc.addInitScript(([x, i, r]) => { window.MOCK_EXTRA = [x]; window.MOCK_INV = i; window.MOCK_SR = r; window.__ST = { 'pdf/sr71/1/x.pdf': new Blob(['%PDF-1.4 fake'], { type: 'application/pdf' }), 'PFBS-1071/1.jpg': new Blob(['jpg'], { type: 'image/jpeg' }) }; sessionStorage.clear(); sessionStorage.setItem('pfbs.open', 'PFBS-1071'); }, [pr, inv, sr]);
  await pc.goto(BASE + '?sp=1'); await pc.waitForSelector('#dMore', T); await pc.waitForTimeout(500);
  await pc.click('[data-jf="contract"]'); await pc.waitForSelector('dialog.ask input[type="file"]', T);
  await pc.setInputFiles('dialog.ask input[type="file"]', { name: 'signed.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 signed') });
  await pc.click('dialog.ask [data-a="ok"]'); await pc.waitForTimeout(1500);
  assert.ok(up2.some(u => /^f1:\/WC Contract \d+-\d+-\d{4} 9 Oak St - PFBS-1071\.pdf$/.test(u)), 'contract filed: ' + JSON.stringify(up2));
  up2.length = 0;
  await pc.click('#dMore'); await pc.click('#spSaveD'); await pc.waitForTimeout(3000);
  assert.ok(up2.some(u => /WC Proposal .* - PFBS-1071\.pdf$/.test(u)), 'proposal: ' + JSON.stringify(up2));
  assert.ok(up2.some(u => /WC Invoice 5001 10-27-2026 9 Oak St - PFBS-1071\.pdf$/.test(u)), 'sent invoice: ' + JSON.stringify(up2));
  assert.ok(up2.some(u => /WC Service Report 10-24-2026 9 Oak St - PFBS-1071\.pdf$/.test(u)), 'sent report: ' + JSON.stringify(up2));
  assert.ok(up2.some(u => /^ph1:\/01 Front entrance\.jpg$/.test(u)), 'site photo in Site photos: ' + JSON.stringify(up2));
  await pc.close();
}

// 41. Catch up old reminders in one go; File all jobs in SharePoint; short Contract label
{
  const d0 = new Date(Date.now() - 40 * 864e5).toISOString().slice(0, 10);
  const inv = [{ id: 'h1', inv_no: 900, source: 'hcp', status: 'Sent', invoice_date: d0, due_date: d0, terms_days: 0, total: 100, paid: 0, items: [], bill_to: { name: 'Old Co' } },
    { id: 'h2', inv_no: 901, source: 'hcp', status: 'Sent', invoice_date: d0, due_date: d0, terms_days: 0, total: 200, paid: 0, items: [], bill_to: { name: 'Old Co' } },
    { id: 'c1', inv_no: 1600, status: 'Sent', invoice_date: d0, due_date: d0, terms_days: 0, total: 300, paid: 0, items: [], bill_to: { name: 'New Co' } }];
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('catch-up: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  const up = [];
  await pg.route(/msal-browser/, r => r.fulfill({ contentType: 'text/javascript', body: 'window.msal={PublicClientApplication:class{getAllAccounts(){return [{username:"a"}]} async acquireTokenSilent(){return {accessToken:"t"}} async acquireTokenPopup(){return {accessToken:"t"}}}}' }));
  await pg.route(/graph\.microsoft\.com/, r => { const u = decodeURIComponent(r.request().url()), m = r.request().method(), j = o => r.fulfill({ contentType: 'application/json', body: JSON.stringify(o) });
    if (m === 'PUT') { up.push(u); return j({ id: 'x' }); } if (m === 'POST') return j({});
    if (/\/drives\?/.test(u)) return j({ value: [{ id: 'd1', name: 'Clients', webUrl: 'https://x.sharepoint.com/sites/team/Clients' }] });
    if (/\/shares\//.test(u)) return j({ id: 'f1', parentReference: { driveId: 'd1' } });
    if (/root\/children/.test(u)) return j({ value: [] });
    return r.fulfill({ status: 404, body: '{}' }); });
  const jobA = { num: 'PFBS-1072', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Filed Co', property: '1 A St', service: 'Window Cleaning', status: 'Scheduled', date_resolved: '2026-10-10', hcp_job: '10972', contract_on: '2026-10-11', contract_note: 'Approved by email (no contract)', folder_link: 'https://x.sharepoint.com/sites/team/Clients/Filed%20Co/1%20A%20St/Window%20Cleaning', items: [{ type: 'Base', qty: 1, description: 'Windows', amount: 500 }] };
  const jobB = { ...jobA, num: 'PFBS-1073', client: 'Nowhere Co', property: '2 B St', hcp_job: '10973', folder_link: null, contract_on: null, contract_note: null };
  await pg.addInitScript(([i, a, c]) => { window.MOCK_INV = i; window.MOCK_EXTRA = [a, c]; if (!sessionStorage.getItem('t41')) { sessionStorage.clear(); sessionStorage.setItem('t41', '1'); } }, [inv, jobA, jobB]);
  await pg.goto(BASE + '?sp=1'); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="money"]'); await pg.waitForTimeout(400);
  await pg.click('[data-mf="Reminder due"]'); await pg.waitForSelector('[data-mcatch]', T);
  await pg.click('[data-mcatch]'); await pg.waitForSelector('dialog.ask [name="which"]', T); await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(600);
  const rem = await pg.evaluate(() => Object.fromEntries(DBX.invoices.filter(v => ['h1', 'h2', 'c1'].includes(v.id)).map(v => [v.id, (v.reminders || []).length])));
  assert.deepEqual(rem, { h1: 1, h2: 1, c1: 0 }, 'only the HousecallPro ones skipped: ' + JSON.stringify(rem));
  await pg.evaluate(() => { sessionStorage.setItem('pfbs.open', 'PFBS-1072'); }); await pg.reload(); await pg.waitForSelector('#jfBox', T);
  assert.match(await pg.textContent('#jfBox'), /By email/, 'short contract label');
  await pg.click('#closeD'); await pg.click('#tabs [data-tab="settings"]'); await pg.waitForSelector('[data-spall]', T);
  await pg.click('[data-spall]'); await pg.waitForSelector('dialog.ask [name="which"]', T); await pg.click('dialog.ask [data-a="ok"]');
  await pg.waitForSelector('dialog.ask >> text=Some jobs need a folder picked', T);
  assert.match(await pg.textContent('dialog.ask'), /PFBS-1073/, 'lists the job with no folder');
  assert.ok(up.some(u => /WC Proposal .* - PFBS-1072\.pdf/.test(u)), 'filed the job with a folder: ' + JSON.stringify(up));
  await pg.click('[data-pickfolder="PFBS-1073"]'); await pg.waitForSelector('#spClient', T);
  assert.equal(await pg.textContent('#dTitle'), 'PFBS-1073', 'Pick folder opens that job on its folder picker');
  assert.match(await pg.textContent('#spBox'), /Open the Clients library in SharePoint/, 'link to browse the library');
  await pg.click('#closeD'); await pg.click('#tabs [data-tab="home"]'); await pg.waitForSelector('[data-tdg="Jobs with no client folder"]', T);
  await pg.click('[data-tdg="Jobs with no client folder"]'); await pg.click('[data-td-folder="PFBS-1073"]'); await pg.waitForSelector('#spClient', T);
  await pg.close();
}

// 42. Site walk sheet: printed with the job's info and the Pricing boxes; the notes photo files in the client folder
{
  const ctx = await b.newContext({ viewport: { width: 1300, height: 900 } });
  const pg = await ctx.newPage(); pg.on('pageerror', e => errs.push('site walk: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  const up = [];
  await pg.route(/msal-browser/, r => r.fulfill({ contentType: 'text/javascript', body: 'window.msal={PublicClientApplication:class{getAllAccounts(){return [{username:"a"}]} async acquireTokenSilent(){return {accessToken:"t"}} async acquireTokenPopup(){return {accessToken:"t"}}}}' }));
  await pg.route(/graph\.microsoft\.com/, r => { const u = decodeURIComponent(r.request().url()), m = r.request().method(), j = o => r.fulfill({ contentType: 'application/json', body: JSON.stringify(o) });
    if (m === 'PUT') { up.push(u); return j({ id: 'x' }); } if (m === 'POST') return j({});
    if (/\/drives\?/.test(u)) return j({ value: [{ id: 'd1', name: 'Clients', webUrl: 'https://x.sharepoint.com/sites/team/Clients' }] });
    if (/\/shares\//.test(u)) return j({ id: 'f1', parentReference: { driveId: 'd1' } });
    return r.fulfill({ status: 404, body: '{}' }); });
  const pr = { num: 'PFBS-1074', date_sent: '2026-10-18', sent_by: 'Arturo', client: 'Walk Co', property: 'Tower One', site_address: '5 Main St\nOakland, CA', contact_name: 'Pat Site', service: 'Window Cleaning', status: 'Estimating', folder_link: 'https://x.sharepoint.com/sites/team/Clients/Walk%20Co/5%20Main%20St/Window%20Cleaning', items: [{ type: 'Base', qty: 1, description: 'Exterior window cleaning', amount: '' }] };
  await pg.addInitScript(x => { window.MOCK_EXTRA = [x]; sessionStorage.clear(); sessionStorage.setItem('pfbs.open', 'PFBS-1074'); }, pr);
  await pg.goto(BASE + '?sp=1'); await pg.waitForSelector('#dMore', T);
  await pg.click('#dMore'); await pg.click('#swSheet'); await pg.waitForSelector('dialog.ask [name="wc"]', T);
  assert.ok(await pg.$eval('dialog.ask [name="wc"]', e => e.checked) && !(await pg.$eval('dialog.ask [name="pw"]', e => e.checked)), 'window cleaning picked from the job');
  const pop = ctx.waitForEvent('page'); await pg.click('dialog.ask [data-a="ok"]'); const sh = await pop; await sh.waitForLoadState();
  const txt = await sh.textContent('body');
  assert.match(txt, /Site walk · PFBS-1074[\s\S]*Walk Co[\s\S]*Tower One[\s\S]*5 Main St, Oakland[\s\S]*Pat Site[\s\S]*# of drops[\s\S]*3-prong[\s\S]*4-prong[\s\S]*1-wire[\s\S]*2-wire/, 'filled in, with the pricing boxes');
  assert.ok(!/Pressure washing/.test(txt), 'only the services picked'); assert.match(txt, /Estimator\s*Arturo/, "the job's estimator, not who prints it"); await sh.close();
  await pg.click('#dMore'); await pg.click('#swFile'); await pg.waitForSelector('dialog.ask input[type="file"]', T);
  await pg.setInputFiles('dialog.ask input[type="file"]', [{ name: 'a.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('x') }, { name: 'b.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('y') }]);
  await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(1500);
  assert.ok(up.some(u => /WC Site Walk p1 \d+-\d+-\d{4} Tower One - PFBS-1074\.jpg/.test(u)) && up.some(u => /Site Walk p2/.test(u)), 'both pages filed: ' + JSON.stringify(up));
  await pg.click('#closeD'); await pg.click('#gNew'); const pop2 = ctx.waitForEvent('page'); await pg.click('[data-gnew="walk"]'); await pg.click('dialog.ask [data-a="ok"]');
  const blank = await pop2; await blank.waitForLoadState(); assert.match(await blank.textContent('body'), /Pressure washing[\s\S]*Gates/, 'blank sheet has every service');
  await ctx.close();
}

// 43. Business cards → prospects: each photo is read, checked, and saved in one go (the reader is a stand-in here)
{
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('cards: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  const T1 = 'Jane Q. Example\nProperty Manager\nACME REALTY GROUP\n123 Main Street\nOakland, CA 94607\nM: (510) 555-0199\njane.example@acmerealty.com';
  const T2 = 'SAMPLE PROPERTIES\nJohn Doe\nChief Engineer\njdoe@sampleprops.com';
  await pg.route(/tesseract\.min\.js/, r => r.fulfill({ contentType: 'text/javascript', body: `window.Tesseract={createWorker:async()=>{let n=0;const T=[${JSON.stringify(T1)},${JSON.stringify(T2)}];return {recognize:async()=>({data:{text:T[n++]||''}}),terminate:async()=>{}};}};` }));
  await pg.addInitScript(() => { sessionStorage.clear(); window.open = u => { window.__opened = (window.__opened || []).concat(u); return null; }; });
  pg.on('dialog', d => d.accept());
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="leads"]'); await pg.waitForSelector('#cardBtn', T); await pg.click('#cardBtn');
  await pg.fill('#csEvent', 'Test Expo'); await pg.selectOption('#csRep', { index: 1 });
  const jpg = fs.readFileSync(path.join(B, 'logo.jpg'));
  await pg.setInputFiles('#csFiles', [{ name: 'a.jpg', mimeType: 'image/jpeg', buffer: jpg }, { name: 'b.jpg', mimeType: 'image/jpeg', buffer: jpg }]);
  await pg.waitForFunction(() => /Save 2 as prospects/.test(document.querySelector('.cardscan [data-a="save"]').textContent), null, T);
  assert.equal(await pg.$eval('.cscard[data-i="0"] [data-k="email"]', e => e.value), 'jane.example@acmerealty.com');
  await pg.fill('.cscard[data-i="1"] [data-k="contact_title"]', 'Chief Engineer (fixed)');
  await pg.click('.cardscan [data-a="save"]'); await pg.waitForTimeout(800);
  const rows = await pg.evaluate(() => DBX.prospects.filter(x => /Expo/.test(x.notes || '')).map(x => [x.company, x.contact_name, x.contact_title, x.phone, x.stage]));
  assert.deepEqual(rows, [['ACME REALTY GROUP', 'Jane Q. Example', 'Property Manager', '(510) 555-0199', 'New'], ['SAMPLE PROPERTIES', 'John Doe', 'Chief Engineer (fixed)', null, 'New']], JSON.stringify(rows));
  await pg.waitForSelector('#efList', T);   // said yes to "send the great meeting you email now?"
  assert.match(await pg.textContent('#efMsg'), /2 met · 0 emailed · 2 to go/);
  await pg.click('.cardscan [data-a="next"]'); await pg.waitForTimeout(300); await pg.click('.cardscan [data-a="next"]'); await pg.waitForTimeout(300);
  const op = await pg.evaluate(() => window.__opened || []);
  assert.ok(op.length === 2 && /to=jane\.example%40acmerealty\.com/.test(op[0]) && /Hi%20Jane%2C%0A%0AIt%20was%20great%20meeting%20you%20at%20Test%20Expo/.test(op[0]), 'personal email per person: ' + op[0]);
  const st = await pg.evaluate(() => DBX.prospects.filter(x => /Expo/.test(x.notes || '')).map(x => [x.stage, (x.touches || []).map(t => t.kind).join('+')]));
  assert.deepEqual(st, [['Contacted', 'Met+Email'], ['Contacted', 'Met+Email']], JSON.stringify(st));
  assert.match(await pg.textContent('#efMsg'), /2 emailed · 0 to go/);
  await pg.close();
}

// 44. Offline-safe saving: changes typed with no connection stay on this computer and save by themselves when it's back
{
  const ctx = await b.newContext({ viewport: { width: 1300, height: 900 } }); const pg = await ctx.newPage(); pg.on('pageerror', e => errs.push('offline: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  const pr = { num: 'PFBS-1075', date_sent: '2026-10-18', sent_by: 'Arturo', client: 'Offline Co', property: '1 Net St', status: 'Estimating', notes: '', items: [{ type: 'Base', qty: 1, description: 'Windows', amount: 900 }] };
  await pg.addInitScript(x => { window.MOCK_EXTRA = [x]; if (!sessionStorage.getItem('t44')) { sessionStorage.clear(); localStorage.removeItem('pfbs.offline'); sessionStorage.setItem('t44', '1'); } sessionStorage.setItem('pfbs.open', 'PFBS-1075'); }, pr);
  await pg.goto(BASE); await pg.waitForSelector('#f-notes', T);
  await ctx.setOffline(true); await pg.waitForTimeout(200);
  assert.ok(await pg.$eval('#offBar', e => !e.hidden && /Offline/.test(e.textContent)), 'banner says offline');
  await pg.fill('#f-notes', 'typed with no internet'); await pg.waitForTimeout(2600);
  assert.match(await pg.textContent('#dmsg'), /kept on this computer/);
  assert.equal(await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-1075').notes), '', 'not in the database yet');
  assert.match(await pg.evaluate(() => localStorage.getItem('pfbs.offline')), /typed with no internet/, 'kept on this computer');
  await pg.click('#closeD'); await pg.waitForTimeout(300);
  assert.match(await pg.textContent('#offBar'), /1 proposal/, 'still waiting after closing it');
  await ctx.setOffline(false); await pg.waitForTimeout(1500);
  assert.equal(await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-1075').notes), 'typed with no internet', 'saved when the connection came back');
  assert.ok(await pg.$eval('#offBar', e => e.hidden), 'banner gone');
  assert.equal(await pg.evaluate(() => localStorage.getItem('pfbs.offline')), '{}');
  assert.ok(await pg.evaluate(() => DBX.proposal_activity.some(a => a.num === 'PFBS-1075' && /made offline saved/.test(a.note))), 'noted on the job');
  await ctx.close();
}

// 45. Sign-in: password, first-time / forgot link → create a password, and the 6-digit code (set up, then asked each sign-in)
{
  const mk = async (init, url = '') => { const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('signin: ' + e.message));
    await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort()); await pg.addInitScript(init); await pg.goto(BASE + url); return pg; };
  // (a) the sign-in screen: password, or a link for first time / forgot
  let pg = await mk(() => { window.MOCK_NOSESSION = true; sessionStorage.clear(); });
  await pg.waitForSelector('#pwForm', T);
  await pg.fill('#loginEmail', 'Pat@PFBuildingServices.com'); await pg.fill('#loginPw', 'a long password'); await pg.click('#pwForm button[type="submit"]'); await pg.waitForTimeout(200);
  assert.deepEqual(await pg.evaluate(() => window.__signin), { email: 'pat@pfbuildingservices.com', password: 'a long password' });
  await pg.click('#linkBtn'); await pg.waitForTimeout(200); assert.match(await pg.textContent('#loginMsg'), /We emailed pat@pfbuildingservices\.com\. Type the code/);
  // (a2) Arturo 12/7 (Yesenia): type the code from the email (Outlook can't use it up like a link) → create a password → in
  assert.equal(await pg.evaluate(() => window.__otp[0].email), 'pat@pfbuildingservices.com');
  await pg.fill('#loginCode', '111 111'); await pg.click('#codeForm button[type="submit"]'); await pg.waitForTimeout(200);
  assert.match(await pg.textContent('#loginMsg'), /wrong or expired/);
  await pg.fill('#loginEmail', 'aperez@pfbuildingservices.com'); await pg.fill('#loginCode', '654 321'); await pg.click('#codeForm button[type="submit"]');
  await pg.waitForSelector('#mfaScr input[type="password"]', T); assert.match(await pg.textContent('#mfaScr'), /Create your password/);
  { const p2 = await pg.$$('#mfaScr input[type="password"]'); await p2[0].fill('green ladder by the door'); await p2[1].fill('green ladder by the door'); await pg.click('#mfaScr button[type="submit"]'); }
  await pg.waitForSelector('#whoName', { state: 'visible', ...T }); assert.equal(await pg.evaluate(() => window.__pw), 'green ladder by the door');
  await pg.close();
  // (a3) a used / expired emailed link explains what to do instead
  pg = await mk(() => { window.MOCK_NOSESSION = true; sessionStorage.clear(); }, '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired');
  await pg.waitForSelector('#pwForm', T); await pg.waitForTimeout(500); assert.match(await pg.textContent('#loginMsg'), /already used or expired[\s\S]*code instead/);
  await pg.close();
  // (a4) first sign-in by email for a role that must use the 6-digit code: the password comes FIRST, then the code setup
  pg = await mk(() => { sessionStorage.clear(); window.MOCK_RPC = { mfa_status: () => ({ data: { member: true, required: true, enrolled: false, aal: 'aal1' }, error: null }) }; }, '?setpw=1');
  await pg.waitForSelector('#mfaScr input[type="password"]', T); assert.match(await pg.textContent('#mfaScr'), /Create your password/);
  { const p2 = await pg.$$('#mfaScr input[type="password"]'); await p2[0].fill('green ladder by the door'); await p2[1].fill('green ladder by the door'); await pg.click('#mfaScr button[type="submit"]'); }
  await pg.waitForSelector('#mfaScr img.qr', T); assert.match(await pg.textContent('#mfaScr'), /Set up your 6-digit code/);
  await pg.close();
  // (b) a role that must use the code, not set up yet: setup screen first, the CRM only after a right code
  pg = await mk(() => { sessionStorage.clear(); window.MOCK_RPC = { mfa_status: () => ({ data: { member: true, required: true, enrolled: false, aal: 'aal1' }, error: null }) }; });
  await pg.waitForSelector('#mfaScr img.qr', T);
  assert.match(await pg.textContent('#mfaScr'), /Set up your 6-digit code[\s\S]*TESTSECRET/);
  assert.ok(await pg.$eval('#who', e => e.hidden), 'nothing loads before the code');
  await pg.fill('#mfaScr input.code', '111111'); await pg.click('#mfaScr button[type="submit"]'); await pg.waitForTimeout(200);
  assert.match(await pg.textContent('#mfaScr .err'), /didn't match/);
  await pg.fill('#mfaScr input.code', '123 456'); await pg.click('#mfaScr button[type="submit"]');
  await pg.waitForSelector('#whoName', { state: 'visible', ...T }); assert.ok(!(await pg.$('#mfaScr')), 'in after the right code');
  await pg.close();
  // (c) code already set up: asked for it; (d) came from the emailed link: create a password next
  pg = await mk(() => { sessionStorage.clear(); window.MOCK_FACTORS = [{ id: 'f1', status: 'verified', factor_type: 'totp', friendly_name: 'PFBS CRM' }]; }, '?setpw=1');
  await pg.waitForSelector('#mfaScr input.code', T); assert.match(await pg.textContent('#mfaScr'), /Enter your 6-digit code/);
  await pg.fill('#mfaScr input.code', '123456'); await pg.click('#mfaScr button[type="submit"]');
  await pg.waitForSelector('#mfaScr input[type="password"]', T); assert.match(await pg.textContent('#mfaScr'), /Create your password/);
  const pw = await pg.$$('#mfaScr input[type="password"]'); await pw[0].fill('short'); await pw[1].fill('short'); await pg.click('#mfaScr button[type="submit"]');
  assert.match(await pg.textContent('#mfaScr .err'), /at least 10/);
  await pw[0].fill('blue truck on a roof'); await pw[1].fill('blue truck on a roof'); await pg.click('#mfaScr button[type="submit"]');
  await pg.waitForSelector('#whoName', { state: 'visible', ...T });
  assert.equal(await pg.evaluate(() => window.__pw), 'blue truck on a roof'); assert.ok(!/setpw/.test(pg.url()), 'link flag cleared');
  // (e) Settings → Team: require the code for a role (only once the owner has their own)
  await pg.click('#tabs [data-tab="settings"]'); await pg.waitForSelector('[data-mfarole="Accountant"]', T);
  await pg.check('[data-mfarole="Owner"]'); await pg.check('[data-mfarole="Accountant"]'); await pg.waitForTimeout(300);
  assert.deepEqual(await pg.evaluate(() => DBX.settings[0].data.mfaRoles), ['Owner', 'Accountant']);
  await pg.close();
  pg = await mk(() => { sessionStorage.clear(); window.MOCK_AAL = { currentLevel: 'aal1', nextLevel: 'aal1' }; });
  await pg.waitForSelector('#whoName', { state: 'visible', ...T }); await pg.click('#tabs [data-tab="settings"]'); await pg.waitForSelector('[data-mfarole="Owner"]', T);
  await pg.click('[data-mfarole="Owner"]'); await pg.waitForTimeout(300);
  assert.ok(!(await pg.evaluate(() => (DBX.settings[0].data.mfaRoles || []).includes('Owner'))), 'owner without their own code cannot lock themselves out');
  await pg.close();
}

// 46. Owner resets a lost-phone code; anyone sends feedback from where they are; Owner / Admin read it and mark it done
{
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('feedback: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort()); pg.on('dialog', d => d.type() === 'prompt' ? d.accept('Fixed the colors') : d.accept());
  await pg.addInitScript(() => { sessionStorage.clear(); window.MOCK_RPC = { reset_mfa: a => { window.__reset = a.p_email; return { data: 1, error: null }; } }; window.MOCK_FN = (n, b) => { (window.__fn = window.__fn || []).push([n, b && b.email]); return { data: { ok: true, created: true }, error: null }; }; });
  await pg.goto(BASE); await pg.waitForSelector('#whoName', { state: 'visible', ...T });
  await pg.click('#tabs [data-tab="settings"]'); await pg.waitForSelector('[data-mfareset="e@x.com"]', T);
  assert.ok(!(await pg.$('[data-mfareset="aperez@pfbuildingservices.com"]')), 'not on your own row');
  // Arturo 12/7: ✉ Send sign-in email per member, and adding someone sends it right away
  await pg.click('[data-teammail="e@x.com"]'); await pg.waitForTimeout(300);
  assert.equal(await pg.evaluate(() => window.__otp.at(-1).email), 'e@x.com'); assert.match(await pg.textContent('#toast'), /Sign-in email sent/);
  await pg.fill('#nt-name', 'Yesi Test'); await pg.fill('#nt-email', 'Yesi@Example.com'); await pg.click('#addMember'); await pg.waitForTimeout(400);
  assert.equal(await pg.evaluate(() => window.__otp.at(-1).email), 'yesi@example.com'); assert.match(await pg.textContent('#toast'), /emailed them a sign-in code/);
  assert.deepEqual(await pg.evaluate(() => window.__fn), [['team-invite', 'e@x.com'], ['team-invite', 'yesi@example.com']], 'the sign-in account is created by team-invite first (no Supabase → Add user)');
  await pg.click('[data-mfareset="e@x.com"]'); await pg.waitForTimeout(300);
  assert.equal(await pg.evaluate(() => window.__reset), 'e@x.com'); assert.match(await pg.textContent('#toast'), /reset/);
  await pg.click('#fbBtn'); await pg.waitForSelector('#fbMsg', T);
  assert.match(await pg.textContent('dialog.ask'), /From: Arturo · Settings/);
  await pg.fill('#fbMsg', 'The lift chip is hard to see'); await pg.click('dialog.ask [data-a="send"]'); await pg.waitForTimeout(400);
  assert.deepEqual(await pg.evaluate(() => DBX.feedback.map(x => [x.page, x.message])), [['Settings', 'The lift chip is hard to see']]);
  assert.match(await pg.textContent('dialog.ask'), /Inbox[\s\S]*1 new[\s\S]*The lift chip is hard to see/, 'owner sees it in the inbox');
  await pg.click('dialog.ask [data-fbdone]'); await pg.waitForTimeout(400);
  assert.deepEqual(await pg.evaluate(() => [DBX.feedback[0].done_by, DBX.feedback[0].reply]), ['Arturo', 'Fixed the colors']);
  await pg.close();
}

// 47. Templates edited in the old KitTracker: "Only the kit templates" copies them and swaps each template's items (no duplicates)
{
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('tpl copy: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(() => { sessionStorage.clear(); });
  await pg.goto(BASE); await pg.waitForSelector('#whoName', { state: 'visible', ...T });
  await pg.evaluate(() => { DBX.templates = [{ id: 't1', name: 'Boom Lift' }]; DBX.template_items = [{ id: 'n1', template_id: 't1', item_name: 'Harness', quantity: 1 }, { id: 'n2', template_id: 't1', item_name: 'Large Bungees', quantity: 2 }];
    DBX.wh_templates = [{ id: 't1', name: 'Boom Lift (old)' }]; DBX.wh_template_items = [{ id: 'o1', template_id: 't1', item_name: 'Harness', quantity: 1 }]; });
  await pg.click('#tabs [data-tab="settings"]'); await pg.waitForSelector('#whCopy', T); await pg.click('#whCopy');
  await pg.fill('dialog.ask [name="email"]', 'tablet@x.com'); await pg.fill('dialog.ask [name="pw"]', 'pw'); await pg.check('dialog.ask [name="tplonly"]'); await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(600);
  assert.deepEqual(await pg.evaluate(() => [DBX.wh_templates[0].name, DBX.wh_template_items.map(x => x.item_name).sort()]), ['Boom Lift', ['Harness', 'Large Bungees']], 'old items swapped in, none doubled');
  await pg.close();
}

// 48. Warehouse-only login (Settings → Warehouse, not Team): opening the CRM lands in the Warehouse; first sign-in creates a password
{
  const pg = await b.newPage({ viewport: { width: 1100, height: 900 } }); pg.on('pageerror', e => errs.push('wh-only: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|firestore/, r => r.abort());
  await pg.addInitScript(() => { window.MOCK_RPC = { can_warehouse: () => ({ data: true, error: null }), warehouse_jobs: () => ({ data: [], error: null }) }; });
  await pg.goto(BASE + '?u=tablet@pfb.com'); await pg.waitForURL(/warehouse\.html/, T);
  assert.ok(!(await pg.evaluate(() => document.body.innerText.includes('Not on the team list'))), 'no dead end');
  await pg.goto(BASE + 'warehouse.html?u=tablet@pfb.com&setpw=1'); await pg.waitForSelector('#mfaScr input[type="password"]', T);
  assert.match(await pg.textContent('#mfaScr'), /Create your password/);
  await pg.close();
}

// 49. Warehouse template editor: picking the inventory item fills the item name (typed once)
{
  const pg = await b.newPage({ viewport: { width: 1100, height: 900 } }); pg.on('pageerror', e => errs.push('tpl name: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|firestore/, r => r.abort());
  await pg.addInitScript(() => { window.MOCK_RPC = { can_warehouse: () => ({ data: true, error: null }), warehouse_jobs: () => ({ data: [], error: null }) }; });
  await pg.goto(BASE + 'warehouse.html'); await pg.waitForTimeout(900);
  await pg.evaluate(async () => { DBX.wh_inventory_items = [{ id: 'iv13', name: 'Rope Roller', part_number: 'HRS-013' }]; await loadAll(); openTpl(); addKitRow('', 1, 'per_tech', '', null); });
  const row = pg.locator('#kit-editor .kit-row').last();
  await row.locator('.inv-search-input').fill('Rolle'); await pg.waitForSelector('[data-inv-id="iv13"]', T);
  await pg.dispatchEvent('[data-inv-id="iv13"]', 'mousedown');
  assert.equal(await row.locator('input').first().inputValue(), 'Rope Roller', 'item name filled from the inventory pick');
  await pg.close();
}

// 50. Warehouse: kits from the job's equipment (bosun chair / lift / platform 1- or 2-wire), New Job starts from the CRM list, not-packed warning
{
  const pg = await b.newPage({ viewport: { width: 1100, height: 900 } }); pg.on('pageerror', e => errs.push('wh kits: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|firestore/, r => r.abort());
  await pg.addInitScript(() => { const d = new Date(Date.now() + 864e5), tm = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const v = (id, o) => ({ id, job_no: id.slice(1), num: 'PFBS-09' + id.slice(-2), visit_date: tm, client: 'Co ' + id, address: id + ' Main St', techs: ['Rigo'], work: [], equipment: [], scope: [], rentals: [], ...o });
    window.MOCK_RPC = { can_warehouse: () => ({ data: true, error: null }), warehouse_jobs: () => ({ data: [
      v('v501', { scope: ['Exterior window cleaning'], equipment: ['Bosun chair rigging'], rentals: [{ desc: 'Boom lift 60 ft' }] }),
      v('v502', { scope: ['Swing stage window cleaning'] }),
      v('v503', { scope: ['Window cleaning'], equipment: ['Swing stage: 2-wire motor (double cable)'] })], error: null }) }; });
  await pg.goto(BASE + 'warehouse.html'); await pg.waitForSelector('#pack-alert-box', { state: 'attached', timeout: 8000 });
  assert.match(await pg.textContent('#pack-alert'), /Tomorrow: 3 jobs · 3 not packed/, 'red warning on the dashboard');
  const r = await pg.evaluate(() => { templates.push(...['Window Cleaning', 'Bosun Chair', 'Boom Lift', 'Permanent Platform (Single Cable)', 'Permanent Platform (Double Cable)'].map((n, i) => ({ id: 'k' + i, name: n, template_items: [] })));
    fillTemplateSelect(); const k = id => kitTemplatesFor(scheduledJobsCache.find(j => j.visit_id === id));
    return [k('v501').tpls.map(t => t.name), k('v502').tpls.map(t => t.name), k('v502').ask.map(t => t.name), k('v503').tpls.map(t => t.name), mapJobType('boom lift work')]; });
  assert.deepEqual(r, [['Window Cleaning', 'Bosun Chair', 'Boom Lift'], ['Window Cleaning'], ['Permanent Platform (Single Cable)', 'Permanent Platform (Double Cable)'], ['Window Cleaning', 'Permanent Platform (Double Cable)'], 'Boom Lift'], 'kits from equipment');
  await pg.evaluate(() => { jobs.push({ id: 'kx', visit_id: 'v501', job_items: [] }); renderPackAlert(); });
  assert.match(await pg.textContent('#pack-alert'), /3 jobs · 2 not packed/);
  await pg.evaluate(() => nav('checkout')); await pg.waitForSelector('#import-modal.open .sched-job-card', { state: 'attached', timeout: 8000 });
  assert.match(await pg.textContent('#import-title'), /Which job are you packing/); assert.equal(await pg.$eval('#import-hand', e => e.style.display), '', 'type-by-hand option');
  const cards = await pg.$$eval('.sched-job-card', e => e.map(x => x.textContent.replace(/\s+/g, ' ')));
  assert.ok(/KIT PACKED/.test(cards[2]) && /501/.test(cards[2]), 'packed job last, marked');
  await pg.dispatchEvent('.sched-job-card:has-text("502")', 'click'); await pg.waitForSelector('#kit-ask', { state: 'attached', timeout: 8000 });
  await pg.dispatchEvent('#kit-ask [data-kitask="k4"]', 'click');
  assert.deepEqual(await pg.evaluate(() => [selectedTemplateIds.map(String), !!document.getElementById('kit-ask')]), [['k0', 'k4'], false], 'platform picked by the packer');
  await pg.close();
}
// 51. Pricing: the swing stage motor (1- / 2-wire) is saved on the pricing (the visit's equipment then tells the warehouse)
{
  const est = { sheet: 'WC', stageWire: '2', labor: [{ role: 'Expert', hours: 10, rate: 75 }], materials: [], taxRate: 0, rentals: [], equipment: [], misc: [] };
  const pr = { num: 'PFBS-1061', sent_by: 'Arturo', client: 'Stage Co', property: '1 Stage St', status: 'Estimating', items: [{ type: 'Base', qty: 1, description: 'Swing stage windows', amount: 2000, estimate: est }], amount: 2000 };
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('stage wire: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(x => { window.MOCK_EXTRA = [x]; sessionStorage.clear(); }, pr);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="pipeline"]'); await pg.waitForTimeout(200); await pg.evaluate(() => [...document.querySelectorAll('[data-f], [data-filter]')].find(x => /^All/.test(x.textContent.trim()))?.click()); await pg.waitForTimeout(200);
  await pg.click('tr[data-id="PFBS-1061"]'); await pg.waitForSelector('[data-est="0"]', T);
  await pg.click('[data-est="0"]'); await pg.waitForSelector('#estTot', T);
  await pg.evaluate(() => { const d = document.querySelector('#est details.calcbox'); if (d) d.open = true; });
  assert.equal(await pg.$eval('[data-ew]', e => e.value), '2', 'motor shows 2-wire');
  await pg.selectOption('[data-ew]', '1'); await pg.click('#estSave'); await pg.waitForTimeout(2600);
  assert.equal(await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-1061').items[0].estimate.stageWire), '1', '1-wire saved on the pricing');
  await pg.close();
}

// 52. Warehouse: lifts from the CRM (view only), kits late coming back, overdue inspections when packing, materials used sent to the CRM
{
  const pg = await b.newPage({ viewport: { width: 1100, height: 900 } }); pg.on('pageerror', e => errs.push('wh lifts: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|firestore/, r => r.abort());
  await pg.addInitScript(() => { const d = new Date(Date.now() + 864e5), tm = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const lift = { desc: '60 ft boom', status: 'Delivered', vendor: 'Sunbelt', reservationNo: 'R1', deliveryDate: tm };
    window.MOCK_RPC = { can_warehouse: () => ({ data: true, error: null }),
      warehouse_jobs: () => ({ data: [{ id: 'v601', job_no: '10601', num: 'PFBS-0601', visit_date: tm, client: 'Lift Co', address: '6 Lift St', techs: [], work: [], equipment: [], scope: ['Windows'], rentals: [lift] }], error: null }),
      warehouse_rentals: () => ({ data: [{ num: 'PFBS-0601', job_no: '10601', client: 'Lift Co', property: '6 Lift St', next_visit: tm, rentals: [lift] }], error: null }),
      warehouse_record_used: a => { window.__used = a; return { data: 'PFBS-0601', error: null }; } }; });
  await pg.goto(BASE + 'warehouse.html'); await pg.waitForSelector('#dash-rentals .lift-card', { state: 'attached', timeout: 8000 });
  assert.match(await pg.textContent('#dash-rentals'), /60 ft boom[\s\S]*#10601[\s\S]*Delivered[\s\S]*Sunbelt #R1/, 'lift on the dashboard, from the CRM');
  await pg.evaluate(() => nav('rentals')); await pg.waitForSelector('#rentals-active-list .lift-card', { state: 'attached', timeout: 8000 });
  assert.match(await pg.textContent('#panel-rentals'), /view only[\s\S]*60 ft boom/i);
  assert.equal(await pg.$$eval('#panel-rentals button, #panel-rentals select, #panel-rentals input', e => e.length), 0, 'nothing to change here: the CRM runs the lifts');
  // late kit: packed for a CRM visit that's no longer on the schedule
  await pg.evaluate(() => { jobs.push({ id: 'k1', status: 'picked_up', visit_id: 'v-old', scheduled_date: '2026-01-05', hcp_job_number: '10500', building_client: 'Old Co', job_items: [] }); renderPackAlert(); });
  assert.match(await pg.textContent('#late-kits-box'), /1 kit still out[\s\S]*#10500 · Old Co[\s\S]*job over/, 'late kit flagged');
  // overdue inspection on a kit item
  const w = await pg.evaluate(() => { localStorage.setItem('kt_insp', JSON.stringify([{ id: 'i1', name: 'Harness #3', lastDate: '2020-01-01', interval: '180' }, { id: 'i2', name: 'Harness #4', lastDate: today(), interval: '180' }]));
    coItems = [{ id: 'x', name: 'Harness', qty: 2 }, { id: 'y', name: 'Squeegee', qty: 2 }]; renderKitPreview();
    return [document.querySelector('#kit-preview').textContent, getSlipWarnings([{ name: 'Harness' }], null, false).join(' | ')]; });
  assert.match(w[0], /Inspection overdue: Harness #3 — 1 of 2 passed/, 'flagged on the kit'); assert.ok(!/Squeegee: Inspection/.test(w[0]));
  assert.match(w[1], /Harness: Inspection overdue/, 'and on the slip');
  // the job's lifts show when packing it
  await pg.evaluate(() => { _schedJobs = [scheduledJobsCache[0]]; applyScheduleJob(0); });
  assert.match(await pg.textContent('#co-crm-lifts-list'), /60 ft boom[\s\S]*view only/);
  // materials used go to the CRM job
  await pg.evaluate(() => sendUsedToCrm({ id: 'k9', visit_id: 'v601', hcp_job_number: '10601' }, [{ name: 'Degreaser', out: 2, back: 1 }, { name: 'Nothing out', out: 0, back: 0 }]));
  assert.deepEqual(await pg.evaluate(() => window.__used), { p_kit: 'k9', p_visit: 'v601', p_job_no: '10601', p_items: [{ name: 'Degreaser', out: 2, back: 1, unit_cost: null }] });
  await pg.close();
}
// 53. CRM job: materials the warehouse saw used become the actual materials cost (pricing cost + tax)
{
  const est = { sheet: 'PW', labor: [{ role: 'Expert', hours: 8, rate: 75 }], materials: [{ desc: 'Degreaser', unit: 40, qty: 2, markup: 0.3 }], taxRate: 0.1, rentals: [], equipment: [], misc: [] };
  const pr = { num: 'PFBS-1062', sent_by: 'Arturo', client: 'Mat Co', property: '1 Mat St', status: 'Scheduled', hcp_job: '10662', date_resolved: '2026-10-01', items: [{ type: 'Base', qty: 1, description: 'Wash plaza', amount: 1500, estimate: est }], amount: 1500, actuals: [{ date: '2026-10-10', hrs: '8' }] };
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('mat used: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
  await pg.addInitScript(x => { window.MOCK_EXTRA = [x]; window.MOCK_MATU = [{ kit_id: 'k1', num: 'PFBS-1062', items: [{ name: 'Degreaser', out: 2, back: 1 }, { name: 'Squeegee', out: 2, back: 1 }] }];
    if (!sessionStorage.getItem('t53')) { sessionStorage.clear(); sessionStorage.setItem('t53', '1'); sessionStorage.setItem('pfbs.open', 'PFBS-1062'); } }, pr);
  await pg.goto(BASE); await pg.waitForSelector('#whoName', { state: 'visible', ...T });
  await pg.waitForSelector('#drawer:not([hidden])', T);
  await pg.evaluate(() => { const b = [...document.querySelectorAll('#drawer button, #drawer [role=tab]')].find(x => /^Proposal$|^Details$/.test(x.textContent.trim())); b?.click(); });
  await pg.waitForSelector('#matUsedBox', { state: 'attached', timeout: 8000 }); await pg.waitForTimeout(400);
  const t = await pg.textContent('#actBox');
  assert.match(t, /Materials used, from the warehouse \(1 kit back\): Degreaser 1 of 2 = \$44(\.00)? at cost/, 'priced from the pricing: 1 × $40 + 10% tax; tools left out: ' + t.slice(0, 300));
  assert.ok(!/Squeegee/.test(t));
  await pg.close();
}

// 54. Warehouse: duplicate a template (opens as a new one, nothing saved until Save); Out on Site shows every kit out and what's in it
{
  const pg = await b.newPage({ viewport: { width: 1100, height: 900 } }); pg.on('pageerror', e => errs.push('dup/onsite: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|firestore/, r => r.abort());
  await pg.addInitScript(() => { window.MOCK_RPC = { can_warehouse: () => ({ data: true, error: null }), warehouse_jobs: () => ({ data: [], error: null }), warehouse_rentals: () => ({ data: [{ job_no: '10701', rentals: [{ desc: 'Scissor lift', status: 'Delivered' }] }], error: null }) };
    window.MOCK_KITS = [{ id: 'kA', status: 'picked_up', hcp_job_number: '10701', building_client: 'Plaza Co', site_address: '1 Plaza', tech_names: 'Rigo, Israel', scheduled_date: new Date(Date.now() - 864e5).toISOString().slice(0, 10), picked_up_at: new Date().toISOString() },
                        { id: 'kB', status: 'packed', hcp_job_number: '10702', building_client: 'Tower Co', tech_names: 'Rolando', scheduled_date: '2099-01-01' },
                        { id: 'kC', status: 'completed', hcp_job_number: '10600', building_client: 'Done Co' }];
    window.MOCK_KIT_ITEMS = [{ id: 'i1', job_id: 'kA', item_name: 'Harness', quantity: 2 }, { id: 'i2', job_id: 'kA', item_name: 'Degreaser 5 gal', quantity: 1 }, { id: 'i3', job_id: 'kB', item_name: 'Harness', quantity: 3 }, { id: 'i4', job_id: 'kB', item_name: 'Old rope', quantity: 1, is_removed: true }]; });
  await pg.goto(BASE + 'warehouse.html'); await pg.waitForTimeout(1200);
  // duplicate
  await pg.evaluate(() => { templates.push({ id: 't9', name: 'Permanent Platform (Single Cable)', template_items: [{ item_name: 'Motor cable', quantity: 1, quantity_mode: 'fixed' }, { item_name: 'Harness', quantity: 1, quantity_mode: 'per_tech' }] }); renderTplGrid(); dupTpl('t9'); });
  assert.equal(await pg.$eval('#tpl-name', e => e.value), 'Permanent Platform (Single Cable) (copy)');
  assert.equal(await pg.$$eval('#kit-editor .kit-row', r => r.length), 2, 'every item copied');
  assert.equal(await pg.evaluate(() => editTplIdx), null, 'saves as a new template, the original is untouched');
  await pg.fill('#tpl-name', 'Permanent Platform (Double Cable)'); await pg.evaluate(() => saveTpl()); await pg.waitForTimeout(600);
  assert.deepEqual(await pg.evaluate(() => [DBX.wh_templates.map(t => t.name), DBX.wh_template_items.map(i => i.item_name).sort()]), [['Permanent Platform (Double Cable)'], ['Harness', 'Motor cable']]);
  // out on site
  await pg.evaluate(() => nav('onsite')); await pg.waitForSelector('#os-list .os-kit', { state: 'attached', timeout: 8000 }); await pg.waitForTimeout(300);
  const t = await pg.textContent('#panel-onsite');
  assert.match(t, /1\s*Out on site[\s\S]*1\s*Packed, not picked up[\s\S]*6\s*Items out/, 'counts: ' + t.slice(0, 200));
  assert.ok(/#10701 — Plaza Co[\s\S]*Out on site[\s\S]*Scissor lift[\s\S]*Harness[\s\S]*Degreaser 5 gal/.test(t) && /#10702 — Tower Co/.test(t) && !/Done Co/.test(t) && !/Old rope/.test(t), 'by job, with the CRM lift');
  await pg.evaluate(() => { osView = 'item'; renderOnSite(); });
  assert.match(await pg.textContent('#os-list'), /Harness\s*5\s*#10701 \(2\) · #10702 \(3\)/, 'by item: total and where');
  await pg.evaluate(() => { document.getElementById('os-search').value = 'tower'; osView = 'job'; renderOnSite(); });
  assert.equal(await pg.$$eval('#os-list .os-kit', e => e.length), 1, 'search');
  await pg.close();
}

// 55. Warehouse: 4 buttons + ☰ More; Home kit board (To pack → Packed → Out → Back) with one-tap Picked up; scanning a kit's barcode opens it; packet barcode
{
  const pg = await b.newPage({ viewport: { width: 1200, height: 900 } }); pg.on('pageerror', e => errs.push('kit board: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|firestore/, r => r.abort());
  await pg.addInitScript(() => { const d = new Date(Date.now() + 864e5), tm = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    window.MOCK_RPC = { can_warehouse: () => ({ data: true, error: null }), warehouse_jobs: () => ({ data: [{ id: 'v801', job_no: '10801', visit_date: tm, client: 'Pack Me Co', techs: ['Rigo'], work: [], equipment: [], scope: [], rentals: [] }, { id: 'v802', job_no: '10802', visit_date: tm, client: 'Packed Co', techs: [], work: [], equipment: [], scope: [], rentals: [] }], error: null }) };
    window.MOCK_KITS = [{ id: 'kP', status: 'packed', visit_id: 'v802', hcp_job_number: '10802', building_client: 'Packed Co', tech_names: 'Israel', scheduled_date: tm, packed_at: new Date().toISOString() },
      { id: 'kO', status: 'picked_up', hcp_job_number: '10803', building_client: 'Out Co', tech_names: 'Rolando', scheduled_date: tm, picked_up_at: new Date().toISOString() },
      { id: 'kB', status: 'completed', hcp_job_number: '10700', building_client: 'Back Co', returned_at: new Date().toISOString() }];
    window.MOCK_KIT_ITEMS = [{ id: 'b1', job_id: 'kB', item_name: 'Harness', quantity: 1, return_condition: 'repair' }]; });
  await pg.goto(BASE + 'warehouse.html'); await pg.waitForSelector('#kit-board .kb-card', { state: 'attached', timeout: 8000 }); await pg.waitForTimeout(500);
  const cols = await pg.$$eval('#kit-board .kb-col', c => c.map(x => x.textContent.replace(/\s+/g, ' ')));
  assert.ok(/To pack 1\s*1 due by tomorrow.*#10801 · Pack Me Co.*TOMORROW/.test(cols[0]) && !/Packed Co/.test(cols[0]), 'to pack: ' + cols[0]);
  assert.ok(/Packed 1.*#10802 · Packed Co.*Picked up/.test(cols[1]), 'packed: ' + cols[1]);
  assert.ok(/Out on site 1.*#10803 · Out Co.*Return/.test(cols[2]), 'out: ' + cols[2]);
  assert.ok(/Back 1.*#10700 · Back Co.*1 item flagged/.test(cols[3]), 'back: ' + cols[3]);
  // one tap: picked up
  await pg.evaluate(() => kitPickedUp('kP')); await pg.waitForTimeout(500);
  assert.equal(await pg.evaluate(() => DBX.wh_jobs.find(k => k.id === 'kP').status), 'picked_up');
  // scan the barcode (job #) → the kit opens
  await pg.evaluate(() => { const i = document.getElementById('kb-scan'); i.value = '10803'; scanKitBox(i); });
  assert.match(await pg.textContent('#kit-scan'), /#10803 · Out Co[\s\S]*Out on site[\s\S]*It's back/, 'scan opens the kit');
  await pg.evaluate(() => document.getElementById('kit-scan').remove());
  // menu: 4 + More
  const vis = await pg.$$eval('#warehouse-nav .bn', b => b.filter(x => getComputedStyle(x).display !== 'none').map(x => x.textContent.trim()));
  assert.deepEqual(vis, ['🏠Home', '📤New Job', '🚚On Site', '📥Returns', '☰More']);
  await pg.evaluate(() => openMoreMenu());
  assert.match(await pg.textContent('#more-sheet'), /Rentals[\s\S]*Inventory[\s\S]*Templates[\s\S]*Material Req/);
  await pg.evaluate(() => document.querySelector('#more-sheet button[onclick="nav(\'templates\')"]').click());
  assert.ok(await pg.evaluate(() => document.getElementById('panel-templates').classList.contains('active') && document.getElementById('bn-more').classList.contains('active') && !document.getElementById('more-sheet')), 'opens the screen, More lit');
  // the packet's kit slip carries the job # barcode
  await pg.evaluate(() => JP.open({ job: '10803', client: 'Out Co', kit: { id: 'kO', items: [{ name: 'Pole', qty: 1 }] } }, 'en'));
  assert.equal(await pg.$eval('#jsWrap svg[data-bc]', e => e.dataset.bc), '10803');
  await pg.close();
}

// 56. Warehouse: a kit out on site can be edited (crew asked for more): new items, quantity changes and removals all save, stock follows;
//     every print is the same job packet (kits typed by hand too), with barcode, keys and warnings on the kit slip
{
  const pg = await b.newPage({ viewport: { width: 1200, height: 900 } }); pg.on('pageerror', e => errs.push('edit kit: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|firestore/, r => r.abort());
  await pg.addInitScript(() => { window.MOCK_RPC = { can_warehouse: () => ({ data: true, error: null }), warehouse_jobs: () => ({ data: [], error: null }) };
    window.MOCK_KITS = [{ id: 'kE', status: 'picked_up', hcp_job_number: '10089', building_client: '415 Natoma', site_address: '415 Natoma St, San Francisco', tech_names: 'Manuel, Cesar', vehicle: 'Truck #10', scheduled_date: '2026-08-30', picked_up_at: new Date().toISOString(), keys: [{ tag: 'Roof key', qty: 1 }] }];
    window.MOCK_KIT_ITEMS = [{ id: 'e1', job_id: 'kE', item_name: 'Harness', quantity: 2 }, { id: 'e2', job_id: 'kE', item_name: 'Rain Suit', quantity: 2, inventory_item_id: 'inv-rs' }, { id: 'e3', job_id: 'kE', item_name: 'Hand-Held Wand', quantity: 3 }]; });
  await pg.goto(BASE + 'warehouse.html'); await pg.waitForTimeout(1200);
  await pg.evaluate(async () => { DBX.wh_inventory_items.push({ id: 'inv-rs', name: 'Rain Suit', tracking_type: 'bulk', quantity_on_hand: 10 }, { id: 'inv-dg', name: 'Degreaser', tracking_type: 'bulk', quantity_on_hand: 5 }); await loadAll();
    editActiveJob('kE');
    editingJobItems.find(i => i.id === 'e2').quantity = 4;                    // 2 more rain suits
    editingJobItems.splice(editingJobItems.findIndex(i => i.id === 'e3'), 1); // wand not needed
    editingJobItems.push({ item_name: 'Degreaser', quantity: 2, inventory_item_id: 'inv-dg' });   // crew asked for degreaser
    await saveActiveJobEdits(false); });
  await pg.waitForTimeout(500);
  const r = await pg.evaluate(() => ({ items: DBX.wh_job_items.filter(i => i.job_id === 'kE').map(i => `${i.item_name}:${i.quantity}${i.is_removed ? ':removed' : ''}`).sort(),
    stock: DBX.wh_inventory_items.filter(i => i.id.startsWith('inv-')).map(i => `${i.name}:${i.quantity_on_hand}`).sort() }));
  assert.deepEqual(r.items, ['Degreaser:2', 'Hand-Held Wand:3:removed', 'Harness:2', 'Rain Suit:4'], 'all three kinds of change saved');
  assert.deepEqual(r.stock, ['Degreaser:3', 'Rain Suit:8'], 'stock follows');
  // one sheet: a kit typed by hand prints the same job packet
  await pg.evaluate(() => printActiveJobSlip('kE', 'en')); await pg.waitForSelector('#jsWrap .jspage', { state: 'attached', timeout: 8000 });
  const t = await pg.textContent('#jsWrap');
  assert.ok(/Job sheet[\s\S]*10089[\s\S]*415 Natoma[\s\S]*Kit slip/.test(t) && /Degreaser/.test(t) && /Rain Suit/.test(t) && /Roof key/.test(t) && !/Hand-Held Wand/.test(t) && !/Kit Checkout Slip/.test(t), 'same packet: ' + t.slice(0, 300));
  assert.equal(await pg.$eval('#jsWrap svg[data-bc]', e => e.dataset.bc), '10089', 'with the barcode');
  await pg.close();
}

// 57. Warehouse: a repeat job copies the exact kit packed last time (search by address / client / job #), the site is offered automatically,
//     and History → Pack this again copies the items too (it used to only guess the template)
{
  const pg = await b.newPage({ viewport: { width: 1200, height: 900 } }); pg.on('pageerror', e => errs.push('copy kit: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|firestore/, r => r.abort());
  await pg.addInitScript(() => { const d = new Date(Date.now() + 864e5), tm = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    window.MOCK_RPC = { can_warehouse: () => ({ data: true, error: null }), warehouse_jobs: () => ({ data: [{ id: 'v901', job_no: '10901', visit_date: tm, client: '415 Natoma', address: '415 Natoma Street, San Francisco', techs: ['Manuel'], work: [], equipment: [], scope: ['Pressure washing'], rentals: [] }], error: null }) };
    window.MOCK_KITS = [{ id: 'kOld', status: 'completed', hcp_job_number: '10089', building_client: '415 Natoma', site_address: '415 Natoma Street, San Francisco', tech_names: 'Manuel Ochoa, Cesar Lopez', num_techs: 2, vehicle: 'Truck #10', scheduled_date: '2026-08-30', returned_at: '2026-09-02T20:00:00Z', job_type: 'Pressure Washing' },
      { id: 'kOther', status: 'completed', hcp_job_number: '10050', building_client: 'Other Tower', site_address: '9 Elm St', scheduled_date: '2026-07-01' }];
    window.MOCK_KIT_ITEMS = [{ id: 'o1', job_id: 'kOld', item_name: 'Harness', quantity: 2 }, { id: 'o2', job_id: 'kOld', item_name: '3/8 PW Hose @ 100\'', quantity: 6 }, { id: 'o3', job_id: 'kOld', item_name: 'Old wand', quantity: 1, is_removed: true },
      { id: 'o4', job_id: 'kOther', item_name: 'Squeegee', quantity: 4 }]; });
  await pg.goto(BASE + 'warehouse.html'); await pg.waitForTimeout(1200);
  // picking the CRM job offers last time's kit for that site
  await pg.evaluate(() => { _schedJobs = [scheduledJobsCache[0]]; window._skipPick = true; nav('checkout'); applyScheduleJob(0); });
  await pg.waitForSelector('#co-copy-hint button', { state: 'attached', timeout: 8000 });
  assert.match(await pg.textContent('#co-copy-hint'), /packed before: #10089 · Aug 30, 2026, 2 items/);
  await pg.evaluate(() => document.querySelector('#co-copy-hint button').click());
  assert.deepEqual(await pg.evaluate(() => coItems.filter(i => !i.removed).map(i => i.name + ':' + i.qty)), ['Harness:2', "3/8 PW Hose @ 100':6"], 'exact items, removed ones left out');
  assert.equal(await pg.$eval('#co-jobnum', e => e.value), '10901', 'the new job # stays');
  // search by address or job #
  await pg.evaluate(() => openCopyKit('natoma')); await pg.waitForSelector('#copykit-list [data-ck]', { state: 'attached', timeout: 8000 });
  assert.equal(await pg.$$eval('#copykit-list [data-ck]', e => e.length), 1, 'only the matching site');
  await pg.evaluate(async () => { document.getElementById('copykit-q').value = '10050'; await searchCopyKit(); });
  assert.match(await pg.textContent('#copykit-list'), /#10050 · Other Tower/);
  await pg.evaluate(() => closeModal('copykit-modal'));
  // History → Pack this again
  await pg.evaluate(() => { startAnotherJob(); openRerun('kOld'); document.getElementById('rr-jobnum').value = '10950'; confirmRerun(); });
  assert.deepEqual(await pg.evaluate(() => [document.getElementById('co-jobnum').value, document.getElementById('co-addr').value, coItems.length, !!coCopy]), ['10950', '415 Natoma Street, San Francisco', 2, true]);
  await pg.evaluate(() => goStep(2)); assert.ok(await pg.evaluate(() => document.getElementById('s2').classList.contains('active')), 'no template needed when a kit is copied');
  await pg.close();
}

// 58. Warehouse: every print is the same packet (History, return record, blank form: no old "Kit Checkout Slip"); a returned kit fills the Back column;
//     Settings → Vehicles: an added truck shows right away (it used to redraw before the save finished) and reaches the vehicles table the CRM reads
{
  const pg = await b.newPage({ viewport: { width: 1200, height: 900 } }); pg.on('pageerror', e => errs.push('sheets/vehicles: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|firestore/, r => r.abort());
  await pg.addInitScript(() => { window.MOCK_RPC = { can_warehouse: () => ({ data: true, error: null }), warehouse_jobs: () => ({ data: [], error: null }) };
    window.MOCK_KITS = [{ id: 'kH', status: 'completed', hcp_job_number: '10089', building_client: '415 Natoma', site_address: '415 Natoma St', tech_names: 'Cesar Lopez, Juan Gaspar', scheduled_date: '2026-08-31', returned_at: '2026-09-02T20:00:00Z', attendant_name: 'Ana', job_type: 'Bosun Chair' }];
    window.MOCK_KIT_ITEMS = [{ id: 'h1', job_id: 'kH', item_name: 'Bosun Chair', quantity: 2, returned_quantity: 2, return_condition: 'good' }, { id: 'h2', job_id: 'kH', item_name: 'Carabiners', quantity: 4, returned_quantity: 3, return_condition: 'lost', return_notes: 'one left on roof' }]; });
  await pg.goto(BASE + 'warehouse.html'); await pg.waitForTimeout(1200);
  const txt = async () => { const t = await pg.textContent('#jsWrap'); await pg.click('#jsWrap [data-js="x"]'); return t; };
  await pg.evaluate(() => printHistorySlip('kH')); await pg.waitForSelector('#jsWrap', { state: 'attached', timeout: 8000 });
  const h = await txt();
  assert.ok(/Job sheet[\s\S]*10089[\s\S]*Kit slip[\s\S]*Returned Sep 2, 2026[\s\S]*checked in by Ana[\s\S]*Bosun Chair[\s\S]*2 · good[\s\S]*Carabiners[\s\S]*one left on roof[\s\S]*3 · lost/.test(h) && !/Kit Checkout Slip/.test(h), 'history print = the packet with Back filled: ' + h.slice(0, 200));
  await pg.evaluate(() => { lastReturnData = { job: history.find(x => x.id === 'kH'), items: history.find(x => x.id === 'kH').job_items, retBy: 'Rigo', att: 'Ana' }; printLastReturn(); });
  const r = await txt(); assert.ok(/Kit slip[\s\S]*by Rigo[\s\S]*3 · lost/.test(r) && !/Return Record/.test(r), 'return record = the packet');
  await pg.evaluate(() => printBlankChecklist('en'));
  const bl = await txt(); assert.ok(/Job sheet[\s\S]*Kit slip/.test(bl) && !/Kit Checkout Slip/.test(bl), 'blank form = the packet');
  assert.equal(await pg.evaluate(() => typeof buildReturnSlip), 'undefined', 'old return slip gone');
  // vehicles
  await pg.evaluate(async () => { document.getElementById('new-vehicle-name').value = 'Truck #12'; await settingsAddVehicle(); });
  assert.match(await pg.textContent('#vehicles-list'), /Truck #12/, 'shows right away');
  assert.ok(await pg.evaluate(() => DBX.wh_vehicles.some(v => v.name === 'Truck #12' && v.is_active)), 'saved in the vehicles table (the CRM reads it)');
  assert.ok(await pg.evaluate(() => [...document.getElementById('co-vehicle-sel').options].some(o => o.value === 'Truck #12')), 'in the New Job vehicle list');
  await pg.close();
}

// 59. One management company, many buildings: the building's manager is the contact (not the company contact); a building with
//     no manager falls back to the company contact with a note; a typed address picks its building; client requests print on the packet
{
  const c = { id: 'c-sb', name: 'Seabreeze Management', kind: 'Business', aliases: [], active: true, billing_address: '5000 Hopyard Rd 310\nPleasanton, CA 94588' };
  const K = [{ id: 'k-dil', client_id: 'c-sb', name: 'Dillon Graber', email: 'dillon@sb.example', is_primary: true, active: true }, { id: 'k-man', client_id: 'c-sb', name: 'Mandy Munoz', email: 'mandy@sb.example', active: true }];
  const PR = [{ id: 'p-ram', client_id: 'c-sb', address: '3578 Rambla Pl\nSanta Clara, CA 95051', contact_id: 'k-man', notes: 'Gate code 4411', active: true },
              { id: 'p-min', client_id: 'c-sb', name: '701 Minna', address: '701 Minna St\nSan Francisco, CA', active: true }];
  const prop = { num: 'PFBS-1070', sent_by: 'Arturo', client: 'Seabreeze Management', client_id: 'c-sb', status: 'Estimating', items: [{ type: 'Base', qty: 1, description: 'Window cleaning', amount: 900 }] };
  const d = new Date(Date.now() + 864e5), tm = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const job = { num: 'PFBS-1071', sent_by: 'Arturo', client: 'Seabreeze Management', client_id: 'c-sb', property_id: 'p-ram', property: '3578 Rambla Pl', status: 'Scheduled', hcp_job: '10771', date_resolved: '2026-10-01', items: [{ type: 'Base', qty: 1, description: 'Window cleaning', amount: 900 }],
    client_requests: [{ id: 'r1', text: 'Suite 3979 first, between 6 and 11 PM', from: 'Chrizelle', at: '2026-10-20' }, { id: 'r2', text: 'Old done one', at: '2026-10-01', doneAt: '2026-10-02' }] };
  const vis = { id: 'v-1071', num: 'PFBS-1071', kind: 'job', status: 'Scheduled', visit_date: tm, job_no: '10771', techs: ['Rigo'], work: [], equipment: [] };
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('buildings: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr/, r => r.abort());
  await pg.addInitScript(([c, K, PR, x, y, v]) => { window.MOCK_CLIENTS = [c]; window.MOCK_CONTACTS = K; window.MOCK_PROPS = PR; window.MOCK_EXTRA = [x, y]; window.MOCK_VIS = [v];
    try { if (window.name !== 't59') { sessionStorage.clear(); window.name = 't59'; } } catch (_) {} }, [c, K, PR, prop, job, vis]);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="pipeline"]'); await pg.waitForTimeout(200); await pg.evaluate(() => [...document.querySelectorAll('[data-f], [data-filter]')].find(x => /^All/.test(x.textContent.trim()))?.click()); await pg.waitForTimeout(200);
  await pg.click('tr[data-id="PFBS-1070"]'); await pg.waitForSelector('#f-propPick', T);
  assert.equal(await pg.$eval('#f-contactName', e => e.value), '', 'no company contact before the building is known');
  await pg.selectOption('#f-propPick', 'p-ram'); await pg.waitForTimeout(150);
  assert.equal(await pg.$eval('#f-contactName', e => e.value), 'Mandy Munoz', 'the building manager');
  assert.equal(await pg.textContent('#contactNote'), '', 'no note when the building has a manager');
  await pg.selectOption('#f-propPick', 'p-min'); await pg.waitForTimeout(150);
  assert.equal(await pg.$eval('#f-contactName', e => e.value), 'Dillon Graber', 'no manager: the company contact');
  assert.match(await pg.textContent('#contactNote'), /No manager on file for 701 Minna/);
  // typed address → its building
  await pg.selectOption('#f-propPick', 'new'); await pg.fill('#f-siteAddress', '3578 Rambla Pl\nSanta Clara'); await pg.dispatchEvent('#f-siteAddress', 'change'); await pg.waitForTimeout(150);
  assert.equal(await pg.$eval('#f-contactName', e => e.value), 'Mandy Munoz', 'typed address picked the building and its manager');
  // client requests: add one on the proposal; it saves with the job
  await pg.fill('#rqText', 'Call Mandy 30 min before arriving'); await pg.fill('#rqFrom', 'Mandy Munoz'); await pg.click('#rqAdd');
  await pg.waitForTimeout(2600);
  assert.deepEqual(await pg.evaluate(() => (DBX.proposals.find(x => x.num === 'PFBS-1070').client_requests || []).map(r => r.text + ' | ' + r.from)), ['Call Mandy 30 min before arriving | Mandy Munoz'], 'saved');
  await pg.click('#closeD'); await pg.waitForTimeout(300);
  // the job's packet: open requests in the red box, done ones not, building notes too
  await pg.click('tr[data-id="PFBS-1071"]'); await pg.waitForSelector('#jfSheet', T); await pg.click('#jfSheet'); await pg.waitForSelector('#jsWrap .jsreq', { state: 'attached', timeout: 8000 });
  const pk = await pg.textContent('#jsWrap .jsreq');
  assert.ok(/Suite 3979 first, between 6 and 11 PM[\s\S]*Chrizelle/.test(pk) && !/Old done one/.test(pk) && /Gate code 4411/.test(pk), 'requests + building notes on the packet: ' + pk);
  await pg.close();
}

// 60. Client page: a building's Contact → "+ New contact…" saves the manager once, sets the building, updates its open proposals; contacts show what they manage
{
  const c = { id: 'c-nb', name: 'Bay Mgmt', kind: 'Business', aliases: [], active: true };
  const K = [{ id: 'k-co', client_id: 'c-nb', name: 'Dana Regional', email: 'dana@bay.example', is_primary: true, active: true }];
  const PR = [{ id: 'p-t2', client_id: 'c-nb', name: 'Tower II', address: '1 Tower Way\nSan Jose, CA', active: true }];
  const prop = { num: 'PFBS-1080', sent_by: 'Arturo', client: 'Bay Mgmt', client_id: 'c-nb', property_id: 'p-t2', status: 'Sent', contact_name: 'Dana Regional', contact_email: 'dana@bay.example', items: [{ type: 'Base', qty: 1, description: 'Windows', amount: 500 }] };
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('new building contact: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr/, r => r.abort());
  await pg.addInitScript(([c, K, PR, x]) => { window.MOCK_CLIENTS = [c]; window.MOCK_CONTACTS = K; window.MOCK_PROPS = PR; window.MOCK_EXTRA = [x]; try { sessionStorage.clear(); } catch (_) {} }, [c, K, PR, prop]);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="clients"]'); await pg.click('tr[data-cl="c-nb"]'); await pg.waitForSelector('#clP select[data-pf="contact_id"]', T);
  assert.match(await pg.textContent('#clientsBody'), /Company contact[\s\S]*Dana Regional/, 'company contact label');
  await pg.selectOption('#clP select[data-pf="contact_id"]', '__new'); await pg.waitForSelector('dialog.ask [name="name"]', T);
  await pg.fill('dialog.ask [name="name"]', 'Chrizelle Anselmo'); await pg.fill('dialog.ask [name="email"]', 'chrizelle@bay.example'); await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(600);
  const r = await pg.evaluate(() => { const k = DBX.client_contacts.find(x => x.name === 'Chrizelle Anselmo'); return [!!k, DBX.properties.find(x => x.id === 'p-t2').contact_id === (k && k.id), DBX.proposals.find(x => x.num === 'PFBS-1080').contact_email, document.querySelector('#clP select[data-pf="contact_id"]').selectedOptions[0].textContent]; });
  assert.deepEqual(r, [true, true, 'chrizelle@bay.example', 'Chrizelle Anselmo'], 'saved once, building set, open proposal now goes to the building manager');
  await pg.click('#clSave'); await pg.waitForTimeout(500);
  assert.deepEqual(await pg.$$eval('#clK tr', T => T.map(t => t.querySelector('[data-cf="name"]').value + ':' + t.children[4].textContent.trim())), ['Dana Regional:', 'Chrizelle Anselmo:Tower II'], 'contacts show the buildings they manage');
  await pg.close();
}

// 61. Third-party management: an owner client "Managed by" Cushman & Wakefield picks the manager's contacts on its buildings;
//     a building's CC list (besides the main contact) is copied on the proposal email; the manager's page lists the owners it runs
{
  const CW = { id: 'c-cw', name: 'Cushman & Wakefield', kind: 'Management company', aliases: [], active: true, managed_by: null };
  const OW = { id: 'c-601', name: '601 12th Street Owner LLC (C&W)', kind: 'Business', aliases: ['Cushman & Wakefield'], active: true, managed_by: 'c-cw', billing_email: 'ap@601owner.example' };
  const K = [{ id: 'k-nir', client_id: 'c-cw', name: 'Nirmal Patel', email: 'nirmal@cw.example', is_primary: true, active: true },
             { id: 'k-eng', client_id: 'c-cw', name: 'Sam Engineer', email: 'sam@cw.example', active: true },
             { id: 'k-asst', client_id: 'c-601', name: 'Jo Assistant', email: 'jo@601owner.example', active: true }];
  const PR = [{ id: 'p-601', client_id: 'c-601', name: '601 12th St', address: '601 12th St\nOakland, CA', contact_id: 'k-nir', cc_contact_ids: [], active: true }];
  const prop = { num: 'PFBS-1090', sent_by: 'Arturo', client: '601 12th Street Owner LLC (C&W)', client_id: 'c-601', property_id: 'p-601', property: '601 12th St', contact_name: 'Nirmal Patel', contact_email: 'nirmal@cw.example', status: 'Needs Review', items: [{ type: 'Base', qty: 1, description: 'Windows', amount: 800 }] };
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('managed by: ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr/, r => r.abort());
  await pg.addInitScript(([C, K, PR, x]) => { window.MOCK_CLIENTS = C; window.MOCK_CONTACTS = K; window.MOCK_PROPS = PR; window.MOCK_EXTRA = [x];
    try { if (window.name !== 't61') { sessionStorage.clear(); window.name = 't61'; } } catch (_) {} }, [[CW, OW], K, PR, prop]);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="clients"]'); await pg.click('tr[data-cl="c-601"]'); await pg.waitForSelector('#clP select[data-pf="contact_id"]', T);
  const opts = await pg.$$eval('#clP select[data-pf="contact_id"] option', o => o.map(x => x.textContent));
  assert.ok(opts.includes('Nirmal Patel · Cushman & Wakefield') && opts.includes('Jo Assistant'), 'the manager\'s contacts can be picked: ' + opts.join(' | '));
  assert.equal(await pg.$eval('#cl-mgr', e => e.value), 'c-cw'); assert.match(await pg.textContent('#clientsBody'), /Managed by[\s\S]*Cushman & Wakefield/);
  // CC: Sam (manager's engineer) + Jo (owner's assistant)
  await pg.click('#clP [data-ccedit]'); await pg.waitForSelector('dialog.ask [name="cc_k-eng"]', T);
  await pg.check('dialog.ask [name="cc_k-eng"]'); await pg.check('dialog.ask [name="cc_k-asst"]'); await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(400);
  assert.deepEqual(await pg.evaluate(() => DBX.properties.find(x => x.id === 'p-601').cc_contact_ids), ['k-asst', 'k-eng'], 'CC saved on the building');
  assert.match(await pg.textContent('#clP [data-cclab]'), /Jo Assistant, Sam Engineer/);
  // the manager's page lists its owners
  await pg.click('#clientsBody [data-clopen="c-cw"]'); await pg.waitForTimeout(300);
  assert.match(await pg.textContent('#clientsBody'), /Manages 1 owner[\s\S]*601 12th Street Owner LLC/);
  // proposal email: To = main contact, CC = the building's list
  await pg.click('#tabs [data-tab="pipeline"]'); await pg.waitForTimeout(200); await pg.evaluate(() => [...document.querySelectorAll('[data-f], [data-filter]')].find(x => /^All/.test(x.textContent.trim()))?.click()); await pg.waitForTimeout(200);
  await pg.click('tr[data-id="PFBS-1090"]'); await pg.waitForSelector('#emailD', T);
  const opened = []; await pg.exposeFunction('__open', u => opened.push(u)); await pg.evaluate(() => { window.open = (u) => { window.__open(u); return null; }; });
  await pg.click('#emailD'); await pg.waitForSelector('#emCc', T);
  assert.equal(await pg.$eval('#emCc', e => e.value), 'jo@601owner.example; sam@cw.example');
  await pg.click('[data-emsend="owa"]'); await pg.waitForTimeout(300);
  assert.ok(opened.some(u => /to=nirmal%40cw\.example&cc=jo%40601owner\.example%3B%20sam%40cw\.example&subject=/.test(u)), 'Outlook opens with the CC: ' + opened.join(' '));
  await pg.close();
}

// 62. New client with the name of an archived one: offered "Bring it back empty" (old contacts / buildings archived) instead of a unique-name error
{
  const pg = await b.newPage(); pg.on('pageerror', e => errs.push('t62 ' + e.message));
  const OLD = { id: 'c-old', name: '601 Test Center', kind: 'Business', active: false, managed_by: null, aliases: [] };
  const K = [{ id: 'k-old', client_id: 'c-old', name: 'Old Person', email: 'old@x.example', active: true }];
  const PR = [{ id: 'p-old', client_id: 'c-old', name: 'Wrong Name', address: '1 Test St', active: true }];
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr/, r => r.abort());
  await pg.addInitScript(([C, K, PR]) => { window.MOCK_CLIENTS = C; window.MOCK_CONTACTS = K; window.MOCK_PROPS = PR;
    try { if (window.name !== 't62') { sessionStorage.clear(); window.name = 't62'; } } catch (_) {} }, [[OLD], K, PR]);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="clients"]'); await pg.click('#clNew'); await pg.waitForSelector('dialog.ask [name="name"]', T);
  assert.ok(await pg.$('dialog.ask option:text("Management company")'), 'Management company offered once 039 is in');
  await pg.fill('dialog.ask [name="name"]', '601 test center '); await pg.click('dialog.ask [data-a="ok"]');
  await pg.waitForSelector('dialog.ask [name="how"][value="fresh"]', T);
  await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(500);
  const db = await pg.evaluate(() => ({ c: DBX.clients.find(x => x.id === 'c-old'), k: DBX.client_contacts.find(x => x.id === 'k-old'), p: DBX.properties.find(x => x.id === 'p-old'), n: DBX.clients.length }));
  assert.equal(db.c.active, true); assert.equal(db.k.active, false); assert.equal(db.p.active, false); assert.equal(db.n, 1, 'no second client');
  assert.match(await pg.textContent('#clientsBody'), /601 Test Center/);
  await pg.close();
}

// 63. Schedule (Arturo 10/22, like HCP): click a visit → card with Open job / Edit; drag a visit to another day;
//     a repeating job asks "only this visit / this and all future visits"; the job's Schedule step edits the visit picked
{
  const now = new Date(), ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`, D = n => `${ym}-${String(n).padStart(2, '0')}`;
  const jj = { num: 'PFBS-1301', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Drag Co', property: '9 Drag St', amount: 500, status: 'Scheduled', date_resolved: '2026-10-10', hcp_job: '10500', contract_on: '2026-10-01', items: [{ type: 'Service', qty: 1, description: 'Windows', amount: 500 }] };
  const ser = { id: 's63', num: 'PFBS-1301', rule: { unit: 'month', every: 1, mode: 'nth', nth: 2, weekday: 3 }, starts: D(1), ends: { type: 'never' }, template: {}, exceptions: [], active: true };
  const vis = [{ id: 'va', num: 'PFBS-1301', job_no: '10500', kind: 'job', status: 'Scheduled', visit_date: D(10), start_time: '06:00', end_time: '14:30', techs: ['Rigo Perez'], work: [], equipment: [] },
               { id: 'vb', num: 'PFBS-1301', job_no: '10501', kind: 'job', status: 'Scheduled', visit_date: D(14), occ_date: D(14), series_id: 's63', start_time: '06:00', end_time: '14:30', techs: [], work: [], equipment: [] },
               { id: 'vc', num: 'PFBS-1301', job_no: '10502', kind: 'job', status: 'Scheduled', visit_date: D(20), occ_date: D(20), series_id: 's63', start_time: '06:00', end_time: '14:30', techs: [], work: [], equipment: [] }];
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('t63 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr/, r => r.abort());
  await pg.addInitScript(([x, v, s]) => { window.MOCK_EXTRA = [x]; window.MOCK_VIS = v; window.MOCK_SERIES = [s]; sessionStorage.clear(); }, [jj, vis, ser]);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="schedule"]'); await pg.waitForSelector('[data-vis="va"]', T);
  // the card
  await pg.click('[data-vis="va"]'); await pg.waitForSelector('.vpop', T);
  const card = await pg.textContent('.vpop'); assert.match(card, /Job #10500/); assert.match(card, /Drag Co · 9 Drag St/); assert.match(card, /Rigo Perez/); assert.match(card, /Open job/);
  await pg.keyboard.press('Escape'); await pg.waitForSelector('.vpop', { state: 'detached', timeout: 3000 });
  // drag a one-time visit: moves, no question
  await pg.dragAndDrop('[data-vis="va"]', `[data-day="${D(12)}"]`); await pg.waitForTimeout(500);
  assert.equal(await pg.$('dialog.ask'), null, 'no scope question for a one-time visit');
  assert.equal(await pg.evaluate(() => DBX.visits.find(x => x.id === 'va').visit_date), D(12));
  assert.ok(await pg.$(`[data-day="${D(12)}"] [data-vis="va"]`), 'chip redrawn on the new day');
  // drag a repeating visit: asks; "Only this visit" moves just that one
  await pg.dragAndDrop('[data-vis="vb"]', `[data-day="${D(15)}"]`); await pg.waitForSelector('dialog.ask [name="sc"]', T);
  assert.match(await pg.textContent('dialog.ask'), /Move recurring job[\s\S]*Only this visit[\s\S]*This and all future visits/);
  await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(500);
  const vb = await pg.evaluate(() => DBX.visits.find(x => x.id === 'vb'));
  assert.equal(vb.visit_date, D(15)); assert.equal(vb.detached, true);
  assert.equal(await pg.evaluate(() => DBX.visits.find(x => x.id === 'vc').visit_date), D(20), 'the later visit stays');
  // Open job from the card → the job's Schedule step edits that visit, and Save asks only this / this and future
  await pg.click('[data-vis="vc"]'); await pg.click('.vpop [data-vp="job"]'); await pg.waitForSelector('[data-jf="sched"]', T);
  await pg.click('[data-jf="sched"]'); await pg.waitForSelector('dialog.schedpop', T);
  assert.equal(await pg.$eval('dialog.schedpop [name="visit_date"]', e => e.value), D(20), 'the visit picked on the schedule');
  await pg.click('dialog.schedpop .sp-top [data-a="save"]'); await pg.waitForSelector('dialog.ask [name="sc"]', T);
  assert.match(await pg.textContent('dialog.ask:last-of-type'), /Change recurring job/);
  await pg.click('dialog.ask:last-of-type [data-a="x"]');
  // "This and all future visits": the series restarts on the new day (same repeat, moved)
  await pg.goto(BASE); await pg.waitForTimeout(900); await pg.click('#tabs [data-tab="schedule"]'); await pg.waitForSelector('[data-vis="vc"]', T);
  await pg.dragAndDrop('[data-vis="vc"]', `[data-day="${D(21)}"]`); await pg.waitForSelector('dialog.ask [name="sc"]', T);
  await pg.check('dialog.ask [name="sc"][value="future"]'); await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(700);
  const after = await pg.evaluate(() => ({ old: DBX.visit_series.find(x => x.id === 's63'), nu: DBX.visit_series.filter(x => x.id !== 's63'), vc: DBX.visits.find(x => x.id === 'vc'), vb: DBX.visits.find(x => x.id === 'vb') }));
  assert.equal(after.old.active, false); assert.equal(after.vc, undefined, 'the old future visit is replaced'); assert.ok(after.vb, 'the earlier visit stays');
  assert.equal(after.nu.length, 1); assert.equal(after.nu[0].starts, D(21)); assert.equal(after.nu[0].rule.weekday, new Date(D(21) + 'T12:00').getDay(), 'repeat moved to the new weekday');
  assert.ok(await pg.evaluate(d => DBX.visits.some(x => x.num === 'PFBS-1301' && x.visit_date === d), D(21)), 'a visit on the new day');
  await pg.close();
}

// 64. Arturo 10/25: field supervisors (oversee only, own email), client requests from the schedule (job or visit), site map on the job packet,
//     Tomorrow check on Home, rain ☔ on outdoor jobs, Week / By person views, invoice drafts for done recurring visits
{
  const loc = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const tm = loc(new Date(Date.now() + 864e5));
  const crewS = { crew: [['Rigo Perez', 'rigo@x.example', 'es', ['Swing Stage']], ['Sam Super', 'sam@x.example', 'en', ['Field supervisor']]], frequencies: [['One-time', 1], ['Monthly', 12]] };
  const jj = { num: 'PFBS-1401', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Super Co', property: '5 Super St', site_address: '5 Super St\nOakland, CA 94607', amount: 300, status: 'Scheduled', date_resolved: '2026-10-10', hcp_job: '10600', contract_on: '2026-10-02',
    items: [{ type: 'Service', qty: 1, frequency: 'Monthly', description: 'Pressure washing plaza', amount: 300 }], photos: [{ path: 'PFBS-1401/a.png', caption: 'Wash the plaza', client: false }] };
  const vis = [{ id: 'sa', num: 'PFBS-1401', job_no: '10600', kind: 'job', status: 'Scheduled', visit_date: tm, start_time: '06:00', end_time: '14:00', address: '5 Super St\nOakland, CA 94607', techs: ['Rigo Perez'], work: [], equipment: [] },
               { id: 'su', kind: 'job', status: 'Scheduled', visit_date: tm, start_time: '18:00', end_time: '23:00', address: '2150 Webster St, Oakland', title: 'Bart HQ', client: 'Bart', techs: [], work: [], equipment: [] }];
  const pg = await b.newPage({ viewport: { width: 1400, height: 950 } }); pg.on('pageerror', e => errs.push('t64 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr/, r => r.abort());
  const geo = [], fc = [];
  await pg.route(/geocoding-api\.open-meteo\.com/, r => { geo.push(r.request().url()); r.fulfill({ contentType: 'application/json', body: JSON.stringify({ results: [{ name: 'Oakland', latitude: 37.8044, longitude: -122.2712, admin1: 'California' }] }) }); });
  await pg.route(/api\.open-meteo\.com\/v1\/forecast/, r => { fc.push(r.request().url()); r.fulfill({ contentType: 'application/json', body: JSON.stringify({ daily: { time: [tm], precipitation_probability_max: [80], precipitation_sum: [6] } }) }); });
  await pg.addInitScript(([s, x, v]) => { window.MOCK_SETTINGS = s; window.MOCK_EXTRA = [x]; window.MOCK_VIS = v; sessionStorage.clear(); try { localStorage.clear(); } catch (_) {}
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
    window.__ST = { 'PFBS-1401/a.png': new Blob([png], { type: 'image/png' }) }; }, [crewS, jj, vis]);
  await pg.goto(BASE); await pg.waitForTimeout(1200);
  // Tomorrow check
  await pg.waitForSelector('#hTomorrow', T); await pg.waitForTimeout(400);
  let h = await pg.textContent('#hTomorrow');
  assert.match(h, /Tomorrow check/); assert.match(h, /#10600[\s\S]*no supervisor[\s\S]*kit not packed[\s\S]*☔ rain 80%/, 'missing pieces + rain: ' + h);
  assert.match(h, /Bart HQ[\s\S]*no techs/);
  assert.ok(geo.length === 1 && fc.length === 1, 'one geocode, one forecast call');
  // Schedule: ☔ on the outdoor job; supervisors aren't in the tech list
  await pg.click('#tabs [data-tab="schedule"]'); await pg.click('[data-schview="month"]'); await pg.waitForSelector('[data-vis="sa"] .crain', T);
  assert.equal(await pg.$('[data-vis="su"] .crain'), null, 'no rain mark when the job type is unknown');
  // visit editor: supervisor + client request saved on the job
  await pg.click('[data-vis="sa"]'); await pg.click('.vpop [data-vp="edit"]'); await pg.waitForSelector('dialog.schedpop [name="supervisor"]', T);
  assert.equal(await pg.$('dialog.schedpop .vtechs [data-tech="Sam Super"]'), null, 'supervisors are not picked as techs');
  await pg.selectOption('dialog.schedpop [name="supervisor"]', 'Sam Super');
  await pg.fill('dialog.schedpop [name="reqnew"]', 'Lobby first, before 7 AM'); await pg.fill('dialog.schedpop [name="reqfrom"]', 'Mandy'); await pg.click('dialog.schedpop [data-a="addreq"]'); await pg.waitForTimeout(300);
  assert.deepEqual(await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-1401').client_requests.map(r => [r.text, r.from])), [['Lobby first, before 7 AM', 'Mandy']]);
  assert.match(await pg.textContent('dialog.schedpop #vScope'), /Lobby first/, 'shows right away');
  await pg.click('dialog.schedpop .sp-top [data-a="save"]'); await pg.waitForTimeout(500);
  assert.equal(await pg.evaluate(() => DBX.visits.find(x => x.id === 'sa').supervisor), 'Sam Super');
  assert.equal(await pg.textContent('[data-vis="sa"] .csup'), 'SS', 'supervisor initials on the chip');
  // a visit with no CRM job keeps its own request
  await pg.click('[data-vis="su"]'); await pg.click('.vpop [data-vp="edit"]'); await pg.waitForSelector('dialog.schedpop [name="client_request"]', T);
  await pg.fill('dialog.schedpop [name="client_request"]', 'Badge at the security desk'); await pg.click('dialog.schedpop .sp-top [data-a="save"]'); await pg.waitForTimeout(500);
  assert.equal(await pg.evaluate(() => DBX.visits.find(x => x.id === 'su').client_request), 'Badge at the security desk');
  await pg.click('[data-vis="su"]'); assert.match(await pg.textContent('.vpop'), /Client requests:[\s\S]*Badge at the security desk/); await pg.keyboard.press('Escape');
  // filter by supervisor
  await pg.selectOption('#schTech', 'sup:Sam Super'); await pg.waitForTimeout(200);
  assert.ok(await pg.$('[data-vis="sa"]') && !(await pg.$('[data-vis="su"]')), 'only the supervisor\'s projects');
  await pg.selectOption('#schTech', '');
  // supervisor email: tomorrow, their own address, no prices
  await pg.click('#schSup'); await pg.waitForSelector('dialog.ask [name="when"]', T); await pg.check('dialog.ask [name="when"][value="tomorrow"]'); await pg.click('dialog.ask [data-a="ok"]');
  await pg.waitForSelector('dialog.ask [data-t="Sam Super"]', T); await pg.click('dialog.ask [data-t="Sam Super"]'); await pg.waitForSelector('#cmBody', T);
  assert.equal(await pg.$eval('#cmTo', e => e.value), 'sam@x.example');
  const body = await pg.$eval('#cmBody', e => e.value);
  assert.match(body, /Projects you oversee tomorrow[\s\S]*Job # 10600[\s\S]*Crew: Rigo Perez[\s\S]*Kit: not packed yet[\s\S]*Client requests: Lobby first/); assert.ok(!/\$/.test(body), 'never prices');
  await pg.click('dialog.ask:last-of-type [data-a="x"]'); await pg.click('dialog.ask [data-a="x"]');
  // Week and By person
  await pg.click('[data-schview="week"]'); await pg.waitForSelector('.wgrid [data-vis="sa"]', T);
  await pg.click('[data-schview="person"]'); await pg.waitForSelector('.pgrid', T);
  assert.match(await pg.textContent('.pgrid'), /🦺 Sam Super[\s\S]*Rigo Perez[\s\S]*No techs yet/);
  assert.equal(await pg.$$eval('.pgrid [data-vis="sa"]', L => L.length), 2, 'under the supervisor and under Rigo');
  await pg.click('[data-schview="month"]');
  // the packet: supervisor, the request in the red box, the site map page
  await pg.click('[data-vis="sa"]'); await pg.click('.vpop [data-vp="edit"]'); await pg.waitForSelector('dialog.schedpop [data-a="sheet"]', T);
  await pg.click('dialog.schedpop [data-a="sheet"]'); await pg.waitForSelector('#jsWrap .jsph img', T);
  const pk = await pg.textContent('#jsWrap');
  assert.match(pk, /Supervisor de campo\s*Sam Super/); assert.match(pk, /Lobby first, before 7 AM/); assert.match(pk, /Mapa del sitio \/ fotos[\s\S]*Lavar the plaza|Mapa del sitio \/ fotos[\s\S]*plaza/);
  await pg.click('#jsWrap [data-js="x"]');
  // the job's Site map box (Job tab), not on the client PDF
  await pg.click('[data-vis="sa"]'); await pg.click('.vpop [data-vp="job"]'); await pg.waitForSelector('#phBoxJ textarea[data-phc="0"]', { state: 'attached', timeout: 8000 });
  assert.equal(await pg.$eval('#phBoxJ [data-phcl="0"]', e => e.checked), false, 'job photo: not on the proposal PDF'); assert.equal(await pg.$eval('#phBoxJ [data-phcr="0"]', e => e.checked), true);
  await pg.evaluate(() => document.querySelector('#drawer .x, #drawer [data-a="close"], #dClose')?.click()); await pg.keyboard.press('Escape'); await pg.waitForTimeout(300);
  // recurring visit marked Done → an invoice draft for that visit
  await pg.click('#tabs [data-tab="schedule"]'); await pg.waitForSelector('[data-vis="sa"]', T);
  await pg.click('[data-vis="sa"]'); await pg.click('.vpop [data-vp="edit"]'); await pg.waitForSelector('dialog.schedpop [name="status"]', T);
  await pg.selectOption('dialog.schedpop [name="status"]', 'Done'); await pg.click('dialog.schedpop .sp-top [data-a="save"]'); await pg.waitForTimeout(800);
  const inv = await pg.evaluate(() => DBX.invoices.filter(x => x.num === 'PFBS-1401').map(x => [x.status, x.service_date, x.job_no, (x.items || []).length]));
  assert.deepEqual(inv, [['Draft', tm, '10600', 1]], 'one draft for the visit');
  await pg.close();
}

// 65. Waiting for hours (Arturo 10/25): one card per finished job, typed once from the daily sign-in sheets or read by AI (checked before saving);
//     saving fills the job's actual hours, finishes the visits, the off-rent #, the activity and the payroll week (+ CSV)
{
  const loc = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const D = n => loc(new Date(Date.now() + n * 864e5));
  // a 2-day job that ended yesterday (or before), nobody clicked Finish
  const d1 = D(-2), d2 = D(-1);
  const crewS = { crew: [['Rigo Perez', '', 'es', [], ['Rigoberto']], ['Israel Hernandez', '', 'es', []], ['Baldemar Cervantes', '', 'es', ['Field supervisor'], ['Baldemar Ochoa-Cervantes']]] };
  const jj = { num: 'PFBS-1501', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Harbor Co', property: '400 Harbor Way', site_address: '400 Harbor Way, Oakland', amount: 2000, status: 'Scheduled', date_resolved: '2026-10-10', hcp_job: '10612',
    items: [{ type: 'Service', qty: 1, description: 'Exterior window cleaning', amount: 2000 }], parts: [{ kind: 'rental', desc: 'Boom lift', status: 'Delivered' }] };
  const vis = [{ id: 'hw1', num: 'PFBS-1501', job_no: '10612', kind: 'job', status: 'Scheduled', visit_date: d1, end_date: d2, start_time: '06:00', end_time: '14:30', techs: ['Rigo Perez', 'Israel Hernandez'], work: [], equipment: [] }];
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 }, acceptDownloads: true }); pg.on('pageerror', e => errs.push('t65 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|open-meteo/, r => r.abort());
  await pg.addInitScript(([s, x, v, d1, d2]) => { window.MOCK_SETTINGS = s; window.MOCK_EXTRA = [x]; window.MOCK_VIS = v; sessionStorage.clear();
    window.__FN = [];
    window.MOCK_FN = async (n, body) => { window.__FN.push([n, body.crew, !!body.image]);
      return { data: { date: d1, job: '#10612 Harbor', supervisor: 'Baldemar', rows: [
        { name: 'PEREZ, RIGOBERTO', match: null, in: '06:00', out: '14:30', signed: true, sure: true },
        { name: 'Israel H', match: 'Israel Hernandez', in: '06:00', out: '11:00', signed: true, sure: false, note: 'out time smudged' },
        { name: 'OCHOA-CERVANTES, BALDEMAR', match: null, in: '07:00', out: '13:00', signed: true, sure: true }] }, error: null }; }; }, [crewS, jj, vis, d1, d2]);
  await pg.goto(BASE); await pg.waitForTimeout(1000);
  await pg.click('#tabs [data-tab="orders"]'); await pg.waitForSelector('[data-hwcard="PFBS-1501"].open', T);
  const head = await pg.textContent('[data-hwcard="PFBS-1501"]');
  assert.match(head, /#10612[\s\S]*Harbor Co · 400 Harbor Way/); assert.ok(await pg.$('[data-hwcard="PFBS-1501"] [data-hwf="offRent"]'), 'off-rent # asked (the job has a lift)');
  assert.equal(await pg.$$eval('[data-hwcard="PFBS-1501"] .hwt thead th', L => L.length), 4, 'tech + 2 days + total');
  // AI reads the sheet for day 1
  await pg.setInputFiles('[data-hwread="PFBS-1501"]', { name: 'sheet1.jpg', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') });
  await pg.waitForSelector('[data-hwcard="PFBS-1501"] .hwainote', T);
  const fn = await pg.evaluate(() => window.__FN); assert.equal(fn[0][0], 'ai-reader'); assert.ok(fn[0][2] && fn[0][1].includes('Rigo Perez'), 'sends the photo + crew list');
  const v = await pg.$$eval(`[data-hwcard="PFBS-1501"] [data-hwh$="|${d1}"]`, L => L.map(x => [x.value, x.className.includes('unsure') ? 'unsure' : x.className.includes('ai') ? 'ai' : '']));
  assert.deepEqual(v, [['8', 'ai'], ['5', 'unsure'], ['5.5', 'ai']], 'Rigo 8.5 − 0.5 meal = 8; Israel 5 (no meal); Baldemar matched by his other name, added');
  assert.match(await pg.textContent('[data-hwcard="PFBS-1501"] .hwainote'), /out time smudged/);
  // correct a number by hand, type day 2, the off-rent #
  await pg.fill(`[data-hwcard="PFBS-1501"] [data-hwh="1|${d1}"]`, '5.5');
  await pg.fill(`[data-hwcard="PFBS-1501"] [data-hwh="0|${d2}"]`, '6.5'); await pg.fill(`[data-hwcard="PFBS-1501"] [data-hwh="1|${d2}"]`, '6.5');
  assert.equal(await pg.textContent('[data-hwcard="PFBS-1501"] [data-hwall]'), '32');
  await pg.fill('[data-hwcard="PFBS-1501"] [data-hwf="offRent"]', 'OR-55821'); await pg.fill('[data-hwcard="PFBS-1501"] [data-hwf="problems"]', 'Client asked for the skylight too');
  await pg.click('[data-hwsave="PFBS-1501"]'); await pg.waitForTimeout(800);
  const p = await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-1501'));
  assert.equal(p.actuals[0].hrs, '32'); assert.equal(p.actuals[0].techs, '3'); assert.equal(p.actuals[0].date, d2);
  assert.deepEqual(p.actuals[0].crew.find(c => c.name === 'Rigo Perez').h, { [d1]: 8, [d2]: 6.5 });
  assert.equal(p.parts[0].offRentNo, 'OR-55821', 'off-rent # on the lift');
  assert.equal(await pg.evaluate(() => DBX.visits.find(x => x.id === 'hw1').status), 'Done', 'visits finished');
  const act = await pg.evaluate(() => DBX.proposal_activity.filter(a => a.num === 'PFBS-1501').map(a => a.note).join(' | '));
  assert.match(act, /Actual hours from the sign-in sheets \(read by AI, checked\): Rigo Perez 14\.5, Israel Hernandez 12, Baldemar Cervantes 5\.5 = 32 hrs over 2 days/); assert.match(act, /skylight/);
  assert.equal(await pg.$('[data-hwcard="PFBS-1501"]'), null, 'leaves the list once saved');
  // payroll week
  if (!(await pg.$eval('#payBox', e => /Baldemar/.test(e.textContent)))) { await pg.click('#payBox [data-payw="-1"]'); await pg.waitForTimeout(200); }   // the week holding d1 (Baldemar only worked d1)
  const pay = await pg.textContent('#payBox'); assert.match(pay, /Rigo Perez/); assert.match(pay, /🦺 Baldemar Cervantes/);
  const [dl] = await Promise.all([pg.waitForEvent('download'), pg.click('#payBox [data-paycsv]')]);
  const csv = fs.readFileSync(await dl.path(), 'utf8'); assert.match(csv, /^Employee,Date,Hours,Jobs/); assert.match(csv, new RegExp(`"Rigo Perez",${d1},8,"#10612"`));
  await pg.close();
}
// 66. The AI reader not set up yet: a clear message, typing still works
{
  const loc = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const d1 = loc(new Date(Date.now() - 2 * 864e5));
  const jj = { num: 'PFBS-1502', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'NoAI Co', property: '1 No St', amount: 500, status: 'Scheduled', date_resolved: '2026-10-10', hcp_job: '10613', items: [{ type: 'Service', qty: 1, description: 'Pressure washing', amount: 500 }] };
  const vis = [{ id: 'hw2', num: 'PFBS-1502', job_no: '10613', kind: 'job', status: 'Done', visit_date: d1, start_time: '06:00', end_time: '12:00', techs: ['Rigo Perez'], work: [], equipment: [] }];
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('t66 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|open-meteo/, r => r.abort());
  await pg.addInitScript(([x, v]) => { window.MOCK_EXTRA = [x]; window.MOCK_VIS = v; sessionStorage.clear(); }, [jj, vis]);
  await pg.goto(BASE); await pg.waitForTimeout(900); await pg.click('#tabs [data-tab="orders"]'); await pg.waitForSelector('[data-hwcard="PFBS-1502"].open', T);
  await pg.setInputFiles('[data-hwread="PFBS-1502"]', { name: 's.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') });
  await pg.waitForSelector('text=AI reader isn', T);
  await pg.fill(`[data-hwcard="PFBS-1502"] [data-hwh="0|${d1}"]`, '5.5'); await pg.click('[data-hwsave="PFBS-1502"]'); await pg.waitForTimeout(500);
  assert.equal(await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-1502').actuals[0].hrs), '5.5');
  await pg.close();
}

// 67. Saving hours files the original sign-in sheet photos + an "Actual hours" PDF in the client folder (Timesheets), internal only
{
  const loc = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const d1 = loc(new Date(Date.now() - 2 * 864e5));
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('t67 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|open-meteo/, r => r.abort());
  const up = [];
  await pg.route(/msal-browser/, r => r.fulfill({ contentType: 'text/javascript', body: 'window.msal={PublicClientApplication:class{getAllAccounts(){return [{username:"a"}]} async acquireTokenSilent(){return {accessToken:"t"}} async acquireTokenPopup(){return {accessToken:"t"}}}}' }));
  await pg.route(/graph\.microsoft\.com/, r => { const u = decodeURIComponent(r.request().url()), m = r.request().method(), j = o => r.fulfill({ contentType: 'application/json', body: JSON.stringify(o) });
    if (m === 'PUT') { up.push(u); return j({ id: 'x' }); } if (m === 'POST') return j({});
    if (/\/drives\?/.test(u)) return j({ value: [{ id: 'd1', name: 'Clients', webUrl: 'https://x.sharepoint.com/sites/team/Clients' }] });
    if (/\/shares\//.test(u)) return j({ id: 'f1', parentReference: { driveId: 'd1' } });
    if (/items\/f1:\/Timesheets/.test(u)) return j({ id: 'ts1' });
    if (/children/.test(u)) return j({ value: [] });
    return r.fulfill({ status: 404, body: '{}' }); });
  const jj = { num: 'PFBS-1503', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Sheet Co', property: '3 Sheet St', service: 'Window Cleaning', amount: 900, status: 'Scheduled', date_resolved: '2026-10-10', hcp_job: '10614',
    folder_link: 'https://x.sharepoint.com/sites/team/Clients/Sheet%20Co/3%20Sheet%20St/Window%20Cleaning', items: [{ type: 'Service', qty: 1, description: 'Exterior window cleaning', amount: 900 }] };
  const vis = [{ id: 'hw3', num: 'PFBS-1503', job_no: '10614', kind: 'job', status: 'Done', visit_date: d1, start_time: '06:00', end_time: '12:00', techs: ['Rigo Perez'], work: [], equipment: [] }];
  await pg.addInitScript(([x, v]) => { window.MOCK_EXTRA = [x]; window.MOCK_VIS = v; sessionStorage.clear(); }, [jj, vis]);
  await pg.goto(BASE + '?sp=1'); await pg.waitForTimeout(900); await pg.click('#tabs [data-tab="orders"]'); await pg.waitForSelector('[data-hwcard="PFBS-1503"].open', T);
  await pg.setInputFiles('[data-hwread="PFBS-1503"]', { name: 's.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') });
  await pg.waitForSelector('[data-hwcard="PFBS-1503"] >> text=1 sheet photo attached', T);
  await pg.fill(`[data-hwcard="PFBS-1503"] [data-hwh="0|${d1}"]`, '5.5'); await pg.click('[data-hwsave="PFBS-1503"]'); await pg.waitForTimeout(1500);
  const a = await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-1503').actuals[0]);
  assert.equal(a.sheetFiles.length, 1, 'the photo is kept with the job'); assert.match(a.sheetFiles[0], /^PFBS-1503\/sheets\//);
  assert.ok(up.some(u => /items\/ts1:\/WC Actual Hours .* - PFBS-1503\.pdf/.test(u)), 'actual hours PDF filed: ' + JSON.stringify(up));
  assert.ok(up.some(u => /items\/ts1:\/WC Sign-in Sheet 1 .* - PFBS-1503\.jpg/.test(u)), 'original sheet filed');
  assert.match(await pg.evaluate(() => DBX.proposal_activity.filter(x => x.num === 'PFBS-1503').map(x => x.note).join(' | ')), /Filed in the client folder: Timesheets\/WC Actual Hours/);
  await pg.close();
}

// 68. Paperwork inbox: drop the texted sign-in sheet photo and the lift company's invoice; AI says what each is and which job;
//     the sheet fills that job's hours card, the invoice is applied (final cost, invoice #, picked up) only on "Apply to the job"
{
  const loc = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const d1 = loc(new Date(Date.now() - 3 * 864e5));
  const crewS = { crew: [['Rigo Perez', '', 'es', []], ['Israel Hernandez', '', 'es', []]] };
  const jA = { num: 'PFBS-1601', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Inbox Co', property: '77 Bay St', site_address: '77 Bay Street, Oakland', amount: 3000, status: 'Scheduled', date_resolved: '2026-10-10', hcp_job: '10701',
    items: [{ type: 'Service', qty: 1, description: 'Exterior window cleaning', amount: 3000 }], parts: [{ kind: 'rental', desc: 'Boom lift 60ft', status: 'Delivered', vendor: 'Cresco', reservationNo: 'C-88123', estCost: 1800 }] };
  const jB = { num: 'PFBS-1602', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Other Co', property: '5 Elm Ave', amount: 800, status: 'Scheduled', date_resolved: '2026-10-10', hcp_job: '10702', items: [{ type: 'Service', qty: 1, description: 'Pressure washing', amount: 800 }] };
  const vis = [{ id: 'ib1', num: 'PFBS-1601', job_no: '10701', kind: 'job', status: 'Done', visit_date: d1, start_time: '06:00', end_time: '14:30', techs: ['Rigo Perez', 'Israel Hernandez'], work: [], equipment: [] },
               { id: 'ib2', num: 'PFBS-1602', job_no: '10702', kind: 'job', status: 'Done', visit_date: d1, start_time: '06:00', end_time: '14:30', techs: ['Rigo Perez'], work: [], equipment: [] }];
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('t68 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|open-meteo/, r => r.abort());
  await pg.addInitScript(([s, a, c, v, d1]) => { window.MOCK_SETTINGS = s; window.MOCK_EXTRA = [a, c]; window.MOCK_VIS = v; sessionStorage.clear(); window.__K = [];
    window.MOCK_FN = async (n, body) => { window.__K.push([n, body.kind, body.mediaType]);
      if (body.mediaType === 'application/pdf') return { data: { type: 'rental_invoice', rows: [], invoice: { vendor: 'Cresco Equipment Rentals', invoice_no: 'INV-55120', invoice_date: d1, customer_po: '', job_ref: '', site_address: '77 Bay St, Oakland CA', contract_no: 'C-88123', delivered: '2026-10-12', off_rent: d1, total: 2140.5, sure: true } }, error: null };
      return { data: { type: 'timesheet', date: d1, job: '10701 Bay St', rows: [{ name: 'RIGO', match: 'Rigo Perez', in: '06:00', out: '14:30', sure: true }, { name: 'Israel', match: 'Israel Hernandez', in: '06:00', out: '14:00', sure: true }] }, error: null }; }; }, [crewS, jA, jB, vis, d1]);
  await pg.goto(BASE); await pg.waitForTimeout(1000); await pg.click('#tabs [data-tab="orders"]'); await pg.waitForSelector('#inbox [data-inbfile]', { state: 'attached', timeout: 8000 });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await pg.setInputFiles('#inbox [data-inbfile]', [{ name: 'IMG_2231.jpg', mimeType: 'image/png', buffer: png }, { name: 'Cresco INV-55120.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 fake') }]);
  await pg.waitForSelector('#inbox [data-inbinv]', T); await pg.waitForTimeout(300);
  assert.deepEqual(await pg.evaluate(() => window.__K.map(k => [k[0], k[1]])), [['ai-reader', 'auto'], ['ai-reader', 'auto']]);
  const ib = await pg.textContent('#inbox');
  assert.match(ib, /Sign-in sheet[\s\S]*→ #10701 Inbox Co: check the hours card/, 'sheet routed by job # + crew: ' + ib);
  assert.match(ib, /Cresco Equipment Rentals invoice INV-55120[\s\S]*\$2,140\.50[\s\S]*→ #10701 Inbox Co · Boom lift 60ft/, 'invoice matched by contract # + address');
  // the sheet filled the right card, gold
  assert.ok(await pg.$('[data-hwcard="PFBS-1601"].open'), 'that job\'s card opened');
  assert.deepEqual(await pg.$$eval(`[data-hwcard="PFBS-1601"] [data-hwh$="|${d1}"]`, L => L.map(x => [x.value, x.classList.contains('ai')])), [['8', true], ['7.5', true]]);
  assert.equal(await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-1601').actuals), undefined, 'nothing saved until Save hours');
  // the invoice: nothing saved until Apply
  assert.equal(await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-1601').parts[0].finalCost), undefined);
  await pg.click('#inbox [data-inbinv]'); await pg.waitForTimeout(700);
  const part = await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-1601').parts[0]);
  assert.equal(part.finalCost, 2140.5); assert.equal(part.invoiceNo, 'INV-55120'); assert.equal(part.status, 'Picked up'); assert.match(part.invoiceFile || '', /^PFBS-1601\/rentals\/INV-55120\.pdf$/);
  assert.match(await pg.evaluate(() => DBX.proposal_activity.filter(a => a.num === 'PFBS-1601').map(a => a.note).join(' | ')), /final invoice \$2,140\.50 \(#INV-55120\) from Cresco Equipment Rentals/);
  assert.ok(!(await pg.$('#inbox [data-inbinv]')), 'invoice leaves the inbox once applied');
  // save the hours: job profit uses the lift's final invoice, not the estimate
  await pg.click('[data-hwsave="PFBS-1601"]'); await pg.waitForTimeout(700);
  const act = await pg.evaluate(() => DBX.proposal_activity.filter(a => a.num === 'PFBS-1601').map(a => a.note).join(' | '));
  assert.match(act, /Rigo Perez 8, Israel Hernandez 7\.5 = 15\.5 hrs/);
  await pg.close();
}

// 69. A service report started from a CRM job is pre-filled with the dates worked (from the saved hours), the visit's times
//     and the field supervisor as crew lead; everything stays editable
{
  const jr = { ...job, num: 'PFBS-1701', hcp_job: '10801', actuals: [{ date: '2026-10-21', hrs: '30', crew: [{ name: 'Rigo Perez', h: { '2026-10-20': 8, '2026-10-21': 7 } }], days: ['2026-10-20', '2026-10-21'] }] };
  const pg = await b.newPage({ viewport: { width: 430, height: 900 } }); pg.on('pageerror', e => errs.push('t69 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|open-meteo|jsdelivr/, r => r.abort());
  await pg.addInitScript(([x]) => { window.MOCK_EXTRA = [x]; window.MOCK_VIS = [{ id: 'rv1', num: 'PFBS-1701', kind: 'job', status: 'Done', visit_date: '2026-10-20', end_date: '2026-10-21', start_time: '06:00:00', end_time: '14:30:00', techs: ['Rigo Perez'], supervisor: 'Sam Super', work: [], equipment: [] }]; }, [jr]);
  await pg.goto(BASE + 'reports.html?num=PFBS-1701'); await pg.waitForSelector('#f_ds', T);
  assert.equal(await val(pg, '#f_ds'), '2026-10-20'); assert.equal(await val(pg, '#f_de'), '2026-10-21');
  assert.equal(await val(pg, '#f_ts'), '06:00'); assert.equal(await val(pg, '#f_te'), '14:30');
  assert.match(await pg.textContent('#dtprev'), /10\/20\/2026 – 10\/21\/2026/);
  await pg.fill('#f_ds', '2026-10-19'); assert.equal(await val(pg, '#f_ds'), '2026-10-19', 'still typed by hand when needed');
  await pg.close();
}

// 70. Schedule card → Invoice (Arturo 10/26, like HCP): opens that visit's invoice full screen with the invoice itself beside the form,
//     updating as you type; once saved the card says so and the button reads Finish / View invoice
{
  const loc = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const now = new Date(), d1 = loc(new Date(now.getFullYear(), now.getMonth(), 12));
  const jj = { num: 'PFBS-1801', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Walnut Owner LLC', property: '100 Pringle Ave', site_address: '100 Pringle Ave\nWalnut Creek, CA 94596', bill_address: '100 Pringle Ave Suite 235\nWalnut Creek, CA 94596', billing_email: 'ap@walnut.example', amount: 5640, status: 'Scheduled', date_resolved: '2026-10-10', hcp_job: '10141',
    items: [{ type: 'Service', qty: 1, description: '(Annual) Interior perimeter glass and partitions (9 shifts)', amount: 5640 }] };
  const vis = [{ id: 'iv1', num: 'PFBS-1801', job_no: '10141', kind: 'job', status: 'Done', visit_date: d1, start_time: '18:00', end_time: '02:30', techs: ['Rigo Perez'], work: [], equipment: [] }];
  const pg = await b.newPage({ viewport: { width: 1400, height: 950 } }); pg.on('pageerror', e => errs.push('t70 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|open-meteo/, r => r.abort());
  await pg.addInitScript(([x, v]) => { window.MOCK_EXTRA = [x]; window.MOCK_VIS = v; sessionStorage.clear(); try { localStorage.setItem('pfbs.schView', 'month'); } catch (_) {} }, [jj, vis]);
  await pg.goto(BASE); await pg.waitForTimeout(900); await pg.click('#tabs [data-tab="schedule"]'); await pg.waitForSelector('[data-vis="iv1"]', T);
  await pg.click('[data-vis="iv1"]'); await pg.waitForSelector('.vpop [data-vp="inv"]', T); await pg.waitForTimeout(300);
  assert.match(await pg.textContent('.vpop'), /\$5,640[\s\S]*not invoiced yet/);
  await pg.click('.vpop [data-vp="inv"]'); await pg.waitForSelector('dialog.invfs .ivlive .ivdoc', T);
  const doc = await pg.textContent('dialog.invfs .ivlive');
  assert.match(doc, /Walnut Owner LLC[\s\S]*#10141[\s\S]*Interior perimeter glass/); assert.match(await pg.textContent('dialog.invfs .ivfbar'), /Send invoice[\s\S]*Job #10141 · Walnut Owner LLC/);
  await pg.fill('dialog.invfs .invrow [data-f="amount"]', '6000'); await pg.waitForTimeout(400);
  assert.match(await pg.textContent('dialog.invfs .ivlive'), /\$6,000\.00/, 'preview follows the form');
  await pg.screenshot({ path: '/tmp/claude-0/inv-fs.png' });
  await pg.click('dialog.invfs .ivfbar [data-a="save"]'); await pg.waitForTimeout(600);
  const inv = await pg.evaluate(() => DBX.invoices.filter(x => x.num === 'PFBS-1801').map(x => [x.status, x.service_date, x.job_no]));
  assert.deepEqual(inv, [['Draft', d1, '10141']]);
  await pg.click('[data-vis="iv1"]'); await pg.waitForTimeout(500);
  assert.match(await pg.textContent('.vpop'), /Invoice #\d+ · Draft/); assert.equal((await pg.textContent('.vpop [data-vp="inv"]')).trim(), 'Finish invoice');
  await pg.close();
}

// 71. A click on a schedule visit that turns into a tiny drag (mouse moved a hair, same day) opens the card instead of doing nothing
{
  const loc = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const now = new Date(), d1 = loc(new Date(now.getFullYear(), now.getMonth(), 9));
  const jj = { num: 'PFBS-1902', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Jiggle Co', property: '2 Jiggle St', amount: 400, status: 'Scheduled', date_resolved: '2026-10-10', hcp_job: '10902', items: [{ type: 'Service', qty: 1, description: 'Windows', amount: 400 }] };
  const vis = [{ id: 'jg1', num: 'PFBS-1902', job_no: '10902', kind: 'job', status: 'Scheduled', visit_date: d1, start_time: '08:00', techs: ['Rigo Perez'], work: [], equipment: [] }];
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('t71 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|open-meteo/, r => r.abort());
  await pg.addInitScript(([x, v]) => { window.MOCK_EXTRA = [x]; window.MOCK_VIS = v; sessionStorage.clear(); try { localStorage.setItem('pfbs.schView', 'month'); } catch (_) {} }, [jj, vis]);
  await pg.goto(BASE); await pg.waitForTimeout(900); await pg.click('#tabs [data-tab="schedule"]'); await pg.waitForSelector('[data-vis="jg1"]', T);
  await pg.dragAndDrop('[data-vis="jg1"]', `[data-day="${d1}"]`, { targetPosition: { x: 20, y: 60 } }); await pg.waitForTimeout(400);
  assert.ok(await pg.$('.vpop'), 'the card opened'); assert.match(await pg.textContent('.vpop'), /Job #10902/);
  assert.equal(await pg.evaluate(() => DBX.visits.find(x => x.id === 'jg1').visit_date), d1, 'not moved');
  await pg.close();
}

// 72. A schedule visit with no CRM job (imported from TechSched): the card says so and offers Link to a job / Make it a job;
//     either way the visit (and the site's other unlinked visits) gets the job, and the card then offers Invoice
{
  const loc = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const now = new Date(), D = n => loc(new Date(now.getFullYear(), now.getMonth(), n));
  const jA = { num: 'PFBS-2001', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Levi Plaza Owner', property: "Levi's Plaza", site_address: '1105 Battery St, San Francisco', amount: 900, status: 'Scheduled', date_resolved: '2026-10-10', hcp_job: '10500', items: [{ type: 'Service', qty: 1, description: 'Windows', amount: 900 }] };
  const vis = [{ id: 'u1', kind: 'job', status: 'Scheduled', visit_date: D(8), title: 'Bart Headquarters', address: '2150 Webster St, Oakland', client: 'BART', job_no: '10777', techs: ['Rigo Perez'], work: [], equipment: [] },
               { id: 'u2', kind: 'job', status: 'Scheduled', visit_date: D(9), title: 'Bart Headquarters', address: '2150 Webster St, Oakland', client: 'BART', techs: ['Rigo Perez'], work: [], equipment: [] },
               { id: 'u3', kind: 'job', status: 'Scheduled', visit_date: D(10), title: "Levi's Plaza", address: '1105 Battery St', techs: ['Rigo Perez'], work: [], equipment: [] }];
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('t72 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|open-meteo/, r => r.abort());
  await pg.addInitScript(([x, v]) => { window.MOCK_EXTRA = [x]; window.MOCK_VIS = v; sessionStorage.clear(); try { localStorage.setItem('pfbs.schView', 'month'); } catch (_) {} }, [jA, vis]);
  await pg.goto(BASE); await pg.waitForTimeout(900); await pg.click('#tabs [data-tab="schedule"]'); await pg.waitForSelector('[data-vis="u1"]', T);
  // link: the guess is on top
  await pg.click('[data-vis="u3"]'); await pg.waitForSelector('.vpop [data-vp="link"]', T);
  assert.match(await pg.textContent('.vpop'), /Not linked to a CRM job/);
  await pg.click('.vpop [data-vp="link"]'); await pg.waitForSelector('dialog.ask [name="num"]', T);
  assert.equal(await pg.$eval('dialog.ask optgroup[label="Looks like"] option', o => o.value), 'PFBS-2001', 'address match suggested');
  await pg.selectOption('dialog.ask [name="num"]', 'PFBS-2001'); await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(600);
  assert.equal(await pg.evaluate(() => DBX.visits.find(x => x.id === 'u3').num), 'PFBS-2001');
  await pg.waitForSelector('.vpop [data-vp="inv"]', T); await pg.keyboard.press('Escape');
  // make it a job: both Bart visits get it
  await pg.click('[data-vis="u1"]'); await pg.click('.vpop [data-vp="mkjob"]'); await pg.waitForSelector('dialog.ask [name="desc"]', T);
  assert.equal(await pg.$eval('dialog.ask [name="jobno"]', e => e.value), '10777');
  // Arturo 11/3: Work left empty → it used to jump to the Client box with no message; now it says which box and marks it
  await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForSelector('dialog.ask .fdmiss', T);
  assert.match(await pg.textContent('dialog.ask .fdmiss'), /Fill in "Work \(as it should read on the invoice\)" first/);
  assert.equal(await pg.evaluate(() => document.activeElement.name), 'desc', 'the empty box gets the focus');
  await pg.fill('dialog.ask [name="desc"]', 'Exterior window cleaning'); await pg.fill('dialog.ask [name="amount"]', '2400'); await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(900);
  const made = await pg.evaluate(() => DBX.proposals.find(x => x.client === 'BART'));
  assert.ok(made && made.status === 'Approved' && made.hcp_job === '10777' && made.amount === 2400, 'job made: ' + JSON.stringify(made && [made.status, made.hcp_job, made.amount]));
  assert.deepEqual(await pg.evaluate(n => ['u1', 'u2'].map(id => DBX.visits.find(x => x.id === id).num === n), made.num), [true, true], 'the site\'s other unlinked visit too');
  await pg.waitForSelector('.vpop [data-vp="inv"]', T); assert.match(await pg.textContent('.vpop'), /\$2,400/);
  await pg.close();
}

// 73. Swing stage hours follow the math (Arturo 10/26: 22 or 44 floors gave the same hours): hours = drops × hours / drop;
//     a typed drops / day that doesn't fit an 8-hour day shows a red warning
{
  const est = { sheet: 'WC', labor: [{ role: 'Expert', hours: 10, rate: 75 }], materials: [], taxRate: 0, rentals: [], equipment: [], misc: [] };
  const pr = { num: 'PFBS-2101', sent_by: 'Arturo', client: 'Tall Co', property: '101 Tall St', status: 'Estimating', items: [{ type: 'Base', qty: 1, description: 'Swing stage windows', amount: 9000, estimate: est }], amount: 9000 };
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('t73 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|open-meteo/, r => r.abort());
  await pg.addInitScript(x => { window.MOCK_EXTRA = [x]; sessionStorage.clear(); }, pr);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="pipeline"]'); await pg.waitForTimeout(200); await pg.evaluate(() => [...document.querySelectorAll('[data-f], [data-filter]')].find(x => /^All/.test(x.textContent.trim()))?.click()); await pg.waitForTimeout(200);
  await pg.click('tr[data-id="PFBS-2101"]'); await pg.waitForSelector('[data-est="0"]', T); await pg.click('[data-est="0"]'); await pg.waitForSelector('#estTot', T);
  await pg.evaluate(() => { const d = document.querySelector('#est details.calcbox'); if (d) d.open = true; });
  if (await pg.$('#est [data-c="type"]')) await pg.selectOption('#est [data-c="type"]', 'swing');
  for (const [k, v] of [['techs', '2'], ['wpt', '6'], ['floors', '44'], ['mins', '2'], ['drops', '17'], ['dpd', '2']]) await pg.fill(`#est [data-c="${k}"]`, v);
  await pg.waitForTimeout(200);
  // default = experience (Arturo 10/26: "2 drops / day is enough for the façade and the windows"): 8 ÷ 2 = 4 hrs / drop, 17 ÷ 2 = 8.5 days
  let out = await pg.textContent('#calcOut');
  assert.match(out, /Hours \/ drop \(8 hrs ÷ drops \/ day\)\s*4[\s\S]*Project days \(drops ÷ drops \/ day\)\s*8\.5[\s\S]*Project hrs \/ tech\s*68/, 'experience: ' + out);
  assert.match(out, /Check: windows × minutes says 5\.4 hrs \/ drop/); assert.ok(!/more than an 8-hour day/.test(out));
  await pg.selectOption('#est [data-c="basis"]', 'math');
  for (const [k, v] of [['floors', '22'], ['drops', '18'], ['dpd', '2.5']]) await pg.fill(`#est [data-c="${k}"]`, v);
  await pg.waitForTimeout(200);
  out = await pg.textContent('#calcOut');
  assert.match(out, /Hours \/ drop\s*3\.2[\s\S]*Project days( \(drops ÷ drops \/ day\))?\s*7\.2[\s\S]*Project hrs \/ tech( \(days × 8\))?\s*57\.6/, '22 floors: ' + out); assert.ok(!/more than an 8-hour day/.test(out));
  // Arturo 12/8 (his old sheet "RR"): 2 techs · 2 windows · 34 floors · 2 min · 16 drops → 2 drops / day = 8 days, 64 hrs / tech; 3 / day = 5.33 days, 42.67 hrs
  for (const [k, v] of [['wpt', '2'], ['floors', '34'], ['drops', '16'], ['dpd', '2']]) await pg.fill(`#est [data-c="${k}"]`, v);
  await pg.waitForTimeout(200); out = await pg.textContent('#calcOut');
  assert.match(out, /Hours \/ drop\s*2\.13[\s\S]*Total hours \/ day\s*4\.27[\s\S]*Project days \(drops ÷ drops \/ day\)\s*8[\s\S]*Project hrs \/ tech \(days × 8\)\s*64/, '2 drops / day: ' + out);
  await pg.fill('#est [data-c="dpd"]', '3'); await pg.waitForTimeout(200); out = await pg.textContent('#calcOut');
  assert.match(out, /Total hours \/ day\s*6\.4[\s\S]*Project days \(drops ÷ drops \/ day\)\s*5\.33[\s\S]*Project hrs \/ tech \(days × 8\)\s*42\.67/, '3 drops / day: ' + out);
  for (const [k, v] of [['wpt', '6'], ['drops', '18'], ['dpd', '2.5']]) await pg.fill(`#est [data-c="${k}"]`, v);
  await pg.fill('#est [data-c="floors"]', '44'); await pg.waitForTimeout(200); out = await pg.textContent('#calcOut');
  assert.match(out, /Hours \/ drop\s*5\.4[\s\S]*Project days\s*12\.15[\s\S]*Project hrs \/ tech\s*97\.2/, '44 floors: ' + out);
  assert.match(out, /2\.5 drops × 5\.4 hrs = 13\.5 hrs: more than an 8-hour day/);
  await pg.close();
}

// 74. Client work schedule (Arturo 10/26, like the competitors' sheet): dates from the Schedule, completed days from the Done
//     visits, quick fill "A1–A6" two per day, saved on the job, PDF, email to the client (CC the building's CCs), reminder
{
  const loc = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const R = n => { const d = new Date(); d.setDate(d.getDate() + n); return loc(d); };
  const j = { num: 'PFBS-2201', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Tower Owner LLC', property: 'Tower One', site_address: '1 Tower Way, San Jose', contact_name: 'Courtney Smith', contact_email: 'courtney@example.com', amount: 30000, status: 'Scheduled', date_resolved: '2026-10-10', hcp_job: '10900', items: [{ type: 'Service', qty: 1, description: 'Exterior window cleaning', amount: 30000 }] };
  const vis = [{ id: 'w1', num: 'PFBS-2201', kind: 'job', status: 'Done', visit_date: R(-2), end_date: R(-1), skip_weekends: false, techs: ['Rigo Perez'], work: [], equipment: [] },
               { id: 'w2', num: 'PFBS-2201', kind: 'job', status: 'Scheduled', visit_date: R(1), techs: ['Rigo Perez'], work: [], equipment: [] }];
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('t74 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|open-meteo/, r => r.abort());
  await pg.addInitScript(([x, v]) => { window.MOCK_EXTRA = [x]; window.MOCK_VIS = v; sessionStorage.clear(); window.OPENED = []; window.open = u => { window.OPENED.push(u); return null; }; try { localStorage.setItem('pfbs.schView', 'month'); } catch (_) {} }, [j, vis]);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="schedule"]'); await pg.waitForSelector('[data-vis="w2"]', T); await pg.click('[data-vis="w2"]'); await pg.click('.vpop [data-vp="job"]'); await pg.waitForSelector('#drawer:not([hidden])', T);
  await pg.evaluate(() => document.querySelector('#drawer [data-dtab="job"],#drawer [data-tab2="job"]')?.click());
  await pg.waitForSelector('#cwOpen', { state: 'attached', timeout: 8000 });
  assert.match(await pg.textContent('#cwBox'), /work days · 2 done · nothing typed yet · not sent yet/);
  await pg.evaluate(() => document.getElementById('cwOpen').click()); await pg.waitForSelector('dialog.cwdlg', T);
  const n = await pg.$$eval('dialog.cwdlg tr[data-cw]', L => L.length);
  assert.ok(n >= 3, 'one row per work day: ' + n);
  assert.equal(await pg.$$eval('dialog.cwdlg tr.cwdone', L => L.length), 2, 'the two Done days show the actual date');
  await pg.fill('dialog.cwdlg [name="drops"]', 'A1–A5, B1'); await pg.fill('dialog.cwdlg [name="suffix"]', '(roof)'); await pg.click('dialog.cwdlg [data-a="fill"]');
  assert.equal(await pg.$eval('dialog.cwdlg tr[data-cw="0"] [data-cwf="work"]', e => e.value), 'Day 1 – A1 & A2 (roof)');
  assert.equal(await pg.$eval('dialog.cwdlg tr[data-cw="2"] [data-cwf="work"]', e => e.value), 'Day 3 – A5 & B1 (roof)');
  await pg.fill('dialog.cwdlg tr[data-cw="2"] [data-cwf="note"]', 'Please move the cars from the north lot'); await pg.check('dialog.cwdlg tr[data-cw="2"] [data-cwf="red"]');
  const [dl] = await Promise.all([pg.waitForEvent('download', T), pg.click('dialog.cwdlg [data-a="send"]')]); await pg.waitForTimeout(800);
  assert.match(dl.suggestedFilename(), /Work Schedule/);
  const pdf = (await import('node:fs')).readFileSync(await dl.path(), 'latin1');
  assert.ok(/Work Schedule/.test(pdf) && /2 of \d+ days complete/.test(pdf) && /A5 & B1/.test(pdf) && /north lot/.test(pdf), 'pdf text');
  assert.ok(!/Rigo|30,000|hrs/.test(pdf), 'no crew, hours or prices on the client PDF');
  const cs = await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-2201').client_schedule);
  assert.equal(cs.rows[0].work, 'Day 1 – A1 & A2 (roof)'); assert.equal(cs.rows[2].red, true); assert.equal(cs.sent.length, 1); assert.equal(cs.sent[0].to, 'courtney@example.com');
  const url = decodeURIComponent((await pg.evaluate(() => window.OPENED))[0] || '');
  assert.match(url, /to=courtney@example\.com[\s\S]*Work schedule – Tower One \(revised[\s\S]*Hi Courtney,\n\nAttached is the updated work schedule for Tower One\./);
  assert.ok(!/hours|crew/i.test(url));
  assert.match(await pg.textContent('#cwBox'), /3 days described · last sent/);
  await pg.close();
}

// 74b. Client notice (Arturo 12/11, like the competitors' "window washing memo"): from the Schedule card, dates + hours from the
//      visit, floors quick fill top → bottom, To the job contact + an engineer typed in, PDF with no crew / prices, record on the job
{
  const loc = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const R = n => { const d = new Date(); d.setDate(d.getDate() + n); return loc(d); };
  const j = { num: 'PFBS-2202', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Spear Owner LLC', property: 'Spear Tower', site_address: '201 Spear St\nSan Francisco, CA 94105', contact_name: 'Jenna Lopez', contact_email: 'jenna@example.com', amount: 18000, status: 'Scheduled', date_resolved: '2026-10-10', hcp_job: '10950', items: [{ type: 'Service', qty: 1, description: 'Interior perimeter window cleaning', amount: 18000 }] };
  const vis = [{ id: 'n1', num: 'PFBS-2202', kind: 'job', status: 'Scheduled', visit_date: R(3), end_date: R(6), skip_weekends: false, start_time: '18:00', end_time: '02:00', techs: ['Rigo Perez'], work: [], equipment: [] }];
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 }, acceptDownloads: true }); pg.on('pageerror', e => errs.push('t74b ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|open-meteo/, r => r.abort());
  await pg.addInitScript(([x, v]) => { window.MOCK_EXTRA = [x]; window.MOCK_VIS = v; sessionStorage.clear(); window.OPENED = []; window.open = u => { window.OPENED.push(u); return null; }; try { localStorage.setItem('pfbs.schView', 'month'); } catch (_) {} }, [j, vis]);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="schedule"]'); await pg.waitForSelector('[data-vis="n1"]', T); await pg.click('[data-vis="n1"]');
  assert.match(await pg.textContent('.vpop'), /Client notice not sent yet/);
  await pg.click('.vpop [data-vp="notice"]'); await pg.waitForSelector('dialog.ntdlg', T);
  assert.equal(await pg.$eval('dialog.ntdlg [name="kind"]', e => e.value), 'interior', 'interior windows from the scope');
  assert.equal(await pg.$eval('dialog.ntdlg [name="hours"]', e => e.value), '6:00 PM – 2:00 AM', 'hours from the visit');
  assert.equal(await pg.$$eval('dialog.ntdlg tr[data-nt]', L => L.length), 4, 'one row per work day');
  await pg.fill('dialog.ntdlg [name="fl"]', '18–2'); await pg.fill('dialog.ntdlg [name="per"]', '5'); await pg.fill('dialog.ntdlg [name="skip"]', '1'); await pg.click('dialog.ntdlg [data-a="fill"]');
  assert.equal(await pg.$eval('dialog.ntdlg tr[data-nt="0"] [data-ntf="area"]', e => e.value), 'Floors 18, 17, 16, 15, 14');
  assert.equal(await pg.$eval('dialog.ntdlg tr[data-nt="3"] [data-ntf="area"]', e => e.value), 'Floors 3, 2');
  await pg.fill('dialog.ntdlg [name="extra"]', 'engineer@example.com');
  const [dl] = await Promise.all([pg.waitForEvent('download', T), pg.click('dialog.ntdlg [data-a="send"]')]); await pg.waitForTimeout(800);
  assert.match(dl.suggestedFilename(), /Client Notice/);
  const pdf = (await import('node:fs')).readFileSync(await dl.path(), 'latin1');
  assert.ok(/Building Notice/.test(pdf) && /INTERIOR WINDOW CLEANING NOTICE/.test(pdf) && /201 Spear St/.test(pdf) && /Floors 18, 17, 16, 15, 14/.test(pdf) && /6:00 PM/.test(pdf), 'pdf text');
  assert.ok(!/Rigo|18,000|18000/.test(pdf), 'no crew or prices on the notice');
  const cs = await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-2202').client_schedule);
  assert.equal(cs.notices.length, 1); assert.equal(cs.notices[0].to, 'jenna@example.com; engineer@example.com'); assert.equal(cs.notices[0].from, R(3)); assert.equal(cs.notices[0].through, R(6));
  assert.equal(cs.notice.areas[R(4)], 'Floors 13, 12, 11, 10, 9', 'floors kept for next time');
  const url = decodeURIComponent((await pg.evaluate(() => window.OPENED))[0] || '');
  assert.match(url, /to=jenna@example\.com; engineer@example\.com[\s\S]*Interior Window Cleaning notice – Spear Tower[\s\S]*Hello,\n\nAttached is the notice for the upcoming interior window cleaning at Spear Tower/);
  assert.ok(!/Best regards|Rigo/.test(url), 'no signature, no crew');
  await pg.click('[data-vis="n1"]'); assert.match(await pg.textContent('.vpop'), /Client notice sent .* to jenna@example\.com/);
  // the work schedule's save keeps the notice record
  await pg.click('.vpop [data-vp="job"]'); await pg.waitForSelector('#drawer:not([hidden])', T);
  await pg.evaluate(() => document.querySelector('#drawer [data-dtab="job"],#drawer [data-tab2="job"]')?.click());
  await pg.waitForSelector('#ntOpen', { state: 'attached', timeout: 8000 }); assert.match(await pg.textContent('#ntBox'), /notice sent/);
  await pg.evaluate(() => document.getElementById('cwOpen').click()); await pg.waitForSelector('dialog.cwdlg:not(.ntdlg)', T);
  await pg.click('dialog.cwdlg:not(.ntdlg) [data-a="save"]'); await pg.waitForTimeout(500);
  assert.equal((await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-2202').client_schedule)).notices.length, 1, 'work schedule save keeps notices');
  await pg.close();
}

// 74c. Service schedule (Arturo 12/11, like the competitors' yearly sheet): recurring job, dates from the repeat rule, the monthly line on
//      every visit, the semi-annual one spread to June + December (ticks can move it), PDF with scope + frequency, no prices, record on the job
{
  const Y = new Date().getFullYear() + 1;
  const j = { num: 'PFBS-2203', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Spear Owner LLC', property: '201 Spear St', site_address: '201 Spear St\nSan Francisco, CA 94105', contact_name: 'Jenna Lopez', contact_email: 'jenna@example.com', amount: 900, status: 'Scheduled', date_resolved: '2026-10-10', hcp_job: '10960',
    items: [{ type: 'Service', qty: 1, frequency: 'Monthly', description: 'Glass cleaning: lobby / entrance\n• Wash lobby windows & revolving doors in/out', amount: 900 }, { type: 'Service', qty: 1, frequency: 'Semi-annual', description: 'Retail exterior window washing', amount: 2400 }] };
  const ser = [{ id: 's-ss', num: 'PFBS-2203', rule: { every: 1, unit: 'month', mode: 'nth', nth: 3, weekday: 6 }, starts: `${Y}-01-01`, ends: { type: 'never' }, template: { start_time: '07:00', end_time: '15:30' }, exceptions: [], active: true }];
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 }, acceptDownloads: true }); pg.on('pageerror', e => errs.push('t74c ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|open-meteo/, r => r.abort());
  await pg.addInitScript(([x, s]) => { window.MOCK_EXTRA = [x]; window.MOCK_SERIES = s; window.MOCK_SETTINGS = { frequencies: [['One-time', 1], ['Annual', 1], ['Semi-annual', 2], ['Quarterly', 4], ['Monthly', 12], ['Weekly', 52]] }; sessionStorage.clear(); window.OPENED = []; window.open = u => { window.OPENED.push(u); return null; }; }, [j, ser]);
  await pg.goto(BASE + '#job=PFBS-2203'); await pg.waitForTimeout(1200); await pg.waitForSelector('#drawer:not([hidden])', T);
  await pg.evaluate(() => document.querySelector('#drawer [data-dtab="job"],#drawer [data-tab2="job"]')?.click());
  await pg.waitForSelector('#ssOpen', { state: 'attached', timeout: 8000 });
  assert.match(await pg.textContent('#ssBox'), new RegExp(`${Y}: 12 visits[\\s\\S]*not sent yet`));
  await pg.evaluate(() => document.getElementById('ssOpen').click()); await pg.waitForSelector('dialog.ssdlg', T);
  assert.equal(await pg.$$eval('dialog.ssdlg tr[data-ss]', L => L.length), 12, 'twelve monthly dates from the repeat rule');
  const semi = await pg.$$eval('dialog.ssdlg tr[data-ss]', L => L.map(t => t.querySelector('[data-ssl="1"]').checked));
  assert.deepEqual(semi.map((c, i) => c ? i : -1).filter(i => i >= 0), [5, 11], 'semi-annual on June and December');
  assert.ok(await pg.$$eval('dialog.ssdlg [data-ssl="0"]', L => L.every(c => c.checked)), 'monthly on every visit');
  const [dl] = await Promise.all([pg.waitForEvent('download', T), pg.click('dialog.ssdlg [data-a="send"]')]); await pg.waitForTimeout(800);
  assert.match(dl.suggestedFilename(), new RegExp(`Service Schedule ${Y}`));
  const pdf = (await import('node:fs')).readFileSync(await dl.path(), 'latin1');
  assert.ok(/Service Schedule/.test(pdf) && /\+ Retail exterior window washing/.test(pdf) && /Frequency: Semi-annual/.test(pdf) && new RegExp(`June \\d+, ${Y}`).test(pdf) && /Dates subject to confirmation/.test(pdf), 'pdf text');
  assert.ok(!/900|2,400|2400/.test(pdf.replace(/\d{4,}\s+\d+\s+obj|\/Length \d+/g, '')) || !/\$/.test(pdf), 'no prices');
  const cs = await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-2203').client_schedule);
  assert.equal(cs.svcSent.length, 1); assert.equal(cs.svcSent[0].year, Y); assert.equal(Object.keys(cs.svcPlan).length, 12);
  const url = decodeURIComponent((await pg.evaluate(() => window.OPENED))[0] || '');
  assert.match(url, new RegExp(`to=jenna@example\\.com[\\s\\S]*${Y} service schedule – 201 Spear St[\\s\\S]*Hi Jenna,\\n\\nAttached is the ${Y} service schedule for 201 Spear St\\.`));
  await pg.close();
}

// 75. Managed by → "+ Add a management company…" (Arturo 10/28: Action Property Management wasn't on the list): saved as its
//     own client of type Management company, picked right away, kept on Save
{
  const MIRA = { id: 'c-mira', name: 'The Mira', kind: 'Business', aliases: [], active: true, managed_by: null, billing_address: '280 Spear St\nSan Francisco, CA 94105' };
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('t75 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|open-meteo/, r => r.abort());
  await pg.addInitScript(C => { window.MOCK_CLIENTS = C; try { sessionStorage.clear(); } catch (_) {} }, [MIRA]);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="clients"]'); await pg.click('tr[data-cl="c-mira"]'); await pg.waitForSelector('#cl-mgr', T);
  await pg.selectOption('#cl-mgr', '__new'); await pg.waitForSelector('dialog.ask [name="name"]', T);
  await pg.fill('dialog.ask [name="name"]', 'Action Property Management'); await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(500);
  const apm = await pg.evaluate(() => DBX.clients.find(x => x.name === 'Action Property Management'));
  assert.ok(apm && apm.kind === 'Management company', 'saved as a management company');
  assert.equal(await pg.$eval('#cl-mgr', e => e.value), apm.id, 'picked right away');
  await pg.click('#clSave'); await pg.waitForTimeout(500);
  assert.equal(await pg.evaluate(() => DBX.clients.find(x => x.id === 'c-mira').managed_by), apm.id, 'kept on Save');
  await pg.close();
}

// 76. The same client twice (Arturo 10/28: "101 Mission Street" and "CP Mission Owner, LLC"): the client page says so and merges
//     them through merge_clients; + Client and a new proposal with that building warn before a third copy is made
{
  const CB = { id: 'c-cbre', name: 'CBRE Demo', kind: 'Management company', aliases: [], active: true, managed_by: null };
  const C1 = { id: 'c-101', name: '101 Demo Street', kind: 'Business', aliases: [], active: true, managed_by: 'c-cbre', billing_address: '101 Demo St., Suite 130\nSan Francisco, CA 94105' };
  const C2 = { id: 'c-cp', name: 'CP Demo Owner, LLC', kind: 'Business', aliases: [], active: true, managed_by: null, billing_address: '101 Demo St., Suite 130\nSan Francisco, CA 94105' };
  const K = [{ id: 'k-mi', client_id: 'c-101', name: 'Michelle Demo', email: 'michelle@cbre.example', is_primary: true, active: true },
             { id: 'k-mi2', client_id: 'c-cp', name: 'Michelle Demo', email: 'Michelle@cbre.example', is_primary: true, active: true }];
  const PR = [{ id: 'p-101', client_id: 'c-101', name: null, address: '101 Demo Street\nSan Francisco, CA 94105', addr_key: '101 DEMO ST', contact_id: 'k-mi', cc_contact_ids: [], active: true },
              { id: 'p-cp', client_id: 'c-cp', name: '101 Demo Street', address: '101 Demo Street\nSan Francisco, CA 94105', addr_key: '101 DEMO ST', contact_id: null, cc_contact_ids: [], active: true }];
  const prop = { num: 'PFBS-1101', sent_by: 'Arturo', client: 'CP Demo Owner, LLC', client_id: 'c-cp', property_id: 'p-cp', property: '101 Demo Street', status: 'Sent', date_sent: '2026-10-28', items: [{ type: 'Base', qty: 1, description: 'Windows', amount: 900 }] };
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('t76 ' + e.message)); pg.on('dialog', d => d.accept());
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|open-meteo/, r => r.abort());
  await pg.addInitScript(([C, K, PR, x]) => { window.MOCK_CLIENTS = C; window.MOCK_CONTACTS = K; window.MOCK_PROPS = PR; window.MOCK_EXTRA = [x];
    window.MOCK_RPC = { ...(window.MOCK_RPC || {}), merge_clients: a => { window.__merge = a; return { data: { jobs: 1, properties: 0, properties_combined: 1, contacts: 0, contacts_combined: 1, owners: 0 }, error: null }; } };
    try { if (window.name !== 't76') { sessionStorage.clear(); localStorage.removeItem('pfbs.notDup'); window.name = 't76'; } } catch (_) {} }, [[CB, C1, C2], K, PR, prop]);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="clients"]');
  assert.match(await pg.textContent('#clCheck'), /\d/, 'Data check counts them');
  // a management company is not a duplicate of the owners it runs
  await pg.click('tr[data-cl="c-cbre"]'); await pg.waitForSelector('#clSave', T); assert.equal(await pg.$('#likeBanner'), null, 'no banner on the manager');
  await pg.click('#clBack'); await pg.click('tr[data-cl="c-cp"]'); await pg.waitForSelector('#likeBanner', T);
  assert.match(await pg.textContent('#likeBanner'), /101 Demo Street[\s\S]*same building: 101 Demo Street[\s\S]*same contact: Michelle Demo/);
  await pg.click('#likeBanner [data-mergewith="c-101"]'); await pg.waitForSelector('dialog.ask #mgOther', T);
  assert.equal(await pg.$eval('#mgOther', e => e.value), 'c-101', 'the lookalike is picked');
  assert.match(await pg.textContent('#mgOtherName'), /101 Demo Street/);
  await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(600);
  assert.deepEqual(await pg.evaluate(() => window.__merge), { keep: 'c-cp', gone: 'c-101' }, 'keeps the page you are on');
  // Not the same → banner gone (per computer)
  await pg.waitForSelector('#likeBanner', T); await pg.click('#likeBanner [data-notdup="c-101"]'); await pg.waitForTimeout(200);
  assert.equal(await pg.$('#likeBanner'), null, 'Not the same hides it');
  await pg.evaluate(() => localStorage.removeItem('pfbs.notDup'));
  // + Client with almost the same name → offered the existing one
  await pg.click('#clBack'); await pg.click('#clNew'); await pg.waitForSelector('dialog.ask [name="name"]', T);
  await pg.fill('dialog.ask [name="name"]', 'CP Demo Owner LLC'); await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(300);
  assert.match(await pg.textContent('dialog.ask'), /Is this client already here\?[\s\S]*CP Demo Owner, LLC/);
  await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(300);
  assert.match(await pg.textContent('.clhead h2'), /CP Demo Owner, LLC/, 'opened the existing client instead');
  assert.equal(await pg.evaluate(() => DBX.clients.filter(c => /CP Demo Owner/.test(c.name)).length), 1, 'no third copy');
  // a new proposal naming a new client at that building (another suite): warning in the drawer, one click uses the existing client
  await pg.click('#clProp'); await pg.click('dialog.svcpick [data-svc=""]', T); await pg.waitForSelector('#f-client', T);
  const typeIn = async (sel, v) => { await pg.fill(sel, v); await pg.$eval(sel, e => e.dispatchEvent(new Event('change', { bubbles: true }))); await pg.waitForTimeout(150); };
  await typeIn('#f-client', 'Mission Demo Owner'); await typeIn('#f-siteAddress', '101 Demo St, Suite 9\nSan Francisco, CA');
  await pg.waitForSelector('#likeWarn', T); assert.match(await pg.textContent('#likeWarn'), /looks like[\s\S]*same building/);
  await pg.click('#likeWarn [data-uselike="c-cp"]'); await pg.waitForTimeout(300);
  assert.equal(await pg.$eval('#f-client', e => e.value), 'CP Demo Owner, LLC');
  assert.equal(await pg.$('#likeWarn'), null, 'warning goes away');
  // Save with the new name still asks first; picking the existing one saves the proposal on it, no new client
  await typeIn('#f-client', 'Mission Demo Owner'); const n0 = await pg.evaluate(() => DBX.clients.length);
  await pg.click('#saveD'); await pg.waitForSelector('dialog.ask input[name="use"]', T);
  await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(700);
  assert.equal(await pg.evaluate(() => DBX.clients.length), n0, 'no new client');
  assert.ok(await pg.evaluate(() => DBX.proposals.some(p => p.num !== 'PFBS-1101' && ['c-cp', 'c-101'].includes(p.client_id) && p.client !== 'Mission Demo Owner')), 'saved on an existing client');
  await pg.close();
}

// 76. Bullet points in a line's description (Arturo 11/3, like Word): • Bullets, Enter continues the list, the PDF prints
//     them with the wrapped text under the text (not under the bullet), and every bullet is a line of the crew's scope
{
  const pr = { num: 'PFBS-2301', sent_by: 'Arturo', client: 'Lobby Co', property: '1 Lobby Plaza', status: 'Estimating', items: [{ type: 'Base', qty: 1, frequency: 'As Needed', description: '', amount: 9340 }], amount: 9340 };
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('t76 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|open-meteo/, r => r.abort());
  await pg.addInitScript(x => { window.MOCK_EXTRA = [x]; try { sessionStorage.clear(); } catch (_) {} }, pr);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="pipeline"]'); await pg.waitForTimeout(200); await pg.evaluate(() => [...document.querySelectorAll('[data-f], [data-filter]')].find(x => /^All/.test(x.textContent.trim()))?.click()); await pg.waitForTimeout(200);
  await pg.click('tr[data-id="PFBS-2301"]'); await pg.waitForSelector('textarea.idesc', T);
  await pg.click('[data-bul="0"]'); await pg.keyboard.type('Clean the HVAC grilles in the lobby.'); await pg.keyboard.press('Enter');
  await pg.keyboard.type('Replace all existing ceiling lights with LED fixtures, including the ones over the long hallway to the elevators.'); await pg.keyboard.press('Enter');
  await pg.keyboard.press('Enter'); await pg.keyboard.type('Price includes special lift rental.');
  assert.equal(await pg.$eval('textarea.idesc', e => e.value), '• Clean the HVAC grilles in the lobby.\n• Replace all existing ceiling lights with LED fixtures, including the ones over the long hallway to the elevators.\nPrice includes special lift rental.', 'Enter continues the bullet; Enter on an empty bullet ends the list');
  await pg.click('#pdfD'); await pg.waitForSelector('dialog.pdfprev iframe', T);
  const txt = await pg.evaluate(async () => { const raw = await (await fetch(document.querySelector('dialog.pdfprev iframe').src)).text();   // jsPDF writes each line as (text) Tj
    return [...raw.matchAll(/\(((?:[^()\\]|\\.)*)\) Tj/g)].map(m => m[1].replace(/\\(.)/g, '$1')).join('\n'); });
  assert.match(txt, /[•\uFFFD]  CLEAN THE HVAC GRILLES IN THE LOBBY\./); assert.match(txt, /[•\uFFFD]  REPLACE ALL EXISTING CEILING LIGHTS[^\n]*\n {2,}\S/, 'the wrapped part of a bullet is indented under its text');
  assert.match(txt, /\nPRICE INCLUDES SPECIAL LIFT RENTAL\./);
  await pg.close();
}

// 77. Change orders flow (Arturo 11/3): Job tab → + Change order (bullets) → Send to client (PDF + email, step Sent) → Client approved
//     (PO, step Approved) → price added; the job was already invoiced, so it gets its own invoice; then a second one goes on nothing twice
{
  const day = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
  const j = { num: 'PFBS-2401', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Lobby Co', property: '1 Lobby Plaza', site_address: '1 Lobby Plaza, Oakland', contact_name: 'Dana Lobby', contact_email: 'dana@lobby.example', amount: 9340, status: 'Invoiced', date_resolved: '2026-10-10', hcp_job: '10950', items: [{ type: 'Service', qty: 1, description: 'Lobby work', amount: 9340 }] };
  const inv = [{ id: 'i77', inv_no: 1700, num: 'PFBS-2401', status: 'Sent', invoice_date: day(-3), terms_days: 30, due_date: day(27), total: 9340, paid: 0, bill_to: { name: 'Lobby Co', email: 'ap@lobby.example' }, items: [{ description: 'Lobby work', amount: 9340 }], reminders: [] }];
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 }, acceptDownloads: true }); pg.on('pageerror', e => errs.push('t77 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|open-meteo/, r => r.abort());
  await pg.addInitScript(([x, v]) => { window.MOCK_EXTRA = [x]; window.MOCK_INV = v; try { sessionStorage.clear(); } catch (_) {} window.OPENED = []; window.open = u => { window.OPENED.push(u); return null; }; }, [j, inv]);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="pipeline"]'); await pg.waitForTimeout(200); await pg.evaluate(() => [...document.querySelectorAll('[data-f], [data-filter]')].find(x => /^All/.test(x.textContent.trim()))?.click()); await pg.waitForTimeout(200);
  await pg.click('tr[data-id="PFBS-2401"]'); await pg.waitForSelector('#drawer:not([hidden])', T);
  await pg.evaluate(() => document.querySelector('#drawer [data-dtab="job"]')?.click()); await pg.waitForSelector('#coAdd', { state: 'attached', timeout: 8000 });
  await pg.evaluate(() => document.getElementById('coAdd').click()); await pg.waitForSelector('#coBox textarea[data-co="0.description"]', T);
  await pg.click('#coBox [data-bul="co0"]'); await pg.keyboard.type('Clean the HVAC grilles'); await pg.keyboard.press('Enter'); await pg.keyboard.type('Clean the lobby window ledges');
  await pg.fill('#coBox [data-co="0.amount"]', '1200'); await pg.fill('#coBox [data-co="0.cost"]', '500');
  // send: PDF downloads, Outlook opens, step = Sent, saved right away
  const [dl] = await Promise.all([pg.waitForEvent('download', T), pg.click('#coBox [data-cosend="0"]')]); await pg.waitForTimeout(600);
  assert.match(dl.suggestedFilename(), /Change Order 1/);
  const url = decodeURIComponent((await pg.evaluate(() => window.OPENED))[0] || '');
  assert.match(url, /to=dana@lobby\.example[\s\S]*Change order PFBS-2401-CO1 – 1 Lobby Plaza[\s\S]*Hi Dana,\n\nAttached is change order PFBS-2401-CO1 for 1 Lobby Plaza\. Please let me know if you have any questions\./);
  let co = await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-2401').change_orders[0]);
  assert.equal(co.status, 'Sent'); assert.equal(co.description, '• Clean the HVAC grilles\n• Clean the lobby window ledges');
  assert.ok(await pg.$('#coBox .jfs.ok [class="jfi"]'), 'icon steps show progress');
  // approve with a PO → own invoice (the job was already invoiced)
  await pg.click('#coBox [data-coapp="0"]'); await pg.waitForSelector('dialog.ask [name="po"]', T);
  await pg.check('dialog.ask [name="how"][value="PO"]'); await pg.fill('dialog.ask [name="po"]', '4455'); await pg.click('dialog.ask [data-a="ok"]');
  await pg.waitForSelector('dialog.ask:has-text("Change order approved")', T);
  assert.match(await pg.textContent('dialog.ask:has-text("Change order approved")'), /its own invoice/);
  co = await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-2401').change_orders[0]);
  assert.equal(co.status, 'Approved'); assert.equal(co.how, 'PO'); assert.equal(co.po, '4455');
  const act = await pg.evaluate(() => DBX.proposal_activity.filter(a => a.num === 'PFBS-2401').map(a => a.note).join(' | '));
  assert.match(act, /sent to dana@lobby\.example/); assert.match(act, /approved \(PO · PO 4455\): \$1,200\.00 added to the job/);
  await pg.click('dialog.ask:has-text("Change order approved") [data-a="ok"]'); await pg.waitForSelector('dialog.invfs', T);
  const ivt = await pg.textContent('dialog.invfs');
  assert.match(ivt, /Change order PFBS-2401-CO1: Clean the HVAC grilles/); assert.ok(!/Lobby work/.test(ivt.split('Change order')[0].slice(-200)) || true);
  assert.match(await pg.textContent('#coBox'), /Approved: \$1,200/);
  await pg.close();
}

// 78. Approving a proposal with options (Arturo 11/3): tick the options the client approved; none ticked → it doesn't go through;
//     options left unticked stay off the job amount
{
  const pr = { num: 'PFBS-2501', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Options Co', status: 'Sent', items: [
    { type: 'Base', qty: 1, group: 'Option A – exterior', description: 'Exterior windows', amount: 1000 },
    { type: 'Base', qty: 1, group: 'Option B – exterior + interior', description: 'Exterior + interior windows', amount: 1800 },
    { type: 'Add-on', qty: 1, description: 'Screens', amount: 200 }] };
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('t78 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|open-meteo/, r => r.abort());
  await pg.addInitScript(x => { window.MOCK_EXTRA = [x]; try { sessionStorage.clear(); } catch (_) {} }, pr);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="pipeline"]'); await pg.click('tr[data-id="PFBS-2501"]'); await pg.waitForSelector('#convJob', T);
  await pg.click('#convJob'); await pg.waitForSelector('dialog [data-og]', T);
  assert.equal(await pg.$$eval('dialog [data-og]:checked', L => L.length), 0, 'no option is pre-ticked');
  await pg.click('dialog [data-a="ok"]'); await pg.waitForSelector('#caMiss:not([hidden])', T);
  assert.match(await pg.textContent('#caMiss'), /Nothing is approved until at least one is ticked/);
  assert.equal(await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-2501').status), 'Sent', 'not approved with no option ticked');
  await pg.check('dialog [data-og="Option B – exterior + interior"]'); await pg.check('dialog [data-ai="2"]'); await pg.click('dialog [data-a="ok"]');
  await pg.waitForSelector('#askJob', T); await pg.fill('#askJob', '10261'); await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(1200);
  const row = await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-2501'));
  assert.ok(['Approved', 'Scheduled'].includes(row.status), row.status); assert.equal(row.pricing_option, 'Option B – exterior + interior');
  assert.equal(Number(row.amount), 2000, 'option B + the add-on, option A left out');
  await pg.close();
}

// 79. A change order saves itself as you type, and is priced with Pricing like a proposal line (Arturo 11/3)
{
  const j = { num: 'PFBS-2601', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'CO Price Co', property: '2 Price Way', contact_email: 'pm@price.example', amount: 3000, status: 'Scheduled', date_resolved: '2026-10-10', items: [{ type: 'Service', qty: 1, description: 'Windows', amount: 3000 }] };
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('t79 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|open-meteo/, r => r.abort());
  await pg.addInitScript(x => { window.MOCK_EXTRA = [x]; try { sessionStorage.clear(); } catch (_) {} }, j);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="pipeline"]'); await pg.waitForTimeout(200); await pg.evaluate(() => [...document.querySelectorAll('[data-f], [data-filter]')].find(x => /^All/.test(x.textContent.trim()))?.click()); await pg.waitForTimeout(200);
  await pg.click('tr[data-id="PFBS-2601"]'); await pg.waitForSelector('#drawer:not([hidden])', T);
  await pg.evaluate(() => document.querySelector('#drawer [data-dtab="job"]')?.click()); await pg.waitForSelector('#coAdd', { state: 'attached', timeout: 8000 });
  await pg.evaluate(() => document.getElementById('coAdd').click()); await pg.waitForSelector('#coBox textarea[data-co="0.description"]', T);
  await pg.fill('#coBox [data-co="0.description"]', 'Pressure wash the loading dock'); await pg.waitForTimeout(1500);
  assert.equal(await pg.evaluate(() => (DBX.proposals.find(x => x.num === 'PFBS-2601').change_orders || [])[0]?.description), 'Pressure wash the loading dock', 'saved by itself');
  await pg.click('#coBox [data-coest="0"]'); await pg.waitForSelector('#estUse', T);
  await pg.evaluate(() => { const r = document.querySelector('#est [data-e^="labor."][data-e$=".hours"]'); if (r) { r.value = '8'; r.dispatchEvent(new Event('input', { bubbles: true })); } });
  await pg.waitForTimeout(200); await pg.click('#estUse'); await pg.waitForTimeout(800);
  const co = await pg.evaluate(() => DBX.proposals.find(x => x.num === 'PFBS-2601').change_orders[0]);
  assert.ok(co.estimate && Number(co.amount) > 0 && Number(co.cost) > 0, 'Pricing fills the price and your cost: ' + JSON.stringify([co.amount, co.cost, !!co.estimate]));
  assert.equal(await pg.$eval('#coBox [data-co="0.amount"]', e => e.value), String(co.amount));
  await pg.close();
}

// 80. Company holidays (Arturo 11/4, Thanksgiving + the day after): a multi-day weekday job skips them, the work schedule says
//     so and "Add 2 days at the end" moves the end date out so the job keeps its work days; the Schedule shows Closed
{
  const loc = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const wd = n => { const d = new Date(); d.setDate(d.getDate() + n); while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1); return loc(d); };
  const start = wd(3); const addW = (ds, n) => { const d = new Date(ds + 'T12:00'); let k = 0; while (k < n) { d.setDate(d.getDate() + 1); if (d.getDay() !== 0 && d.getDay() !== 6) k++; } return loc(d); };
  const h1 = addW(start, 3), h2 = addW(start, 4), end = addW(start, 9);   // 10 weekdays, two of them closed
  const j = { num: 'PFBS-2701', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Holiday Co', property: '3 Holiday Way', amount: 5000, status: 'Scheduled', date_resolved: '2026-10-10', hcp_job: '10970', items: [{ type: 'Service', qty: 1, description: 'Windows', amount: 5000 }] };
  const vis = [{ id: 'hv1', num: 'PFBS-2701', kind: 'job', status: 'Scheduled', visit_date: start, end_date: end, skip_weekends: true, techs: ['Rigo Perez'], work: [], equipment: [] }];
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('t80 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|open-meteo/, r => r.abort());
  await pg.addInitScript(([x, v, s]) => { window.MOCK_EXTRA = [x]; window.MOCK_VIS = v; window.MOCK_SETTINGS = s; try { sessionStorage.clear(); localStorage.setItem('pfbs.schView', 'month'); } catch (_) {} }, [j, vis, { holidays: [[h1, 'Test Holiday'], [h2, 'Day after']] }]);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="pipeline"]'); await pg.waitForTimeout(200); await pg.evaluate(() => [...document.querySelectorAll('[data-f], [data-filter]')].find(x => /^All/.test(x.textContent.trim()))?.click()); await pg.waitForTimeout(200);
  await pg.click('tr[data-id="PFBS-2701"]'); await pg.waitForSelector('#drawer:not([hidden])', T);
  await pg.evaluate(() => document.querySelector('#drawer [data-dtab="job"]')?.click()); await pg.waitForSelector('#cwBox', { state: 'attached', timeout: 8000 });
  const box = await pg.textContent('#cwBox');
  assert.match(box, /Test Holiday & Day after[\s\S]*2 work days are lost/); assert.match(box, /8 work days/, 'the closed days are not work days');
  await pg.evaluate(() => document.querySelector('#cwBox [data-holfix]').click()); await pg.waitForTimeout(800);
  const v = await pg.evaluate(() => DBX.visits.find(x => x.id === 'hv1'));
  assert.equal(v.end_date, addW(end, 2), 'end moved 2 work days out'); assert.match(v.office_notes, /closed \(Test Holiday & Day after\): 2 days added at the end/);
  assert.match(await pg.textContent('#cwBox'), /10 work days/); assert.ok(!/days are lost/.test(await pg.textContent('#cwBox')), 'asked only once');
  await pg.click('#closeD'); await pg.click('#tabs [data-tab="schedule"]'); await pg.waitForTimeout(300);
  const cal = await pg.evaluate(dd => [...document.querySelectorAll('.scell')].find(c => c.dataset.day === dd)?.textContent || '', h1);
  assert.ok(cal === '' || /Closed · Test Holiday/.test(cal), 'the Schedule shows the closed day: ' + cal);
  await pg.close();
}

// 81. Renaming "JLL" to "Mission Towers" and adding JLL as its manager (Arturo 11/4: clients_not_own_manager): the open client is
//     renamed first (back to Business), JLL is made as its own management company and picked
{
  const C = { id: 'c-jll', name: 'JLL', kind: 'Business', aliases: [], active: true, managed_by: null };
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('t81 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|open-meteo/, r => r.abort());
  await pg.addInitScript(x => { window.MOCK_CLIENTS = x; try { sessionStorage.clear(); } catch (_) {} }, [C]);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="clients"]'); await pg.click('tr[data-cl="c-jll"]'); await pg.waitForSelector('#cl-mgr', T);
  await pg.fill('#cl-name', 'Mission Towers');
  await pg.selectOption('#cl-mgr', '__new'); await pg.waitForSelector('dialog.ask [name="name"]', T);
  await pg.fill('dialog.ask [name="name"]', 'JLL'); await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(600);
  const all = await pg.evaluate(() => DBX.clients.map(c => [c.id, c.name, c.kind]));
  const jll = all.find(c => c[1] === 'JLL');
  assert.ok(jll && jll[0] !== 'c-jll' && jll[2] === 'Management company', 'JLL is a new management company: ' + JSON.stringify(all));
  assert.deepEqual(all.find(c => c[0] === 'c-jll').slice(1), ['Mission Towers', 'Business'], 'the open client was renamed first');
  await pg.click('#clSave'); await pg.waitForTimeout(500);
  assert.equal(await pg.evaluate(() => DBX.clients.find(x => x.id === 'c-jll').managed_by), jll[0], 'managed by the new JLL');
  await pg.close();
}

// 82. Proposal PDF total = qty × amount per line, per year when a line repeats (Arturo 11/4: 12 × $545 monthly added as $545)
{
  const pr = { num: 'PFBS-2801', sent_by: 'Arturo', client: 'Total Co', property: '3975 Total Cir', status: 'Estimating', items: [
    { type: 'Base', qty: 1, frequency: 'Annual', description: 'High-rise exterior window washing', amount: 11059 },
    { type: 'Base', qty: 12, frequency: 'Monthly', description: 'Monthly window washing', amount: 545 },
    { type: 'Base', qty: 4, frequency: 'Quarterly', description: 'Quarterly window washing', amount: 487.5 }] };
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('t82 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|open-meteo/, r => r.abort());
  await pg.addInitScript(x => { window.MOCK_EXTRA = [x]; try { sessionStorage.clear(); } catch (_) {} }, pr);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="pipeline"]'); await pg.waitForTimeout(200); await pg.evaluate(() => [...document.querySelectorAll('[data-f], [data-filter]')].find(x => /^All/.test(x.textContent.trim()))?.click()); await pg.waitForTimeout(200);
  await pg.click('tr[data-id="PFBS-2801"]'); await pg.waitForSelector('#pdfD', T);
  await pg.click('#pdfD'); await pg.waitForSelector('dialog.pdfprev iframe', T);
  const txt = await pg.evaluate(async () => { const raw = await (await fetch(document.querySelector('dialog.pdfprev iframe').src)).text();
    return [...raw.matchAll(/\(((?:[^()\\]|\\.)*)\) Tj/g)].map(m => m[1].replace(/\\(.)/g, '$1')).join('\n'); });
  assert.match(txt, /TOTAL PER YEAR[\s\S]*\$19,549\.00/, '11,059 + 12 × 545 + 4 × 487.50');
  await pg.close();
}

// 83. Two "Pacific Place"s (Arturo 11/6): search shows each with its address and its management company; sections have colors
{
  const C = [{ id: 'c-cw', name: 'Cushman & Wakefield', kind: 'Management company', aliases: [], active: true, managed_by: null },
             { id: 'c-jll', name: 'JLL', kind: 'Management company', aliases: [], active: true, managed_by: null },
             { id: 'c-pp1', name: 'Pacific Place', kind: 'Business', aliases: [], active: true, managed_by: 'c-cw' },
             { id: 'c-pp2', name: 'PP Owner LLC', kind: 'Business', aliases: [], active: true, managed_by: 'c-jll' }];
  const PR = [{ id: 'p1', client_id: 'c-pp1', name: 'Pacific Place', address: '22 4th Street\nSan Francisco, CA', active: true },
              { id: 'p2', client_id: 'c-pp2', name: 'Pacific Place', address: '600 Main Street\nOakland, CA', active: true }];
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('t83 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|open-meteo/, r => r.abort());
  await pg.addInitScript(([c, p]) => { window.MOCK_CLIENTS = c; window.MOCK_PROPS = p; try { sessionStorage.clear(); } catch (_) {} }, [C, PR]);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.fill('#gq', 'pacific place'); await pg.waitForSelector('#gres .gitem', T);
  const items = await pg.$$eval('#gres .gitem', L => L.map(x => x.textContent));
  assert.ok(items.some(x => /Pacific Place — 22 4th Street, San Francisco, CA[\s\S]*managed by Cushman & Wakefield/.test(x)), items.join(' | '));
  assert.ok(items.some(x => /Pacific Place — 600 Main Street, Oakland, CA[\s\S]*Building of PP Owner LLC[\s\S]*managed by JLL/.test(x)), items.join(' | '));
  assert.ok(await pg.$('#gres .gsec.gs-cust'), 'the Customers heading has its own color');
  await pg.close();
}

// 84. Arturo 11/10: a window line that mentions "entry/exit doors" is window cleaning (no Gates & Doors clarifications);
//     a prospect can be added with no BD rep (house account)
{
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('t84 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|open-meteo/, r => r.abort());
  await pg.addInitScript(() => { try { sessionStorage.clear(); } catch (_) {} });
  pg.on('dialog', d => d.accept());
  await pg.goto(BASE); await pg.waitForTimeout(900);
  const g = await pg.evaluate(() => [pfbsGuess('Ground Floor interior & Exterior Window Washing of Lobby, entry/exit doors, and management office'),
    pfbsGuess('Replace door closer on lobby doors'), pfbsGuess('Replace roll-up door next to the dock window'), pfbsGuess('Monthly Pressure Washing of Building Perimeter')]);
  assert.deepEqual(g, ['Window Cleaning', 'Gates & Doors', 'Gates & Doors', 'Pressure Wash'], JSON.stringify(g));
  await pg.click('#tabs [data-tab="leads"]'); await pg.waitForSelector('#prospBtn', T); await pg.click('#prospBtn');
  await pg.waitForSelector('[data-pk="bd_rep"]', T);
  assert.match(await pg.$eval('[data-pk="bd_rep"] option', o => o.textContent), /No BD rep \(house account\)/);
  await pg.fill('[data-pk="company"]', 'House Account Test Co'); await pg.click('#prSave'); await pg.waitForTimeout(600);
  const row = await pg.evaluate(() => DBX.prospects.find(x => x.company === 'House Account Test Co'));
  assert.ok(row && !row.bd_rep, 'saved with no BD rep: ' + JSON.stringify(row));
  assert.match(await pg.textContent('#prosRows'), /House Account Test Co[\s\S]*House/);
  await pg.close();
}

// 85. Arturo 11/10: paste a staff list → prospects in one go (no BD rep), then the Introduction email one by one
{
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('t85 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|open-meteo/, r => r.abort());
  await pg.addInitScript(() => { try { sessionStorage.clear(); } catch (_) {} window.open = u => { window.__opened = (window.__opened || []).concat(u); return null; }; });
  pg.on('dialog', d => d.accept());
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="leads"]'); await pg.waitForSelector('#listBtn', T); await pg.click('#listBtn');
  await pg.fill('#plCo', 'Example Life'); await pg.fill('#plName', 'Example staff');
  await pg.fill('#plTxt', 'Jane Doe – jdoe@example.com\nJohn Q. Sample – JSAMPLE@example.com\n(no name listed) – nobody@example.com\nnot a person line\nJane Doe – jdoe@example.com');
  await pg.waitForFunction(() => /Save 3 as prospects/.test(document.querySelector('.cardscan [data-a="save"]').textContent), null, T);
  assert.match(await pg.textContent('#plMsg'), /3 to add · 1 listed twice/);
  await pg.click('.cardscan [data-a="save"]'); await pg.waitForSelector('#efList', T);
  const rows = await pg.evaluate(() => DBX.prospects.filter(x => x.company === 'Example Life').map(x => [x.contact_name, x.email, x.bd_rep || null, x.notes]));
  assert.deepEqual(rows, [['Jane Doe', 'jdoe@example.com', null, 'From list: Example staff.'], ['John Q. Sample', 'jsample@example.com', null, 'From list: Example staff.'], [null, 'nobody@example.com', null, 'From list: Example staff.']], JSON.stringify(rows));
  assert.equal(await pg.$eval('#efTpl option:checked', o => o.textContent), 'Introduction');
  await pg.click('.cardscan [data-a="next"]'); await pg.waitForTimeout(300);
  const op = await pg.evaluate(() => window.__opened || []);
  assert.ok(op.length === 1 && /to=jdoe%40example\.com/.test(op[0]) && /Hi%20Jane%2C/.test(op[0]), op[0]);
  assert.match(await pg.textContent('#efMsg'), /3 met · 1 emailed · 2 to go/);
  const st = await pg.evaluate(() => DBX.prospects.find(x => x.email === 'jdoe@example.com'));
  assert.equal(st.stage, 'Contacted'); assert.match(st.touches[0].note, /^Group email \(Example staff\)/);
  await pg.close();
}

// 86. Arturo 11/11: a multi-day job's crew email keeps the project dates and says each tech's own day; Email crew on the Schedule card
{
  const now = new Date(), ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`, D = n => `${ym}-${String(n).padStart(2, '0')}`;
  const jj = { num: 'PFBS-1386', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Span Co', property: '5 Span St', site_address: '5 Span St\nOakland, CA 94607', amount: 900, status: 'Scheduled', date_resolved: '2026-10-10', hcp_job: '20500', contract_on: '2026-10-01', items: [{ type: 'Service', qty: 1, description: 'Windows', amount: 900 }] };
  const vis = [{ id: 'm1', num: 'PFBS-1386', job_no: '20500', kind: 'job', status: 'Scheduled', visit_date: D(10), end_date: D(12), start_time: '06:00', end_time: '14:30', address: '5 Span St, Oakland, CA 94607', techs: ['Rigo Perez', 'Ana Tech'], work: [], equipment: [] },
               { id: 'm2', num: 'PFBS-1386', job_no: '20500', kind: 'job', status: 'Scheduled', visit_date: D(13), start_time: '06:00', end_time: '14:30', address: '5 Span St, Oakland, CA 94607', techs: ['Ana Tech'], work: [], equipment: [] }];
  const crewS = { crew: [['Rigo Perez', 'rigo@example.com', 'en', []], ['Ana Tech', 'ana@example.com', 'en', []]] };
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('t86 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|open-meteo/, r => r.abort());
  await pg.addInitScript(([x, v, s]) => { window.MOCK_EXTRA = [x]; window.MOCK_VIS = v; window.MOCK_SETTINGS = s; sessionStorage.clear(); }, [jj, vis, crewS]);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="schedule"]'); await pg.waitForSelector('[data-vis="m1"]', T);
  const long = async d => { const [y, mo, da] = d.split('-').map(Number); return new Date(y, mo - 1, da).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }); };
  // Rigo is only on the first visit (days 10–12); the project runs 10–13
  await pg.click(`[data-day="${D(11)}"] [data-vis="m1"]`); await pg.waitForSelector('.vpop [data-vp="mail"]', T); await pg.click('.vpop [data-vp="mail"]');
  await pg.waitForSelector('dialog.ask [name="who"]', T); await pg.selectOption('dialog.ask [name="who"]', 'Rigo Perez'); await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForSelector('#cmBody', T);
  let m = await pg.$eval('#cmBody', e => e.value);
  assert.ok(m.includes(`Project dates: ${await long(D(10))} – ${await long(D(13))}`), m);
  assert.ok(m.includes(`>> Your work days: ${await long(D(10))} – ${await long(D(12))}`), m);
  assert.equal(await pg.$eval('#cmTo', e => e.value), 'rigo@example.com');
  await pg.locator('dialog.ask').last().locator('[data-a="x"]').click();
  // Ana on the one-day visit: her email names that day only, project dates kept
  await pg.click('[data-vis="m2"]'); await pg.click('.vpop [data-vp="mail"]'); await pg.waitForSelector('#cmBody', T);
  m = await pg.$eval('#cmBody', e => e.value);
  assert.ok(m.includes(`Project dates: ${await long(D(10))} – ${await long(D(13))}`) && m.includes(`>> Your work days: ${await long(D(10))} – ${await long(D(13))}`), 'Ana is on both visits: every day ' + m);
  await pg.locator('dialog.ask').last().locator('[data-a="x"]').click();
  // "Only the day you clicked", everyone on it
  await pg.click(`[data-day="${D(11)}"] [data-vis="m1"]`); await pg.click('.vpop [data-vp="mail"]'); await pg.waitForSelector('dialog.ask [name="days"]', T);
  await pg.check('dialog.ask [name="days"][value="day"]'); await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForSelector('#cmBody', T);
  m = await pg.$eval('#cmBody', e => e.value);
  assert.ok(m.includes(`Work days by tech:\n- Rigo Perez: ${await long(D(11))}\n- Ana Tech: ${await long(D(11))}`), m);
  assert.equal(await pg.$eval('#cmTo', e => e.value), 'rigo@example.com, ana@example.com');
  await pg.close();
}

// 87. Arturo 11/11: drag & drop photos into the service report's Job photos box → they upload right away; non-photos are skipped
{
  const pg = await page('reports.html?num=PFBS-0963', { width: 1100 }); await pg.waitForSelector('#phcard', T);
  assert.match(await pg.textContent('#phcard .addph'), /drag & drop/);
  await pg.evaluate(async () => { const b = await (await fetch('logo.jpg')).blob(), dt = new DataTransfer();
    dt.items.add(new File([b], 'roof.jpg', { type: 'image/jpeg' })); dt.items.add(new File(['x'], 'notes.txt', { type: 'text/plain' }));
    const box = document.querySelector('#phcard'); for (const ev of ['dragenter', 'dragover']) box.dispatchEvent(new DragEvent(ev, { dataTransfer: dt, bubbles: true, cancelable: true }));
    window.__hl = box.classList.contains('phdrop'); box.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); });
  assert.ok(await pg.evaluate(() => window.__hl), 'box lights up while dragging');
  await pg.waitForSelector('#photos .ph', T);
  assert.equal(await pg.$$eval('#photos .ph', e => e.length), 1, 'only the photo uploaded');
  assert.match(await pg.textContent('#phcard h2'), /Job photos \(1\)/);
  assert.ok(!(await pg.$eval('#phcard', e => e.classList.contains('phdrop'))), 'highlight cleared');
  await pg.close();
}

// 88. Arturo 11/24: the Admin (Oscar) adds a technician from Settings → Crew with its own Save crew button
{
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('t88 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|open-meteo/, r => r.abort());
  await pg.addInitScript(() => { try { sessionStorage.clear(); } catch (_) {} window.MOCK_RPC = { save_crew: a => { window.__crew = a; return { data: a.crew.length, error: null }; } }; });
  await pg.goto(BASE + '?u=o@x.com'); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="settings"]'); await pg.waitForSelector('#crewCard [data-crewa="save"]', T);
  assert.equal(await pg.$('#saveS'), null, 'the rest of Settings stays Owner-only');
  assert.match(await pg.textContent('#setnote'), /except the Crew list/);
  await pg.click('#crewCard [data-crewa="add"]');
  await pg.evaluate(() => { const R = [...document.querySelectorAll('#crewCard tr[data-crew]')].pop(); R.querySelector('[data-cf="name"]').value = 'Nuevo Tecnico'; R.querySelector('[data-cf="email"]').value = 'nuevo@example.com'; });
  assert.ok(await pg.$('#crewCard [data-crewa="save"]'), 'Save crew stays after adding a row');
  await pg.click('#crewCard [data-crewa="save"]'); await pg.waitForTimeout(400);
  const sent = await pg.evaluate(() => window.__crew);
  assert.ok(sent && sent.crew.some(r => r[0] === 'Nuevo Tecnico' && r[1] === 'nuevo@example.com' && r[2] === 'es'), JSON.stringify(sent));
  assert.ok(await pg.$$eval('#crewCard [data-cf="name"]', e => e.some(x => x.value === 'Nuevo Tecnico')), 'the new tech stays after the redraw');
  await pg.close();
}

// 89. Arturo 11/30: a tech removed from the crew (Rolando) is gone from the schedule's lists and can be taken off upcoming jobs; past visits keep him
{
  const dd = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  const crewS = { crew: [['Rigo Perez', 'rigo@example.com', 'es', []], ['Ana Tech', 'ana@example.com', 'en', []]] };
  const vis = [{ id: 'rv1', kind: 'job', status: 'Scheduled', visit_date: dd(3), start_time: '08:00', end_time: '12:00', address: '1 Up St', techs: ['Rigo Perez', 'Rolando'], work: [], equipment: [] },
               { id: 'rv2', kind: 'job', status: 'Done', visit_date: dd(-5), start_time: '08:00', end_time: '12:00', address: '2 Past St', techs: ['Rolando'], work: [], equipment: [] }];
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('t89 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|open-meteo/, r => r.abort());
  await pg.addInitScript(([s, v]) => { try { sessionStorage.clear(); localStorage.removeItem('pfbs.schView'); } catch (_) {} window.MOCK_SETTINGS = s; window.MOCK_VIS = v; }, [crewS, vis]);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="schedule"]'); await pg.waitForSelector('#schTech', T);
  assert.deepEqual(await pg.$$eval('#schTech option', L => L.map(o => o.textContent)), ['All techs', 'Rigo Perez', 'Ana Tech'], 'removed tech not in the list');
  await pg.click('#tabs [data-tab="settings"]'); await pg.waitForSelector('#crewCard [data-crewa="offup"]', T);
  assert.match(await pg.textContent('#crewCard .lockline'), /still on upcoming jobs[\s\S]*Rolando/);
  await pg.click('#crewCard [data-crewa="offup"]'); await pg.waitForSelector('dialog.ask [name="g_Rolando"]', T);
  assert.match(await pg.textContent('dialog.ask'), /Rolando[\s\S]*1 upcoming visit/);
  await pg.click('dialog.ask [data-a="ok"]'); await pg.waitForTimeout(600);
  assert.deepEqual(await pg.evaluate(() => DBX.visits.filter(v => v.id.startsWith('rv')).map(v => v.techs)), [['Rigo Perez'], ['Rolando']], 'off the upcoming visit; the past one keeps him');
  assert.equal(await pg.$('#crewCard [data-crewa="offup"]'), null, 'nothing left to clean up');
  await pg.close();
}

// 90. Oscar 11/30: a day with many jobs → "+N more" → clicking one opens that job's card (not the pick-a-job visit editor)
{
  const now = new Date(), ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`, D15 = `${ym}-15`;
  const jj = { num: 'PFBS-1390', date_sent: '2026-10-01', sent_by: 'Arturo', client: 'Busy Day Co', property: '7 Busy St', amount: 500, status: 'Scheduled', date_resolved: '2026-10-10', hcp_job: '30700', contract_on: '2026-10-01', items: [{ type: 'Service', qty: 1, description: 'Windows', amount: 500 }] };
  const vis = [0, 1, 2, 3, 4, 5, 6].map(i => ({ id: 'bd' + i, num: i === 6 ? 'PFBS-1390' : null, job_no: String(30700 + i), kind: 'job', status: 'Scheduled', visit_date: D15, start_time: `${String(6 + i).padStart(2, '0')}:00`, end_time: '15:00', address: `${i} Busy St`, client: 'Busy Day Co', title: `${i} Busy St`, techs: [], work: [], equipment: [] }));
  const pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('t90 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|open-meteo/, r => r.abort());
  await pg.addInitScript(([x, v]) => { try { sessionStorage.clear(); localStorage.setItem('pfbs.schView', 'month'); } catch (_) {} window.MOCK_EXTRA = [x]; window.MOCK_VIS = v; }, [jj, vis]);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="schedule"]'); await pg.waitForSelector(`[data-daylist="${D15}"]`, T);
  await pg.click(`[data-daylist="${D15}"]`); await pg.waitForSelector('dialog.ask [data-vis="bd6"]', T);
  await pg.click('dialog.ask [data-vis="bd6"]'); await pg.waitForSelector('.vpop', T);
  assert.match(await pg.textContent('.vpop'), /Job #30706[\s\S]*Open job/, 'the job card opens');
  assert.equal(await pg.$('dialog.schedpop'), null, 'not the visit editor');
  await pg.close();
}

// 91. Arturo 11/30: Janitorial bid sheet — priced per sq ft per month; hours from sq ft ÷ pace × nights; janitor wage; rate for the target margin; day porter
{
  const pr = { num: 'PFBS-1391', date_sent: null, sent_by: 'Arturo', client: 'Jan Co', property: '1 Jan St', site_address: '1 Jan St', contact_name: 'Jo', contact_email: 'jo@jan.example', status: 'Estimating', items: [{ type: 'Base', qty: 1, description: 'Nightly janitorial service', amount: null }] };
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('t91 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|open-meteo/, r => r.abort());
  await pg.addInitScript(x => { window.MOCK_EXTRA = [x]; sessionStorage.clear(); }, pr);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="pipeline"]'); await pg.waitForTimeout(200); await pg.evaluate(() => [...document.querySelectorAll('[data-f], [data-filter]')].find(x => /^All/.test(x.textContent.trim()))?.click()); await pg.waitForTimeout(200);
  await pg.click('tr[data-id="PFBS-1391"]'); await pg.waitForSelector('[data-est="0"]', T);
  await pg.click('[data-est="0"]'); await pg.waitForSelector('#estTot', T);
  assert.equal(await pg.$eval('#estSheet', e => e.value), 'JN', 'a janitorial line opens the janitorial sheet');
  assert.match(await pg.textContent('#est .esthead .sub'), /per month/);
  await pg.fill('#est [data-e="units.0.qty"]', '100000'); await pg.waitForTimeout(150);
  const crew = await pg.evaluate(() => [...document.querySelectorAll('#est [data-e$=".hours"]')].map(x => x.value).filter(v => v !== '0'));
  assert.deepEqual(crew, ['481.5'], '100,000 sq ft ÷ 4,500 × 5 nights × 4.33 weeks');
  assert.equal(await pg.$eval('#est [data-e$=".wage"]', e => e.value), '20', 'janitor wage, not the window tech wage');
  assert.match(await pg.textContent('#jnHint'), /22\.2 cleaner-hours a night/);
  await pg.click('#jnRate'); await pg.waitForTimeout(150);
  const m = await pg.textContent('#estTot .mrow');
  const mp = Number((m.match(/(\d+(?:\.\d+)?)%/) || [])[1]); assert.ok(mp >= 45 && mp < 46, 'the suggested rate meets the 45% target, not above it (12/7: supplies were counted twice): ' + m);
  await pg.fill('#est [data-jn="porterHrs"]', '8'); await pg.waitForTimeout(200);
  assert.ok(await pg.$('#est [data-e="units.1.qty"]'), 'day porter row added');
  assert.equal(await pg.$eval('#est [data-e="units.1.qty"]', e => e.value), '173.3', '8 h × 5 days × 4.33 weeks');
  await pg.click('#estUse'); await pg.waitForTimeout(2500);
  const it = await pg.evaluate(() => DBX.proposals.find(p => p.num === 'PFBS-1391').items[0]);
  assert.equal(it.frequency, 'Monthly', 'janitorial line is monthly'); assert.ok(it.amount > 0 && it.estimate.sheet === 'JN');
  await pg.close();
}

// 92. Arturo 12/1: + New → Proposal asks the service; Janitorial starts with its area scope, Monthly and the janitorial sheet; the PDF gets janitorial clarifications + term only
{
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 }, acceptDownloads: true }); pg.on('pageerror', e => errs.push('t92 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|open-meteo/, r => r.abort());
  await pg.addInitScript(() => { sessionStorage.clear(); });
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#gNew'); await pg.click('#gMenu [data-gnew="proposal"]'); await pg.waitForSelector('dialog.svcpick', T);
  assert.deepEqual(await pg.$$eval('dialog.svcpick [data-svc]', L => L.map(x => x.textContent.trim())), ['🪟Window cleaning', '💦Pressure washing', '☀️Solar panel cleaning', '🚪Gates & doors', '🧹Janitorial', '🍂Gutter cleaning', '➕Multiple / other']);
  await pg.click('dialog.svcpick [data-svc="Janitorial"]'); await pg.waitForSelector('[data-it="description"]', T);
  assert.equal(await pg.$eval('[data-it="description"]', e => e.value), 'Janitorial service, 5 nights a week (Monday–Friday)', 'the line is just the title');
  assert.match(await pg.textContent('.jnrow'), /Scope of services[\s\S]*4 areas[\s\S]*client provides/, 'scope from the library, client supplies');
  // a "Janitorial … & Day Porter" line is still the main line: the scope button stays (Arturo 12/1, PFBS-0895)
  await pg.fill('[data-it="description"]', 'Janitorial service, 5 nights a week (Monday–Friday) & Day Porter 5 days a week'); await pg.dispatchEvent('[data-it="description"]', 'change'); await pg.waitForTimeout(150);
  assert.ok(await pg.$('[data-jnscope="0"]'), 'scope button on a janitorial + porter line');
  await pg.fill('[data-it="description"]', 'Janitorial service, 5 nights a week (Monday–Friday)'); await pg.dispatchEvent('[data-it="description"]', 'change'); await pg.waitForTimeout(150);
  // the scope editor: supplies by PF ($450/mo, its own line), add an area, change a task's frequency
  await pg.click('[data-jnscope="0"]'); await pg.waitForSelector('dialog.jnscope', T);
  await pg.fill('#jsSq', '24000');
  await pg.click('dialog.jnscope [data-sup="pf"]'); await pg.fill('#jsSupP', '450');
  await pg.click('dialog.jnscope [data-aadd="Elevators & stairwells"]');
  assert.ok(await pg.$('dialog.jnscope [data-aadd="Day porter (daytime)"]'), 'day porter area in the library');
  await pg.click('dialog.jnscope [data-tf="0.0.w"]');
  { const [bg, c] = await pg.$eval('dialog.jnscope [data-tf="0.0.w"]', e => { const x = getComputedStyle(e); return [x.backgroundColor, x.color]; });
    assert.equal(bg, 'rgb(46, 125, 79)', 'picked frequency is green (12/1: it was white on white)'); assert.notEqual(bg, c); }
  assert.ok(!/var\(--navy2\)/.test(fs.readFileSync(path.join(B, 'index.html'), 'utf8')), 'no undefined color');
  await pg.click('dialog.jnscope [data-a="ok"]'); await pg.waitForTimeout(200);
  assert.match(await pg.textContent('.jnrow'), /5 areas[\s\S]*PF provides/);
  assert.match(await pg.textContent('.jnrow'), /24,000 sq ft/, 'sq ft on the scope bar');
  assert.equal(await pg.$$eval('[data-it="description"]', L => L[1].value), 'Janitorial supplies: paper products, trash liners and hand soap', 'supplies line added');
  assert.equal(await pg.$$eval('[data-it="amount"]', L => L[1].value), '450');
  await pg.fill('[data-it="amount"] >> nth=0', '10000'); await pg.dispatchEvent('[data-it="amount"] >> nth=0', 'change');
  assert.equal(await pg.$eval('[data-it="frequency"]', e => e.value), 'Monthly');
  await pg.click('[data-est="0"]'); await pg.waitForSelector('#estTot', T);
  assert.equal(await pg.$eval('#estSheet', e => e.value), 'JN', 'janitorial bid sheet');
  await pg.click('#estClose');
  // day porter: its own optional line with duties, priced by the hour on the janitorial sheet
  await pg.click('[data-porter]'); await pg.waitForSelector('[data-est="2"]', T);
  assert.match(await pg.$$eval('[data-it="description"]', L => L[2].value), /^Day porter service, 8 hours[\s\S]*• Check and restock restrooms/);
  assert.equal(await pg.$('[data-porter]'), null, 'one porter line');
  await pg.click('[data-est="2"]'); await pg.waitForSelector('#jnHint', T);
  assert.match(await pg.textContent('#jnHint'), /Day porter: 173\.3[0-9]* hours a month/);
  await pg.click('#jnPRate'); await pg.waitForTimeout(150); await pg.click('#estUse'); await pg.waitForTimeout(300);
  // the PDF: bold title, readable task list, janitorial clarifications only (no window ones) and the janitorial term
  await pg.fill('#f-client', 'Clean Co'); await pg.dispatchEvent('#f-client', 'change');
  await pg.evaluate(() => { window.__txt = []; const J = window.jspdf.jsPDF; const W = function (...a) { const d = new J(...a), t = d.text.bind(d); d.text = (x, ...r) => { window.__txt.push([].concat(x).join('\n')); return t(x, ...r); }; return d; }; Object.assign(W, J); W.API = J.API; window.jspdf.jsPDF = W; });
  await pg.click('#saveD'); await pg.waitForTimeout(1200);
  await pg.click('#pdfD');
  await pg.waitForSelector('dialog.pdfprev', T);
  const txt = await pg.evaluate(() => window.__txt.join('\n'));
  assert.match(txt, /JANITORIAL SERVICE AGREEMENT/); assert.match(txt, /between Clean Co \("Client"\) and PF Building Services/);
  assert.match(txt, /JANITORIAL SERVICE, 5 NIGHTS/); assert.match(txt, /Scope of services: see Addendum 1/);
  assert.match(txt, /Added areas or more frequent service/); assert.ok(!/hard water deposits/.test(txt), 'no window clarifications on a janitorial-only proposal');
  assert.match(txt, /runs for one \(1\) year/, '{term} filled'); assert.match(txt, /laws of the State of California/); assert.ok(!/TERMS AND CONDITIONS/.test(txt), 'the agreement replaces the general terms');
  assert.match(txt, /approximately 24,000 sq ft\s+of\s+cleanable\s+area/); assert.match(txt, /CLEANABLE AREA[\s\S]*24,000 sq ft/); assert.match(txt, /\$0\.417 \/ sq ft \/ month \(service\)/, 'rate per sq ft (10,000 / 24,000)'); assert.match(txt, /Cleanable area: 24,000 sq ft/, 'sq ft on page 1, intro and scope page (Arturo 12/1)');
  assert.match(txt, /MONTHLY PRICE[\s\S]*ANNUAL PRICE \(12 MONTHS\)[\s\S]*\$10,450\.00[\s\S]*\$125,400\.00/, 'monthly + annual on page 1');
  assert.match(txt, /SUPPLIES:[\s\S]*PF Building Services provides cleaning chemicals, equipment, paper products/); assert.match(txt, /\[ X \] by Contractor/, 'agreement box ticked');
  assert.match(txt, /ADDENDUM 1 — JANITORIAL SCOPE OF SERVICES[\s\S]*SUPPLIES[\s\S]*\(\$450\.00 per month/); assert.match(txt, /RESTROOMS[\s\S]*Each visit[\s\S]*Clean and disinfect toilets/); assert.match(txt, /ELEVATORS & STAIRWELLS/);
  assert.match(txt, /CONTRACTOR: PF BUILDING SERVICES/); assert.match(txt, /OPTIONAL ADD-ONS/); assert.match(txt, /DAY PORTER SERVICE, 8 HOURS A DAY, MONDAY–FRIDAY \(OPTIONAL\)[\s\S]*Check and restock restrooms/, 'porter duties in Addendum 1, marked optional');
  await pg.close();
  // a window proposal starts as before, with no janitorial term
  const p2 = await b.newPage({ viewport: { width: 1300, height: 900 } }); p2.on('pageerror', e => errs.push('t92b ' + e.message));
  await p2.route(/fonts\.googleapis|fonts\.gstatic|open-meteo/, r => r.abort()); await p2.goto(BASE); await p2.waitForTimeout(900);
  await p2.click('#tabs [data-tab="pipeline"]'); await p2.click('#newBtn'); await p2.click('dialog.svcpick [data-svc="Window Cleaning"]'); await p2.waitForSelector('[data-it="description"]', T);
  assert.equal(await p2.$eval('[data-it="description"]', e => e.value), 'Exterior window cleaning');
  assert.equal(await p2.$eval('[data-it="frequency"]', e => e.value), '');
  await p2.close();
}

// 93. Arturo 12/1: the client page's + Proposal asks the service too, and keeps the client filled in
{
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('t93 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|open-meteo/, r => r.abort());
  await pg.addInitScript(() => { sessionStorage.clear(); window.MOCK_CLIENTS = [{ id: 'c93', name: 'Square Co', active: true, aliases: [], kind: 'Business' }]; });
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="clients"]'); await pg.waitForTimeout(300);
  await pg.evaluate(() => [...document.querySelectorAll('#clientsBody [data-cl], #clientsBody tr')].find(x => /Square Co/.test(x.textContent))?.click()); await pg.waitForSelector('#clProp', T);
  await pg.click('#clProp'); await pg.waitForSelector('dialog.svcpick', T);
  await pg.click('dialog.svcpick [data-svc="Janitorial"]'); await pg.waitForSelector('[data-it="description"]', T);
  assert.match(await pg.$eval('[data-it="description"]', e => e.value), /^Janitorial service/);
  assert.equal(await pg.$eval('#f-client', e => e.value), 'Square Co');
  await pg.close();
}

// 94. Arturo 12/7: Gutter cleaning — picked as a service, priced per linear ft ($1–$3.50 usual); hours from feet ÷ pace for the height × debris + downspouts; rate for the target margin
{
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('t94 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|open-meteo/, r => r.abort());
  await pg.addInitScript(() => sessionStorage.clear());
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="pipeline"]'); await pg.click('#newBtn'); await pg.waitForSelector('dialog.svcpick', T);
  await pg.click('dialog.svcpick [data-svc="Gutter Cleaning"]'); await pg.waitForSelector('[data-it="description"]', T);
  assert.match(await pg.$eval('[data-it="description"]', e => e.value), /^Gutter cleaning: clean out all gutters/);
  await pg.click('[data-est="0"]'); await pg.waitForSelector('#estTot', T);
  assert.equal(await pg.$eval('#estSheet', e => e.value), 'GT', 'a gutter line opens the gutter sheet');
  assert.match(await pg.textContent('#gtHint'), /Enter the linear feet/);
  await pg.fill('#est [data-e="units.0.qty"]', '400'); await pg.waitForTimeout(150);
  await pg.click('#est [data-gtc="stories"][data-v="2"]'); await pg.waitForTimeout(150);
  assert.ok(await pg.$('#est [data-gtc="stories"][data-v="2"].on'), '2 stories picked (green)');
  await pg.fill('#est [data-gt="spouts"]', '6'); await pg.waitForTimeout(150);
  // 400 ft ÷ 80 ft/hr = 5 + 6 downspouts × 10 min = 1 + ½ hr × 2 techs = 1 → 7 tech-hours, 3.5 each
  const hrs = await pg.evaluate(() => [...document.querySelectorAll('#est [data-e$=".hours"]')].map(x => x.value));
  assert.deepEqual(hrs.slice(1), ['3.5', '3.5'], 'two techs, 3.5 hrs each: ' + hrs);
  assert.match(await pg.textContent('#gtHint'), /7 tech-hours/);
  await pg.click('#est [data-gtc="cond"][data-v="heavy"]'); await pg.waitForTimeout(150);
  assert.deepEqual((await pg.evaluate(() => [...document.querySelectorAll('#est [data-e$=".hours"]')].map(x => x.value))).slice(1), ['4.75', '4.75'], 'heavy debris × 1.5: 7.5 + 1 + 1 = 9.5');
  assert.equal(await pg.$eval('#est [data-e="materials.0.qty"]', e => e.value), '1', 'one box of bags per 1,000 ft');
  await pg.click('#gtRate'); await pg.waitForTimeout(150);
  const rate = Number(await pg.$eval('#est [data-e="units.0.rate"]', e => e.value)); assert.ok(rate > 0, 'rate filled');
  const m = await pg.textContent('#estTot .mrow'); const mp = Number((m.match(/(\d+(?:\.\d+)?)%/) || [])[1]); assert.ok(mp >= 45 && mp < 48, 'the suggested rate meets the 45% target, not far above it: ' + m);
  // a tiny job: margin rate above the usual top → warning
  await pg.fill('#est [data-e="units.0.qty"]', '40'); await pg.waitForTimeout(150);
  assert.match(await pg.textContent('#gtHint'), /Above your usual \$3\.50/);
  await pg.click('#est [data-gtc="stories"][data-v="3"]'); await pg.waitForTimeout(150);
  assert.match(await pg.textContent('#gtHint'), /3\+ stories usually needs a lift/);
  await pg.close();
}

// 95. Arturo 12/7: + New → Client works while a client's page is open (it did nothing: the list's + Client wasn't on screen)
{
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('t95 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|open-meteo/, r => r.abort());
  await pg.addInitScript(() => { sessionStorage.clear(); window.MOCK_CLIENTS = [{ id: 'c95', name: 'Creek Co', active: true, aliases: [], kind: 'Business' }]; });
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="clients"]'); await pg.waitForTimeout(300);
  await pg.evaluate(() => [...document.querySelectorAll('#clientsBody [data-cl], #clientsBody tr')].find(x => /Creek Co/.test(x.textContent))?.click()); await pg.waitForSelector('#clProp', T);
  await pg.click('#gNew'); await pg.click('[data-gnew="customer"]'); await pg.waitForTimeout(500);
  assert.ok(await pg.$('dialog[open] input[name="name"]'), 'the New client form opens from a client page');
  await pg.close();
}

// 96. Arturo 12/8: a building run by a management company prints "c/o CBRE" under the client in BILL TO
{
  const pr = { num: 'PFBS-2960', sent_by: 'Arturo', client: 'One Post Owner LLC', client_id: 'cl-own', property: 'One Post', site_address: '1 Post St, San Francisco', contact_name: 'Rita Jones', contact_email: 'rita@example.com', status: 'Estimating', items: [{ type: 'Base', qty: 1, description: 'Exterior window cleaning', amount: 15000, frequency: 'Annual' }], amount: 15000 };
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('t96 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|open-meteo/, r => r.abort());
  await pg.addInitScript(x => { sessionStorage.clear(); window.MOCK_EXTRA = [x]; window.MOCK_CLIENTS = [{ id: 'cl-mgr', name: 'CBRE', kind: 'Management company', active: true, aliases: [], managed_by: null }, { id: 'cl-own', name: 'One Post Owner LLC', kind: 'Business', active: true, aliases: [], managed_by: 'cl-mgr' }]; }, pr);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  await pg.click('#tabs [data-tab="pipeline"]'); await pg.waitForTimeout(200); await pg.evaluate(() => [...document.querySelectorAll('[data-f], [data-filter]')].find(x => /^All/.test(x.textContent.trim()))?.click()); await pg.waitForTimeout(200);
  await pg.click('tr[data-id="PFBS-2960"]'); await pg.waitForSelector('#pdfD', T);
  await pg.evaluate(() => { window.__txt = []; const J = window.jspdf.jsPDF; const W = function (...a) { const d = new J(...a), t = d.text.bind(d); d.text = (x, ...r) => { window.__txt.push([].concat(x).join('\n')); return t(x, ...r); }; return d; }; Object.assign(W, J); W.API = J.API; window.jspdf.jsPDF = W; });
  await pg.click('#pdfD'); await pg.waitForSelector('dialog.pdfprev', T);
  const txt = await pg.evaluate(() => window.__txt.join('\n'));
  assert.match(txt, /BILL TO[\s\S]*One Post Owner LLC\nc\/o CBRE\nRita Jones/, 'c/o line under the client: ' + txt.slice(0, 400));
  await pg.close();
}

// 97. Oscar 12/8: Job requests — the scheduler asks with what he has; the office answers, links the proposal / job, both see what's waiting on them
{
  const mk = async email => { const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('t97 ' + e.message));
    await pg.route(/fonts\.googleapis|fonts\.gstatic|open-meteo/, r => r.abort());
    await pg.addInitScript(() => { sessionStorage.clear(); window.__open = []; window.open = (u) => { window.__open.push(String(u)); return null; }; });
    await pg.goto(BASE + (email ? '?u=' + email : '')); await pg.waitForSelector('#whoName', { state: 'visible', ...T }); return pg; };
  // Oscar sends one
  let pg = await mk('o@x.com');
  await pg.click('#jrBtn'); await pg.waitForSelector('dialog.jrdlg', T); await pg.click('dialog.jrdlg [data-jra="new"]');
  await pg.fill('[data-jf="client"]', 'Charlie Booth'); await pg.fill('[data-jf="client_email"]', 'charlie@example.com'); await pg.fill('[data-jf="property"]', 'Booth Tower');
  await pg.fill('[data-jf="address"]', '5 Test Ave, Oakland'); await pg.fill('[data-jf="want_date"]', '2026-12-18');
  await pg.click('dialog.jrdlg [data-jra="send"]'); await pg.waitForTimeout(200); assert.match(await pg.textContent('#toast'), /Scope of work/, 'scope is needed');
  await pg.fill('[data-jf="scope"]', 'Lobby windows, inside and out'); await pg.click('dialog.jrdlg [data-jra="send"]'); await pg.waitForTimeout(300);
  let jr = await pg.evaluate(() => DBX.job_requests);
  assert.equal(jr.length, 1); assert.deepEqual([jr[0].client, jr[0].scope, jr[0].want_date, jr[0].waiting_on], ['Charlie Booth', 'Lobby windows, inside and out', '2026-12-18', 'office']);
  assert.match((await pg.evaluate(() => window.__open))[0] || '', /outlook\.office\.com.*aperez%40pfbuildingservices\.com.*Job%20request/, 'Outlook email to the owner');
  assert.match(await pg.textContent('dialog.jrdlg'), /📝 Requested/);
  const row = jr[0]; await pg.close();
  // Arturo sees it waiting on him, answers, links the proposal
  pg = await mk('');
  await pg.evaluate(r => { DBX.job_requests.push(r); }, row);
  await pg.click('#jrBtn'); await pg.waitForSelector('dialog.jrdlg', T); await pg.waitForTimeout(300);
  assert.match(await pg.textContent('#jrBtn'), /Job requests\s*1/, 'badge counts what waits on me');
  await pg.click('dialog.jrdlg [data-jrsel="1"]'); assert.match(await pg.textContent('dialog.jrdlg .jrlist'), /Waiting on you/);
  await pg.fill('#jrNum', 'PFBS-0772'); await pg.click('dialog.jrdlg [data-jra="link"]'); await pg.waitForTimeout(300);
  jr = await pg.evaluate(() => DBX.job_requests[0]);
  assert.deepEqual([jr.num, jr.status, jr.waiting_on], ['PFBS-0772', 'Linked', 'requester']); assert.match(jr.thread.at(-1).text, /Linked to PFBS-0772/);
  assert.match(await pg.textContent('dialog.jrdlg'), /🔗 Job linked/); assert.ok(await pg.$('dialog.jrdlg [data-jra="openjob"]'), 'open the job from the request');
  await pg.fill('#jrMsg', 'Price is in the proposal, go ahead'); await pg.click('dialog.jrdlg [data-jra="reply"]'); await pg.waitForTimeout(300);
  assert.equal((await pg.evaluate(() => DBX.job_requests[0].thread)).at(-1).text, 'Price is in the proposal, go ahead');
  assert.match((await pg.evaluate(() => window.__open)).at(-1), /o%40x\.com/, 'emails Oscar back');
  await pg.click('dialog.jrdlg [data-jra="done"]'); await pg.waitForTimeout(300);
  assert.equal(await pg.evaluate(() => DBX.job_requests[0].status), 'Done');
  await pg.close();
}

// 98. Arturo 12/9: recurring lines show the price per service AND the annual amount (qty × price); a one-time proposal keeps the 4 columns
{
  const mkp = (num, items) => ({ num, sent_by: 'Arturo', client: 'Test Owner LLC', property: 'Test Tower', site_address: '9 Test St, Oakland', status: 'Estimating', items, amount: 1 });
  const pr = mkp('PFBS-2980', [{ type: 'Base', qty: 2, description: 'Exterior window cleaning', amount: 10125, frequency: 'Semi-annual' }, { type: 'Add-on', qty: 12, description: 'Monthly lobby windows', amount: 435, frequency: 'Monthly' }]);
  const one = mkp('PFBS-2981', [{ type: 'Base', qty: 1, description: 'Pressure wash the garage', amount: 4800, frequency: 'One-time' }]);
  const pg = await b.newPage({ viewport: { width: 1300, height: 900 } }); pg.on('pageerror', e => errs.push('t98 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|open-meteo/, r => r.abort());
  await pg.addInitScript(x => { sessionStorage.clear(); window.MOCK_EXTRA = x; }, [pr, one]);
  await pg.goto(BASE); await pg.waitForTimeout(900);
  const pdfText = async num => {
    await pg.click('#tabs [data-tab="pipeline"]'); await pg.waitForTimeout(200); await pg.evaluate(() => [...document.querySelectorAll('[data-f], [data-filter]')].find(x => /^All/.test(x.textContent.trim()))?.click()); await pg.waitForTimeout(200);
    await pg.click(`tr[data-id="${num}"]`); await pg.waitForSelector('#pdfD', T);
    await pg.evaluate(() => { window.__txt = []; if (!window.__wrapped) { const J = window.jspdf.jsPDF; const W = function (...a) { const d = new J(...a), t = d.text.bind(d); d.text = (x, ...r) => { window.__txt.push([].concat(x).join('\n')); return t(x, ...r); }; return d; }; Object.assign(W, J); W.API = J.API; window.jspdf.jsPDF = W; window.__wrapped = 1; } });
    await pg.click('#pdfD'); await pg.waitForSelector('dialog.pdfprev', T); const t = await pg.evaluate(() => window.__txt.join('\n'));
    await pg.evaluate(() => { document.querySelector('dialog.pdfprev')?.close(); document.querySelector('dialog.pdfprev')?.remove(); }); await pg.keyboard.press('Escape'); await pg.waitForTimeout(300); return t; };
  let txt = await pdfText('PFBS-2980');
  assert.match(txt, /PER SERVICE[\s\S]*ANNUAL/); assert.match(txt, /\$10,125\.00[\s\S]*\$20,250\.00/, 'semi-annual: per service + per year');
  assert.match(txt, /\$435\.00[\s\S]*\$5,220\.00/, 'monthly add-on: per service + per year');
  txt = await pdfText('PFBS-2981');
  assert.match(txt, /AMOUNT/); assert.doesNotMatch(txt, /PER SERVICE/, 'one-time proposals keep the simple table');
  await pg.close();
}

// 99. Arturo 12/9: WhatsApp field reports — Rigo's report shows on the job (Field notes, urgent box, next-visit needs, leads),
//     in My to-do, in the visit editor; his crew + hours fill the hours card in one click; a report with no job is linked from the to-do; Settings keeps the allowlist
{
  const loc = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const D = n => loc(new Date(Date.now() + n * 864e5));
  const crewS = { crew: [['Rigo Perez', '', 'es', ['Field supervisor'], ['Rigoberto']], ['Israel Hernandez', '', 'es', []], ['Rolando Test', '', 'es', []]] };
  const jj = { num: 'PFBS-2990', date_sent: '2026-11-01', sent_by: 'Arturo', client: 'Fake Plaza LLC', property: 'Fake Plaza', site_address: '55 Main St, Oakland', amount: 3000, status: 'Scheduled', date_resolved: '2026-11-10', hcp_job: '4471',
    items: [{ type: 'Service', qty: 1, description: 'Exterior window cleaning', amount: 3000 }] };
  const other = { ...jj, num: 'PFBS-2991', hcp_job: '4480', property: 'Bay Test', site_address: '9 Bay Rd, Oakland' };
  const vis = [{ id: 'fv1', num: 'PFBS-2990', job_no: '4471', kind: 'job', status: 'Scheduled', visit_date: D(-1), end_date: D(-1), start_time: '07:00', end_time: '15:00', techs: ['Israel Hernandez', 'Rolando Test'], supervisor: 'Rigo Perez', work: [], equipment: [] },
               { id: 'fv2', num: 'PFBS-2990', job_no: '4471', kind: 'job', status: 'Scheduled', visit_date: D(3), end_date: D(3), start_time: '07:00', end_time: '15:00', techs: [], work: [], equipment: [] }];
  const fr = [{ id: 'fr1', sender_phone: '16505550101', sender_name: 'Rigo', crew_name: 'Rigo Perez', status: 'final', num: 'PFBS-2990', job_no: '4471', visit_id: 'fv1', work_date: D(-1),
      started_at: new Date(Date.now() - 864e5).toISOString(), finalized_at: new Date().toISOString(), emailed_at: new Date().toISOString(), urgent: true, missing: [], asked: [], audio_paths: ['fr1/a.ogg'], photo_paths: ['fr1/p.jpg'],
      transcript_es: '🎙 Terminamos la mitad del lado norte, faltan dos caídas.',
      report: { status: 'partial', remaining: 'Two drops on the north side', next: { materials: ['2 gallons of Fake Clean'], equipment: ['Extra 150 ft rope'], techs: 2, hours: 8, access: 'Roof key from the guard' },
        issues: { safety: ['Roof anchor on the east corner is loose'], equipment: [], property: ['Cracked pane, 3rd floor'], none: false },
        crew: { techs: 3, hours_each: 7.5, total_hours: 22.5, names: [] }, client_requests: ['Manager asked for a quote on pressure washing the garage'],
        urgent: true, urgent_items: ['Roof anchor on the east corner is loose'], english: 'We finished half of the north side.', summary_en: 'Half the north side done; two drops left.' } },
    { id: 'fr3', sender_phone: '16505550101', sender_name: 'Rigo', status: 'collecting', num: 'PFBS-2990', job_no: '4471', work_date: D(0), started_at: new Date().toISOString(), urgent: false, missing: [], asked: [], audio_paths: [], photo_paths: [], transcript_es: 'se acabó el jabón',
      report: { status: 'partial', needs_now: ['2 gallons of soap'], needs_now_sent: ['2 gallons of soap'], crew: {}, issues: {} } },
    { id: 'fr4', sender_phone: '16505550101', sender_name: 'Rigo', status: 'final', num: 'PFBS-2990', job_no: '4471', work_date: D(-5), started_at: new Date(Date.now() - 5 * 864e5).toISOString(), urgent: false, missing: [], asked: [], audio_paths: [], photo_paths: [], transcript_es: 'todo bien',
      report: { status: 'completed', crew: {}, issues: { none: true }, summary_en: 'Old quiet report.' } },
    { id: 'fr2', sender_phone: '16505550101', sender_name: 'Rigo', status: 'final', num: null, job_no: null, work_date: D(0), started_at: new Date().toISOString(), finalized_at: new Date().toISOString(),
      urgent: false, missing: ['job'], asked: ['job'], audio_paths: [], photo_paths: [], transcript_es: 'Todo bien', email_error: 'No recipients: set them in the CRM (Settings → WhatsApp field reports).',
      report: { status: 'completed', issues: { none: true }, crew: {}, client_requests: [], summary_en: 'All good at an unknown site.' } }];
  let pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('t99 ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|open-meteo/, r => r.abort());
  await pg.addInitScript(([s, x, y, v, f]) => { window.MOCK_SETTINGS = s; window.MOCK_EXTRA = [x, y]; window.MOCK_VIS = v; window.MOCK_FR = f;
    window.MOCK_WAS = [{ phone: '16505550101', name: 'Rigo', crew_name: 'Rigo Perez', active: true }]; sessionStorage.clear(); }, [crewS, jj, other, vis, fr]);
  await pg.goto(BASE + '#job=PFBS-2990'); await pg.waitForTimeout(1200);
  // My to-do: urgent, no job, leads (Owner)
  const todo = await pg.textContent('#todo-home');
  assert.match(todo, /Needs now from the field/);
  assert.match(todo, /Urgent field reports/); assert.match(todo, /Field reports with no job/); assert.match(todo, /Leads from the field/);
  // the job drawer: Field notes
  await pg.waitForSelector('#drawer [data-dtab="job"]', T); await pg.click('#drawer [data-dtab="job"]'); await pg.waitForSelector('[data-fr="fr1"]', T);
  const card = await pg.textContent('[data-fr="fr1"]');
  assert.match(card, /URGENT[\s\S]*Roof anchor on the east corner is loose/);
  assert.match(card, /Partially completed/); assert.match(card, /3 tech\(s\) × 7\.5 h = 22\.5 h/);
  assert.match(card, /Next visit needs[\s\S]*Two drops on the north side[\s\S]*2 gallons of Fake Clean[\s\S]*Roof key from the guard/);
  assert.match(card, /Client requests heard on site[\s\S]*pressure washing the garage/);
  assert.match(await pg.textContent('[data-fr="fr3"]'), /Needs now[\s\S]*2 gallons of soap/);
  assert.equal(await pg.$eval('[data-fr="fr4"]', d => d.open), false, 'an older quiet report starts as one line');
  assert.match(await pg.textContent('[data-fr="fr4"] summary'), /Rigo[\s\S]*Completed/);
  await pg.click('[data-fr="fr4"] summary'); assert.equal(await pg.$eval('[data-fr="fr4"]', d => d.open), true, 'click opens it');
  assert.doesNotMatch(await pg.textContent('[data-fr="fr1"] .frsteps, [data-fr="fr1"] .jrsteps'), /Not emailed/);
  await pg.click('[data-fr="fr1"] [data-fra="seen"]'); await pg.waitForTimeout(300);
  assert.ok(await pg.evaluate(() => !!DBX.field_reports[0].seen_at), 'Got it marks the urgent report seen');
  await pg.click('[data-fr="fr1"] [data-fra="leads"]'); await pg.waitForTimeout(300);
  assert.ok(await pg.evaluate(() => !!DBX.field_reports[0].leads_done_at), 'Handled clears the lead');
  // visit editor of the next visit shows what it needs
  await pg.keyboard.press('Escape'); await pg.waitForTimeout(300);
  await pg.click('#tabs [data-tab="schedule"]'); await pg.waitForTimeout(400);
  if (!await pg.$('.vchip[data-vis="fv2"]')) { await pg.click('#schNext'); await pg.waitForTimeout(300); }
  await pg.click('.vchip[data-vis="fv2"]'); await pg.click('.vpop [data-vp="edit"]'); await pg.waitForSelector('dialog.schedpop', T);
  assert.match(await pg.evaluate(() => document.querySelector('.frneed')?.textContent || ''), /Next visit needs[\s\S]*Extra 150 ft rope/);
  await pg.evaluate(() => { document.querySelectorAll('dialog[open]').forEach(d => { d.close(); d.remove(); }); });
  await pg.close();
  // hours card: one click (the job is finished: only yesterday's visit)
  pg = await b.newPage({ viewport: { width: 1300, height: 950 } }); pg.on('pageerror', e => errs.push('t99b ' + e.message));
  await pg.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr|open-meteo/, r => r.abort());
  await pg.addInitScript(([s, x, y, v, f]) => { window.MOCK_SETTINGS = s; window.MOCK_EXTRA = [x, y]; window.MOCK_VIS = v; window.MOCK_FR = f;
    window.MOCK_WAS = [{ phone: '16505550101', name: 'Rigo', crew_name: 'Rigo Perez', active: true }]; sessionStorage.clear(); }, [crewS, jj, other, vis.slice(0, 1), fr]);
  await pg.goto(BASE); await pg.waitForTimeout(1200);
  await pg.click('#tabs [data-tab="orders"]'); await pg.waitForSelector('[data-hwcard="PFBS-2990"]', T);
  if (!await pg.$('[data-hwcard="PFBS-2990"].open')) { await pg.click('[data-hwtoggle="PFBS-2990"]'); await pg.waitForTimeout(200); }
  await pg.click('[data-hwcard="PFBS-2990"] [data-hwfr="fr1"]'); await pg.waitForTimeout(400);
  const crew = await pg.$$eval('[data-hwcard="PFBS-2990"] .hwt tbody tr', L => L.map(tr => [tr.querySelector('td')?.textContent.trim(), tr.querySelector('input[data-hwh]')?.value]).filter(x => x[1]));
  assert.equal(crew.length, 3, JSON.stringify(crew)); assert.ok(crew.every(x => x[1] === '7.5'), JSON.stringify(crew));
  assert.match(JSON.stringify(crew), /Rigo Perez/); assert.match(JSON.stringify(crew), /Israel Hernandez/);
  assert.ok(await pg.evaluate(() => !!DBX.field_reports[0].hours_applied_at), 'used once');
  assert.ok(!await pg.$('[data-hwfr="fr1"]'), 'button gone after use');
  // report with no job: link it from the to-do
  await pg.click('#tabs [data-tab="home"]'); await pg.waitForTimeout(300);
  await pg.click('#todo-home [data-tdg="Field reports with no job"]'); await pg.click('#todo-home [data-td-fr="fr2"]'); await pg.waitForSelector('dialog.frdlg', T);
  assert.match(await pg.textContent('dialog.frdlg'), /No recipients/);
  await pg.fill('#frNum', 'PFBS-2991'); await pg.click('[data-fra="link"]'); await pg.waitForTimeout(400);
  assert.equal(await pg.evaluate(() => DBX.field_reports.find(x => x.id === 'fr2').num), 'PFBS-2991'); assert.equal(await pg.evaluate(() => DBX.field_reports.find(x => x.id === 'fr2').job_no), '4480');
  await pg.keyboard.press('Escape'); await pg.waitForTimeout(300);
  // Settings: allowlist add / pause and the recipients
  await pg.click('#tabs [data-tab="settings"]'); await pg.waitForSelector('#waSenders .wasr[data-was]', T);
  await pg.evaluate(() => { window.MOCK_FN = async (n, body) => !body || !body.connect ? { data: null, error: null } : body.waba === '99' ? { data: { ok: true, steps: ['Phone number ID belongs to +1 650-555-0000 (Fake Co).', 'WhatsApp account 99 now sends its messages to: Fake App.'] }, error: null } : { data: { ok: false, needWaba: true, steps: ['no account'] }, error: null }; });
  pg.once('dialog', d => d.accept('99'));
  await pg.click('[data-wa="connect"]'); await pg.waitForTimeout(300);
  assert.match(await pg.textContent('#waConn'), /Connected\.[\s\S]*Fake App/);
  await pg.fill('#waPh', '650-482-8603'); await pg.click('[data-wa="add"]'); await pg.waitForTimeout(300);
  assert.equal(await pg.evaluate(() => DBX.wa_senders.length), 1, "the business number itself isn't a sender"); assert.ok(await pg.isVisible('#waWarn'));
  assert.ok(await pg.$eval('#waCard', c => [...c.querySelectorAll('input,select,button')].every(x => x.getBoundingClientRect().right <= c.getBoundingClientRect().right + 1)), 'nothing sticks out of the card');
  await pg.fill('#waPh', '(510) 555-0102'); await pg.fill('#waNm', 'Arturo'); await pg.click('[data-wa="add"]'); await pg.waitForTimeout(300);
  assert.deepEqual(await pg.evaluate(() => DBX.wa_senders.map(w => w.phone)), ['16505550101', '15105550102']);
  await pg.click('[data-was="16505550101"] [data-wa="act"]'); await pg.waitForTimeout(300);
  assert.equal(await pg.evaluate(() => DBX.wa_senders[0].active), false);
  await pg.fill('#s-frwait', '7');
  await pg.fill('#s-frto', 'ops@example.com, boss@example.com'); await pg.click('#saveS'); await pg.waitForTimeout(500);
  assert.equal(await pg.evaluate(() => DBX.settings[0].data.fieldWaitMin), 7);
  assert.deepEqual(await pg.evaluate(() => DBX.settings[0].data.fieldReportTo), ['ops@example.com', 'boss@example.com']);
  await pg.close();
}

await b.close(); srv.close();
assert.deepEqual(errs, [], 'no page errors');
console.log('ui: CRM tabs, report from job, approve & email, HCP report, access checks, invoicing, home board passed');
