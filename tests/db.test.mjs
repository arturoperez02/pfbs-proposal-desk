// Database tests: runs every sql/ update in order (twice, to prove they are safe to re-run) on an in-memory Postgres,
// then checks the service report functions and permissions. Made-up data only.
import { PGlite } from '@electric-sql/pglite'; import fs from 'fs'; import path from 'path'; import assert from 'node:assert/strict'; import { fileURLToPath } from 'url';
const T = path.dirname(fileURLToPath(import.meta.url)), R = path.join(T, '..', 'sql');
const strip = t => t.replace(/notify pgrst, 'reload schema';/g, '');
const db = new PGlite();
await db.exec(`create schema auth; create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true),''),'{}')::jsonb $$;
create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt()->>'sub','')::uuid $$; create role authenticated; create role anon; grant usage on schema public, auth to authenticated, anon;
create table auth.users(id uuid primary key, email text);
create table auth.mfa_factors(id uuid primary key default gen_random_uuid(), user_id uuid, status text, factor_type text);
create schema storage; create table storage.buckets(id text primary key, name text, public boolean); create table storage.objects(id serial, bucket_id text, name text, owner uuid, metadata jsonb); alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql immutable as $$ select string_to_array(name, '/') $$;`);
await db.exec(strip(fs.readFileSync(path.join(R, '001_schema.sql'), 'utf8')));
await db.exec(fs.readFileSync(path.join(T, 'fixtures', 'seed.sql'), 'utf8'));
await assert.rejects(db.exec(strip(fs.readFileSync(path.join(R, '017_service_reports.sql'), 'utf8'))), /Run updates 007 to 016 first/, '017 must refuse to run early');
const files = fs.readdirSync(R).filter(f => /^\d{3}_.*\.sql$/.test(f) && f !== '001_schema.sql').sort();
for (const pass of [1, 2]) for (const f of files) { try { await db.exec(strip(fs.readFileSync(path.join(R, f), 'utf8'))); } catch (e) { assert.fail(`${f} (run ${pass}): ${e.message}`); } }
const one = async s => (await db.query(s)).rows[0];
const tok = (await one(`select token from integration_keys`)).token;
const zap = async o => (await one(`select zap_report_job('${JSON.stringify({ token: tok, ...o }).replace(/'/g, "''")}'::jsonb) r`)).r;

await assert.rejects(db.query(`select zap_report_job('{"token":"wrong"}')`), undefined, 'bad token refused');
await db.exec(`update proposals set status='Scheduled', site_address='2150 Webster St\nOakland, CA', hcp_job='60123' where num='PFBS-0775'`);
let r = await zap({ job_id: '9001', street: '100 Main St', notes: 'see PFBS 776' });
assert.equal(r.num, 'PFBS-0776', 'links by PFBS number in the text');
assert.equal((await zap({ job_id: '9001' })).duplicate, true, 'same HCP job twice → one report');
assert.equal((await zap({ job_id: '9002', job_number: '60123' })).num, 'PFBS-0775', 'links by HCP job #');
r = await zap({ job_id: '9003', street: '2150 Webster Street', city: 'Oakland', client: 'Demo Client' });
assert.equal(r.num, 'PFBS-0775'); assert.equal(r.matched_by, 'address', 'links by street address');
assert.equal((await zap({ job_id: '9004', street: '21500 Webster St' })).num, null, 'different house number does not link');
assert.equal((await one(`select count(*)::int c from service_reports where doc->'_raw' ? 'token'`)).c, 0, 'token never stored');

await db.exec(`select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000001","email":"aperez@pfbuildingservices.com"}',false); set role authenticated;`);
assert.equal((await one(`select count(*)::int c from service_reports`)).c, 4, 'owner sees reports');
assert.deepEqual((await one(`select save_crew_leads('["Rigo"," Baldemar ","","Rigo"]') c`)).c, ['Baldemar', 'Rigo']);
await assert.rejects(db.query(`select * from private_settings`), undefined, 'private settings not readable');
const id = (await one(`select id from service_reports where num='PFBS-0775' limit 1`)).id;
await db.query(`select report_approved('${id}','https://example.test/r')`);
await db.exec('reset role');
assert.ok((await one(`select report_sent_on from proposals where num='PFBS-0775'`)).report_sent_on, 'approving marks the job');
await db.exec(`insert into team_members(email,name,role) values ('e@x.com','Test Est','Estimator') on conflict do nothing;
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000002","email":"e@x.com"}',false); set role authenticated;`);
assert.equal((await one(`select count(*)::int c from service_reports`)).c, 0, 'estimators cannot see reports');
await db.exec(`reset role; set role anon; select set_config('request.jwt.claims','{}',false)`);
await assert.rejects(db.query(`select * from service_reports`), undefined, 'anonymous blocked');
console.log(`db: all ${files.length} updates ran twice; service report checks passed`);

// ---------- invoicing (update 018) ----------
{
  const q1 = async s => (await db.query(s)).rows[0];
  await db.exec(`reset role; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000001","email":"aperez@pfbuildingservices.com"}',false); set role authenticated;`);
  await db.query(`select set_next_invoice_no(1525)`);
  assert.equal(Number((await q1(`select next_invoice_no() n`)).n), 1525, 'numbering continues from HCP');
  await db.exec(`reset role`); await db.exec(`update proposals set status='Scheduled', date_paid=null where num='PFBS-0778'`);
  await db.exec(`select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000001","email":"aperez@pfbuildingservices.com"}',false); set role authenticated;`);
  const inv = await q1(`insert into invoices(num, items, bill_to) values ('PFBS-0778', '[{"description":"Window cleaning","amount":1000},{"description":"Lift","amount":"500.50"}]', '{"name":"Demo"}') returning id, inv_no, total, due_date, invoice_date, status`);
  assert.equal(Number(inv.inv_no), 1525); assert.equal(Number(inv.total), 1500.5, 'total from line items'); assert.equal(inv.status, 'Draft');
  assert.equal((inv.due_date - inv.invoice_date) / 864e5, 30, 'Net 30 due date');
  await assert.rejects(db.query(`update invoices set paid = 1500.5 where id='${inv.id}'`).then(async () => { if (Number((await q1(`select paid from invoices where id='${inv.id}'`)).paid) !== 0) throw new Error('paid changed'); throw new Error('ok-no-change'); }), /ok-no-change/, 'paid cannot be typed in');
  await db.query(`update invoices set status='Sent', sent_to='ap@example.com' where id='${inv.id}'`);
  await db.exec('reset role'); assert.equal((await q1(`select status from proposals where num='PFBS-0778'`)).status, 'Invoiced', 'sending moves the job to Invoiced');
  await db.exec(`set role authenticated`);
  await db.query(`insert into invoice_payments(invoice_id, amount, method, received_on) values ('${inv.id}', 1000, 'Check', '2026-10-20')`);
  let i2 = await q1(`select status, paid from invoices where id='${inv.id}'`); assert.equal(i2.status, 'Sent'); assert.equal(Number(i2.paid), 1000, 'partial payment');
  await db.exec('reset role'); assert.equal((await q1(`select status from proposals where num='PFBS-0778'`)).status, 'Invoiced', 'partial does not mark Paid');
  await db.exec(`set role authenticated`);
  await assert.rejects(db.query(`update invoice_payments set amount=5 where invoice_id='${inv.id}'`), /cannot be edited/);
  await assert.rejects(db.query(`delete from invoice_payments where invoice_id='${inv.id}'`), undefined, 'payments cannot be deleted');
  await db.query(`insert into invoice_payments(invoice_id, amount, method, received_on) values ('${inv.id}', 500.50, 'ACH', '2026-10-25')`);
  i2 = await q1(`select status, paid from invoices where id='${inv.id}'`); assert.equal(i2.status, 'Paid');
  await db.exec('reset role'); const pr = await q1(`select status, date_paid from proposals where num='PFBS-0778'`);
  assert.equal(pr.status, 'Paid'); assert.equal(pr.date_paid.toISOString().slice(0, 10), '2026-10-25', 'date paid = last payment received');
  await db.exec(`set role authenticated`);
  await assert.rejects(db.query(`update invoices set status='Void', void_reason='x' where id='${inv.id}'`), /Void the payments first/);
  const pid = (await q1(`select id from invoice_payments where invoice_id='${inv.id}' and amount=500.50`)).id;
  await assert.rejects(db.query(`update invoice_payments set voided=true where id=${pid}`), /reason/);
  await db.query(`update invoice_payments set voided=true, void_reason='bounced' where id=${pid}`);
  i2 = await q1(`select status, paid from invoices where id='${inv.id}'`); assert.equal(i2.status, 'Sent'); assert.equal(Number(i2.paid), 1000, 'void payment reopens balance');
  await assert.rejects(db.query(`delete from invoices where id='${inv.id}'`), undefined, 'invoices cannot be deleted');
  await assert.rejects(db.query(`select set_next_invoice_no(1000)`), /higher than 1525/);
  const n2 = await q1(`insert into invoices(num, items) values ('PFBS-0778','[{"amount":10}]') returning id, inv_no`); assert.equal(Number(n2.inv_no), 1526);
  await db.query(`update invoices set status='Void', void_reason='duplicate' where id='${n2.id}'`);
  await assert.rejects(db.query(`update invoices set status='Draft' where id='${n2.id}'`), /cannot be reopened/);
  await db.exec(`reset role; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000002","email":"e@x.com"}',false); set role authenticated;`);
  assert.equal((await q1(`select count(*)::int c from invoices`)).c, 0, 'estimators cannot see invoices');
  await db.exec('reset role');
  const bk = await q1(`select backup_json() b`); assert.ok(bk.b.invoices.length === 2 && bk.b.invoice_payments.length === 2, 'backup has invoices');
  console.log('db: invoicing checks passed');
}

// ---------- clients (update 019) ----------
{
  const q1 = async s => (await db.query(s)).rows[0];
  await db.exec('reset role');
  assert.equal((await q1(`select pfbs_addr_key('2150 Webster Street, Oakland, CA') k`)).k, '2150 WEBSTER ST');
  assert.equal((await q1(`select pfbs_addr_key('100 Village Ln.\nFoster City') k`)).k, '100 VILLAGE LN');
  await db.exec(`update proposals set client='Acme Property Group', site_address='100 Test Plaza\nOakland, CA' where num='PFBS-0772'`);
  await db.exec(`select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000001","email":"aperez@pfbuildingservices.com"}',false); set role authenticated;`);
  const payload = { clients: [
    { name: 'Acme Property Group', aliases: ['Acme Tower'], po_required: true, billing_email: 'ap@acme.example', billing_address: '1 Billing Way\nOakland, CA',
      contacts: [{ name: 'Pat Demo', email: 'pat@acme.example', role: 'Property Manager' }, { name: 'Pat Demo', email: 'PAT@acme.example' }],
      properties: [{ name: 'Acme Tower', address: '100 Test Plaza, Oakland, CA 94612' }, { name: 'Acme Tower', address: '100 Test Plaza' }, { name: 'Annex', address: '200 Test Plaza' }] },
    { name: 'Jo Homeowner', kind: 'Homeowner', contacts: [{ name: 'Jo Homeowner', phone: '5105550000' }], properties: [{ address: '9 Home Ct' }] } ] };
  let r = (await q1(`select import_clients('${JSON.stringify(payload)}'::jsonb) r`)).r;
  assert.deepEqual([r.clients_new, r.clients_updated, r.contacts_new, r.properties_new], [2, 0, 2, 3], 'dedupes contacts by email and properties by address');
  assert.ok(r.proposals_linked_to_client >= 1 && r.proposals_linked_to_property >= 1, 'existing proposals linked');
  r = (await q1(`select import_clients('${JSON.stringify(payload)}'::jsonb) r`)).r;
  assert.deepEqual([r.clients_new, r.clients_updated, r.contacts_new, r.properties_new], [0, 2, 0, 0], 'importing twice adds nothing');
  const c = await q1(`select po_required, billing_email, (select count(*)::int from client_contacts where client_id=c.id and is_primary) prim from clients c where name='Acme Property Group'`);
  assert.equal(c.po_required, true); assert.equal(c.prim, 1, 'one primary contact');
  await assert.rejects(db.query(`insert into clients(name) values ('  acme property group ')`), /unique|duplicate/i, 'no duplicate client names');
  await db.exec(`reset role; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000002","email":"e@x.com"}',false); set role authenticated;`);
  assert.ok((await q1(`select count(*)::int c from clients`)).c >= 2, 'estimators can see clients');
  await db.query(`insert into clients(name) values ('New From Estimator')`);
  await assert.rejects(db.query(`select import_clients('{}'::jsonb)`), /owner or admin/);
  await assert.rejects(db.query(`delete from clients where name='New From Estimator'`).then(async () => { if ((await q1(`select count(*)::int c from clients where name='New From Estimator'`)).c) throw new Error('kept'); }), /kept/, 'only the owner deletes');
  await db.exec('reset role');
  console.log('db: clients checks passed');
}

// ---------- schedule (update 020) ----------
{
  const q1 = async s => (await db.query(s)).rows[0];
  await db.exec(`reset role; update proposals set status='Approved' where num='PFBS-0779'`);
  await db.exec(`select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000001","email":"aperez@pfbuildingservices.com"}',false); set role authenticated;`);
  const s = await q1(`insert into visit_series(num, rule, starts) values ('PFBS-0779','{"every":3,"unit":"month","mode":"nth","nth":1,"weekday":2}','2026-11-03') returning id, created_by`);
  assert.equal(s.created_by, 'Arturo');
  await db.query(`insert into visits(num, series_id, occ_date, visit_date, techs) values ('PFBS-0779','${s.id}','2026-11-03','2026-11-03','{Rigo,Baldemar}')`);
  await db.exec('reset role'); assert.equal((await q1(`select status from proposals where num='PFBS-0779'`)).status, 'Scheduled', 'first visit schedules an approved job');
  await assert.rejects(db.query(`insert into visits(visit_date, end_date) values ('2026-11-05','2026-11-04')`), /check/i, 'end after start');
  await db.exec(`select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000002","email":"e@x.com"}',false); set role authenticated;`);
  assert.equal((await q1(`select count(*)::int c from visits`)).c, 1, 'everyone can see the schedule');
  await assert.rejects(db.query(`insert into visits(visit_date) values ('2026-11-10')`), /row-level security|policy/i, 'only the office schedules');
  await db.exec('reset role');
  assert.equal((await q1(`select jsonb_array_length(backup_json()->'visits') n`)).n, 1);
  console.log('db: schedule checks passed');
}

// ---------- money (update 021) ----------
{
  const q1 = async s => (await db.query(s)).rows[0];
  await db.exec(`reset role; update proposals set hcp_job='10155', status='Invoiced' where num='PFBS-0780'; insert into team_members(email,name,role) values ('acct@x.com','Book Keeper','Accountant') on conflict do nothing;`);
  await db.exec(`select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000001","email":"aperez@pfbuildingservices.com"}',false); set role authenticated;`);
  const pl = { invoices: [{ inv_no: '1500', customer: 'Acme Property Group', amount_due: '$720.00', due_date: '2026-09-09 12:00:00 -0700', job_no: '10155' }, { inv_no: '1501', customer: 'Nobody', amount_due: '$0.00' }, { inv_no: '1502', customer: 'Someone New', amount_due: '1,200.50', due_date: '2026-11-05' }] };
  let r = (await q1(`select import_hcp_invoices('${JSON.stringify(pl)}'::jsonb) r`)).r;
  assert.deepEqual([r.imported, r.skipped, r.linked_to_jobs], [2, 1, 1]);
  r = (await q1(`select import_hcp_invoices('${JSON.stringify(pl)}'::jsonb) r`)).r; assert.equal(r.imported, 0, 'importing twice adds nothing');
  const i = await q1(`select status, total, due_date, source, num, bill_to->>'name' n from invoices where inv_no=1500`);
  assert.deepEqual([i.status, Number(i.total), i.due_date.toISOString().slice(0, 10), i.source, i.num, i.n], ['Sent', 720, '2026-09-09', 'hcp', 'PFBS-0780', 'Acme Property Group']);
  assert.ok(Number((await q1(`select next_invoice_no() n`)).n) > 1526, 'numbering stays ahead of imported numbers');
  await db.exec(`reset role; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000003","email":"acct@x.com"}',false); set role authenticated;`);
  assert.ok((await q1(`select count(*)::int c from invoices`)).c >= 3, 'accountant sees invoices');
  assert.equal(await db.query(`select count(*)::int c from proposals`).then(r => r.rows[0].c, () => 0), 0, 'accountant does not see proposals');
  const id = (await q1(`select id from invoices where inv_no=1500`)).id;
  await db.query(`insert into invoice_payments(invoice_id, amount, method, received_on) values ('${id}', 720, 'Check', '2026-10-01')`);
  assert.equal((await q1(`select status from invoices where inv_no=1500`)).status, 'Paid', 'accountant records payments');
  await assert.rejects(db.query(`select import_hcp_invoices('{}'::jsonb)`), /owner or admin/);
  await db.exec('reset role');
  console.log('db: money checks passed');
}

// ---------- job numbers, invoices close visits, property contacts (update 022) ----------
{
  const q1 = async s => (await db.query(s)).rows[0];
  await db.exec(`reset role; update proposals set hcp_job='10200', status='Scheduled' where num='PFBS-0781'`);
  await db.exec(`select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000001","email":"aperez@pfbuildingservices.com"}',false); set role authenticated;`);
  let v = await q1(`insert into visits(num, visit_date) values ('PFBS-0781','2026-10-05') returning job_no`);
  assert.equal(v.job_no, '10200', 'before switch-over: the HCP job #');
  assert.equal((await q1(`select next_job_no() n`)).n, null);
  await db.query(`select set_next_job_no(10300)`);
  v = await q1(`insert into visits(num, visit_date) values ('PFBS-0781','2026-10-20') returning job_no`); assert.equal(v.job_no, '10300', 'after: CRM numbers');
  v = await q1(`insert into visits(num, visit_date) values ('PFBS-0781','2026-11-20') returning job_no`); assert.equal(v.job_no, '10301');
  assert.equal((await q1(`insert into visits(kind, title, visit_date) values ('event','Site walk','2026-10-21') returning job_no`)).job_no, null, 'events get no job #');
  await assert.rejects(db.query(`select set_next_job_no(10000)`), /higher than 10301/);
  const inv = await q1(`insert into invoices(num, items, service_date) values ('PFBS-0781','[{"amount":100}]','2026-10-20') returning id`);
  await db.query(`update invoices set status='Sent' where id='${inv.id}'`);
  const st = (await db.query(`select visit_date::text d, status from visits where num='PFBS-0781' order by visit_date`)).rows.map(r => r.d + ' ' + r.status);
  assert.deepEqual(st, ['2026-10-05 Done', '2026-10-20 Done', '2026-11-20 Scheduled'], 'sent invoice closes visits up to the service date');
  // property contact on import
  const pl = { clients: [{ name: 'Bayshore Owner LLC', contacts: [{ name: 'Rich Demo', email: 'rich@demo.example', hcp_id: '777' }], properties: [{ address: '1699 Demo Hwy', contact_hcp_id: '777' }] }] };
  await db.query(`select import_clients('${JSON.stringify(pl)}'::jsonb)`);
  assert.equal((await q1(`select c.name from properties p join client_contacts c on c.id=p.contact_id where p.address='1699 Demo Hwy'`)).name, 'Rich Demo', 'property linked to its manager');
  await db.exec('reset role');
  console.log('db: job numbers & property contacts passed');
}
// ---------- job # at approval (update 023) ----------
{
  const q1 = async s => (await db.query(s)).rows[0];
  await db.exec(`select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000001","email":"aperez@pfbuildingservices.com"}',false); set role authenticated;`);
  await db.exec(`reset role; update proposals set status='Sent', hcp_job=null where num in ('PFBS-0782','PFBS-0783')`);
  await db.exec(`update proposals set status='Approved' where num='PFBS-0782'`);
  const jn = (await q1(`select hcp_job from proposals where num='PFBS-0782'`)).hcp_job;
  assert.ok(/^\d+$/.test(jn) && Number(jn) >= 10302, 'approval gives the job its number: ' + jn);
  await db.exec(`update proposals set status='Approved', hcp_job='99999' where num='PFBS-0783'`);
  assert.equal((await q1(`select hcp_job from proposals where num='PFBS-0783'`)).hcp_job, '99999', 'a typed job # is kept');
  const a = await q1(`insert into visits(num, visit_date) values ('PFBS-0782','2026-12-01') returning job_no`);
  const b2 = await q1(`insert into visits(num, visit_date) values ('PFBS-0782','2027-03-01') returning job_no`);
  assert.equal(a.job_no, jn, 'first visit = the job #'); assert.ok(b2.job_no !== jn && Number(b2.job_no) > Number(jn), 'next recurring visit gets its own #');
  console.log('db: job # at approval passed');
}
// ---------- on hold (update 024) ----------
{
  await db.exec(`reset role; update proposals set on_hold_since='2026-10-12', on_hold_reason='Client paused' where num='PFBS-0782'`);
  const r = (await db.query(`select status, on_hold_reason from proposals where num='PFBS-0782'`)).rows[0];
  assert.equal(r.on_hold_reason, 'Client paused'); assert.equal(r.status, 'Scheduled', 'hold keeps the status');
  console.log('db: on hold passed');
}
// ---------- give an old approved job its job # (update 024) ----------
{
  const q1 = async x => (await db.query(x)).rows[0];
  await db.exec(`reset role; update private_settings set value='off' where key='crm_job_numbers'; update proposals set status='Approved', hcp_job=null where num='PFBS-0784'`);
  await db.exec(`insert into visits(num, visit_date) values ('PFBS-0784','2026-12-02'), ('PFBS-0784','2027-01-02')`);
  assert.equal((await q1(`select hcp_job from proposals where num='PFBS-0784'`)).hcp_job, null, 'no number while numbering is off');
  await db.exec(`update private_settings set value='on' where key='crm_job_numbers'`);
  await db.exec(`select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000001","email":"aperez@pfbuildingservices.com"}',false); set role authenticated;`);
  const jn = (await q1(`select assign_job_no('PFBS-0784') j`)).j;
  assert.ok(/^\d+$/.test(jn), 'gets a number: ' + jn);
  assert.equal((await q1(`select assign_job_no('PFBS-0784') j`)).j, jn, 'asking twice keeps the same number');
  await db.exec(`reset role`);
  const vs = (await db.query(`select job_no from visits where num='PFBS-0784' order by visit_date`)).rows.map(r => r.job_no);
  assert.equal(vs[0], jn, 'first visit gets the job #'); assert.ok(vs[1] && vs[1] !== jn, 'later visit gets its own');
  await db.exec(`update proposals set status='Sent', hcp_job=null where num='PFBS-0785'`);
  await db.exec(`select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000001","email":"aperez@pfbuildingservices.com"}',false); set role authenticated;`);
  await assert.rejects(db.query(`select assign_job_no('PFBS-0785')`), /Approve the proposal first/, 'not approved: refused');
  await db.exec('reset role');
  console.log('db: give a job its # passed');
}
// ---------- KitTracker reads the schedule (update 025) ----------
{
  const claims = e => `select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-0000000000aa","email":"${e}"}',false); set role authenticated;`;
  await db.exec(`reset role; update proposals set items='[{"type":"Service","description":"Exterior windows\\nall elevations","group":"A"},{"type":"Service","description":"Option B line","group":"B"},{"type":"Add-on","description":"Gutter","accepted":true},{"type":"Add-on","description":"Skylights"}]'::jsonb, pricing_option=null where num='PFBS-0784'`);
  await db.exec(`update visits set visit_date=current_date + 2, techs='{Rigo}', work='{Pressure Washing}' where num='PFBS-0784' and visit_date='2026-12-02'`);
  await db.exec(claims('warehouse@example.com'));
  await assert.rejects(db.query(`select warehouse_jobs(14)`), /not set up for the warehouse/, 'unknown login refused');
  await assert.rejects(db.query(`select * from proposals limit 1`).then(r => { if (r.rows.length) throw new Error('leak'); throw new Error('none'); }), /none|permission/, 'warehouse login sees no proposals');
  await db.exec(`reset role; insert into warehouse_logins(email) values ('warehouse@example.com') on conflict do nothing`);
  await db.exec(claims('warehouse@example.com'));
  const L = (await db.query(`select warehouse_jobs(14) j`)).rows[0].j;
  await db.exec('reset role');
  const x = L.find(v => v.num === 'PFBS-0784');
  assert.ok(x && x.job_no && x.techs[0] === 'Rigo' && x.work[0] === 'Pressure Washing', 'visit in the feed with job #, techs, work');
  assert.deepEqual(x.scope, ['Exterior windows', 'Gutter'], 'scope = first option + accepted add-ons, first line only');
  console.log('db: warehouse feed passed');
}
// ---------- the warehouse inside the CRM (update 026) ----------
{
  const as = e => `reset role; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-0000000000ab","email":"${e}"}',false); set role authenticated;`;
  await db.exec(as('warehouse@example.com'));
  await db.exec(`insert into wh_jobs(hcp_job_number, status) values ('10305','packed')`);
  assert.equal((await db.query(`select count(*)::int n from wh_jobs`)).rows[0].n, 1, 'tablet login can pack');
  assert.equal(await db.query(`select count(*)::int n from proposals`).then(r => r.rows[0].n, () => 0), 0, 'tablet login still sees no proposals');
  await db.exec(as('stranger@example.com'));
  assert.equal((await db.query(`select count(*)::int n from wh_jobs`)).rows[0].n, 0, 'stranger sees nothing');
  await assert.rejects(db.query(`insert into wh_jobs(status) values ('packed')`), /row-level security/, 'stranger cannot write');
  await db.exec(as('aperez@pfbuildingservices.com'));
  assert.equal((await db.query(`select count(*)::int n from wh_jobs`)).rows[0].n, 1, 'owner sees the warehouse');
  await db.exec('reset role');
  console.log('db: warehouse tables passed');
}
// ---------- paid HousecallPro invoices as history (update 028) ----------
{
  const owner = `select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000001","email":"aperez@pfbuildingservices.com"}',false); set role authenticated;`;
  await db.exec('reset role');
  const snap = async () => JSON.stringify((await db.query(`select num, status, date_paid from proposals order by num`)).rows);
  const before = await snap();
  await db.exec(owner);
  const pl = { invoices: [{ inv_no: '901', customer: 'X Co', amount: '$1,250.00', job_no: '10302', sent_on: '2025-05-01 10:00:00 -0700' }, { inv_no: '902', customer: 'X Co', amount: '', job_no: '9', sent_on: '' }] };
  const r = (await db.query(`select import_hcp_paid_invoices($1::jsonb) j`, [JSON.stringify(pl)])).rows[0].j;
  assert.equal(r.imported, 2);
  assert.equal((await db.query(`select import_hcp_paid_invoices($1::jsonb) j`, [JSON.stringify({ invoices: [{ inv_no: '901', amount: '5' }] })])).rows[0].j.skipped, 1, 'second run skips');
  await db.exec('reset role');
  const v = (await db.query(`select inv_no, status, total::float t, paid::float p, num from invoices where inv_no in (901,902) order by inv_no`)).rows;
  assert.deepEqual(v.map(x => [x.status, x.t, x.p, x.num]), [['Paid', 1250, 1250, null], ['Paid', 0, 0, null]], 'history: paid, not linked to a CRM job');
  assert.equal(await snap(), before, 'no job changed');
  console.log('db: paid HCP invoices passed');
}
// ---------- HCP invoices with job details (update 030) ----------
{
  await db.exec(`select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000001","email":"aperez@pfbuildingservices.com"}',false); set role authenticated;`);
  await db.query(`select import_hcp_invoices($1::jsonb)`, [JSON.stringify({ invoices: [{ inv_no: '905', customer: 'X Co', amount_due: '$300.00', due_date: '2026-11-01', job_no: '777', description: 'Gutter Cleaning', address: '1 Main St, Oakland' }] })]);
  const u = (await db.query(`select hcp_invoice_details($1::jsonb) j`, [JSON.stringify({ jobs: [{ job_no: '9', description: 'Windows', address: '2 Side St', amount: '$400.00' }, { job_no: '777', description: 'Gutters (new)', amount: '$999' }] })])).rows[0].j;
  await db.exec('reset role');
  const r = (await db.query(`select inv_no, status, total::float t, paid::float p, items->0->>'description' d, items->0->>'notes' n from invoices where inv_no in (902,905) order by inv_no`)).rows;
  assert.equal(u.updated, 2);
  assert.deepEqual([r[0].status, r[0].t, r[0].p, r[0].d], ['Paid', 400, 400, 'Windows'], 'paid history filled with its job amount');
  assert.deepEqual([r[1].status, r[1].t, r[1].d], ['Sent', 300, 'Gutters (new)'], 'open invoice keeps its balance, gets the job description');
  assert.match(r[1].n, /HousecallPro invoice #905, job #777/);
  console.log('db: HCP invoice details passed');
}
// ---------- proposal numbers start at 0803 (update 031) ----------
{
  assert.ok(Number((await one(`select next_proposal_no() n`)).n) >= 803, 'next proposal # is at least 0803');
  const mx = Number((await one(`select max_proposal_no() n`)).n);
  await db.exec(`select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000001","email":"aperez@pfbuildingservices.com"}',false); set role authenticated;`);
  await assert.rejects(db.query(`select set_next_proposal_no(5)`), /higher than/, 'cannot go back to a used number');
  await db.query(`select set_next_proposal_no($1)`, [Math.max(mx + 1, 803)]);
  await db.exec('reset role');
  assert.equal(Number((await one(`select next_proposal_no() n`)).n), Math.max(mx + 1, 803));
  console.log('db: proposal numbers passed');
}
// ---------- the warehouse gets the job's materials (update 032) ----------
{
  const items = [
    { type: 'Base', description: 'Exterior windows', estimate: { materials: [{ desc: 'WFS Resin Refill', qty: 1 }, { desc: 'Squeegee rubber', qty: '0' }] } },
    { type: 'Base', description: 'Interior windows', estimate: { materials: [{ desc: 'wfs resin refill', qty: 2 }, { desc: 'Drop cloth', qty: 3 }] } },
    { type: 'Add-on', description: 'Screens', estimate: { materials: [{ desc: 'Screen brush', qty: 1 }] } },
    { type: 'Add-on', description: 'Gutters', accepted: true, estimate: { materials: [{ desc: 'Bags', qty: 10 }] } }];
  const m = (await db.query(`select pfbs_materials($1::jsonb, null) m`, [JSON.stringify(items)])).rows[0].m;
  assert.deepEqual(m.map(x => [x.desc, Number(x.qty)]), [['WFS Resin Refill', 3], ['Drop cloth', 3], ['Bags', 10]], 'counted lines only, added up by name, no zero qty, not-accepted add-ons left out');
  console.log('db: warehouse materials passed');
}
{
  const parts = [{ kind: 'rental', desc: "65' Boom Lift", vendor: 'Sunbelt', reservationNo: 'R-1', estCost: 2000, finalCost: 2100 }, { desc: 'Resin', status: 'To order' }];
  const r = (await db.query(`select pfbs_rentals($1::jsonb, '[]'::jsonb) r`, [JSON.stringify(parts)])).rows[0].r;
  assert.deepEqual([r.length, r[0].desc, r[0].vendor, r[0].reservationNo, 'estCost' in r[0], 'finalCost' in r[0]], [1, "65' Boom Lift", 'Sunbelt', 'R-1', false, false], 'saved lifts, never costs');
  const r2 = (await db.query(`select pfbs_rentals('[]'::jsonb, $1::jsonb) r`, [JSON.stringify([{ estimate: { rentals: [{ desc: '25 scissor', qty: 1, unit: 300 }, { desc: 'unused', qty: 0 }] } }])])).rows[0].r;
  assert.deepEqual(r2.map(x => x.desc), ['25 scissor'], 'falls back to the lifts in the pricing');
  console.log('db: warehouse job packet data passed');
}
// ---------- open HCP invoices link to their CRM job by job # (update 033) ----------
{
  const q1 = async (s, p) => (await db.query(s, p)).rows[0];
  await db.exec('reset role');
  await db.exec(`insert into proposals(num, client, status, date_sent, sent_by) values ('PFBS-7033','Link Co','Approved','2026-10-01','Arturo'), ('PFBS-7034','Visit Co','Scheduled','2026-10-01','Arturo')`);
  await db.exec(`insert into invoices(inv_no, job_no, status, items, bill_to, source) values (99031,'55123','Sent','[{"description":"HCP balance","amount":400}]','{"name":"Link Co"}','hcp'),
                 (99032,'55124','Sent','[{"description":"HCP balance","amount":250}]','{"name":"Visit Co"}','hcp'), (99033,'55123','Paid','[{"description":"old paid","amount":90}]','{"name":"Link Co"}','hcp')`);
  assert.equal((await q1(`select num from invoices where inv_no=99031`)).num, null, 'no job with that # yet');
  await db.exec(`update proposals set hcp_job='55123' where num='PFBS-7033'`);
  assert.equal((await q1(`select num from invoices where inv_no=99031`)).num, 'PFBS-7033', 'job # given later links the open HCP invoice');
  assert.equal((await q1(`select num from invoices where inv_no=99033`)).num, null, 'paid history is never linked');
  await db.exec(`insert into visits(num, kind, visit_date, job_no, status) values ('PFBS-7034','job','2026-10-05','55124','Done')`);
  assert.equal((await q1(`select num from invoices where inv_no=99032`)).num, 'PFBS-7034', 'a visit\'s job # links too');
  await db.exec(`select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000001","email":"aperez@pfbuildingservices.com"}',false); set role authenticated;`);
  const id = (await q1(`select id from invoices where inv_no=99031`)).id;
  await db.query(`insert into invoice_payments(invoice_id, amount, method, received_on) values ($1, 400, 'Check', '2026-10-30')`, [id]);
  await db.exec('reset role');
  const p = await q1(`select status, date_paid::text d from proposals where num='PFBS-7033'`);
  assert.deepEqual([p.status, p.d], ['Paid', '2026-10-30'], 'paying the HCP invoice in Money marks the job Paid with the payment date');
  console.log('db: HCP invoices link to jobs passed');
}

// 035: password + 6-digit code. Nothing changes until someone turns the code on or Settings → Security names their role.
{
  const q1 = async s => (await db.query(s)).rows[0];
  const as = async c => { await db.exec(`reset role; select set_config('request.jwt.claims','${JSON.stringify(c)}',false); set role authenticated;`); };
  const OWN = { sub: '00000000-0000-0000-0000-000000000001', email: 'aperez@pfbuildingservices.com' };
  await as({ ...OWN, aal: 'aal1' });
  assert.equal((await q1(`select my_role() r`)).r, 'Owner', 'no code set up, no role forced: in as before');
  assert.equal((await q1(`select mfa_status()->>'required' r`)).r, 'false');
  await db.exec(`reset role; update settings set data = data || '{"mfaRoles":["Owner"]}' where id = 1`);
  await as({ ...OWN, aal: 'aal1' });
  assert.equal((await q1(`select my_role() r`)).r, null, 'Owner must use the code: password alone is not enough');
  assert.equal((await q1(`select is_manager() m`)).m, false, 'so every rule built on the role stays closed');
  assert.deepEqual(await q1(`select mfa_status()->>'member' m, mfa_status()->>'required' r`), { m: 'true', r: 'true' }, 'the sign-in screen still learns it must ask for the code');
  await as({ ...OWN, aal: 'aal2' });
  assert.equal((await q1(`select my_role() r`)).r, 'Owner', 'with the code: in');
  assert.equal((await q1(`select is_manager() m`)).m, true);
  await db.exec(`reset role; update settings set data = data - 'mfaRoles' where id = 1;
    insert into auth.mfa_factors(user_id, status, factor_type) values ('00000000-0000-0000-0000-000000000002', 'verified', 'totp')`);
  await as({ sub: '00000000-0000-0000-0000-000000000002', email: 'e@x.com', aal: 'aal1' });
  assert.equal((await q1(`select my_role() r`)).r, null, 'turned the code on by choice: always needs it');
  await as({ sub: '00000000-0000-0000-0000-000000000002', email: 'e@x.com', aal: 'aal2' });
  assert.equal((await q1(`select my_role() r`)).r, 'Estimator');
  await db.exec('reset role; delete from auth.mfa_factors');
  console.log('db: 2-step sign-in passed');
}

// 036: the owner resets a lost-phone code; anyone sends feedback, the owner reads it
{
  const q1 = async s => (await db.query(s)).rows[0];
  const as = async c => { await db.exec(`reset role; select set_config('request.jwt.claims','${JSON.stringify(c)}',false); set role authenticated;`); };
  const OWN = { sub: '00000000-0000-0000-0000-000000000001', email: 'aperez@pfbuildingservices.com' }, EST = { sub: '00000000-0000-0000-0000-000000000002', email: 'e@x.com' };
  await db.exec(`reset role; insert into auth.users values ('00000000-0000-0000-0000-000000000002','e@x.com') on conflict do nothing;
    insert into auth.mfa_factors(user_id, status, factor_type) values ('00000000-0000-0000-0000-000000000002','verified','totp')`);
  await as({ ...EST, aal: 'aal2' });
  await assert.rejects(db.query(`select reset_mfa('e@x.com')`), /Only the owner/, 'an estimator cannot reset codes');
  await as(OWN);
  assert.equal((await q1(`select reset_mfa('E@X.com ') n`)).n, 1, 'owner resets it');
  await assert.rejects(db.query(`select reset_mfa('aperez@pfbuildingservices.com')`), /My sign-in/, 'not your own');
  await db.exec('reset role');
  assert.equal((await q1(`select count(*)::int c from auth.mfa_factors`)).c, 0);
  assert.match((await q1(`select new_value v from admin_log where area='Team' and item='e@x.com' order by id desc limit 1`)).v, /code reset/);
  await as({ ...EST, aal: 'aal1' });
  await db.exec(`insert into feedback(page, num, message) values ('Schedule', 'PFBS-0775', 'The lift chip is hard to see')`);
  assert.equal((await q1(`select by_name n from feedback`)).n, 'Test Est', 'who sent it is filled in');
  await assert.rejects(db.query(`insert into feedback(by_email, message) values ('aperez@pfbuildingservices.com', 'pretend')`), undefined, 'cannot send as someone else');
  await as(OWN);
  assert.equal((await q1(`select count(*)::int c from feedback`)).c, 1, 'owner reads it');
  await db.exec(`update feedback set done_at = now(), done_by = 'Arturo'`);
  await db.exec('reset role');
  console.log('db: code reset & feedback passed');
}

// 037: the warehouse sees the CRM's lifts (view only, no costs) and records the materials used when a kit comes back
{
  const q1 = async s => (await db.query(s)).rows[0];
  const as = async e => { await db.exec(`reset role; select set_config('request.jwt.claims','${JSON.stringify({ sub: '00000000-0000-0000-0000-0000000000ac', email: e })}',false); set role authenticated;`); };
  await db.exec(`reset role; insert into warehouse_logins(email) values ('warehouse@example.com') on conflict do nothing;
    insert into proposals(num, client, status, date_sent, sent_by, hcp_job, parts) values
      ('PFBS-7701','Lift Co','Scheduled','2026-10-01','Arturo','10777','[{"kind":"rental","desc":"60 ft boom","status":"Delivered","cost":900,"vendor":"Sunbelt","reservationNo":"R55"}]'),
      ('PFBS-7702','Old Lift Co','Paid','2026-01-01','Arturo','10001','[{"kind":"rental","desc":"Scissor","status":"Picked up","pickedUpOn":"2026-01-05","cost":300}]');
    insert into visits(num, visit_date, job_no, status) values ('PFBS-7701', current_date + 1, '10777', 'Scheduled')`);
  await as('warehouse@example.com');
  const r = (await q1(`select warehouse_rentals() j`)).j;
  assert.deepEqual(r.map(x => x.num), ['PFBS-7701'], 'open job with a lift; long-picked-up ones left out');
  assert.equal(r[0].rentals[0].status, 'Delivered'); assert.equal(r[0].rentals[0].vendor, 'Sunbelt');
  assert.ok(!JSON.stringify(r).includes('900'), 'never costs');
  await db.exec('reset role'); const vid2 = (await db.query(`select id from visits where num = 'PFBS-7701'`)).rows[0].id; await as('warehouse@example.com');
  const kit = '00000000-0000-0000-0000-00000000c001';
  assert.equal((await q1(`select warehouse_record_used('${kit}', '${vid2}', null, '[{"name":"Degreaser","out":2,"back":1}]') n`)).n, 'PFBS-7701', 'found the job by its visit');
  assert.equal((await q1(`select warehouse_record_used('${kit}', null, '#10777', '[{"name":"Degreaser","out":2,"back":0}]') n`)).n, 'PFBS-7701', 'or by job #; redoing the return updates it');
  await db.exec('reset role');
  assert.equal((await q1(`select count(*)::int c, max(items->0->>'back') b from job_materials_used`)).c, 1);
  assert.equal((await q1(`select items->0->>'back' b from job_materials_used`)).b, '0');
  await as('nobody@example.com');
  await assert.rejects(db.query(`select warehouse_rentals()`), /not set up for the warehouse/);
  await assert.rejects(db.query(`select warehouse_record_used('${kit}', null, '1', '[]')`), /not set up for the warehouse/);
  await db.exec('reset role');
  console.log('db: warehouse rentals view & materials used passed');
}

// 038: client requests on the job reach the Warehouse's packet (open ones only), with the building's notes
{
  const q1 = async s => (await db.query(s)).rows[0];
  await db.exec(`reset role; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000001","email":"aperez@pfbuildingservices.com"}',false);
    insert into clients(id, name) values ('00000000-0000-0000-0000-0000000c0038', 'Req Co') on conflict do nothing;
    insert into properties(id, client_id, address, notes) values ('00000000-0000-0000-0000-0000000f0038', '00000000-0000-0000-0000-0000000c0038', '1 Req St', 'Gate code 4411') on conflict do nothing;
    insert into proposals(num, client, status, date_sent, sent_by, property_id, client_requests) values ('PFBS-7801', 'Req Co', 'Scheduled', '2026-10-01', 'Arturo', '00000000-0000-0000-0000-0000000f0038',
      '[{"id":"a","text":"Suite 3979 first","from":"Chrizelle"},{"id":"b","text":"done already","doneAt":"2026-10-02"}]');
    insert into visits(num, visit_date, job_no, status, kind) values ('PFBS-7801', current_date + 1, '10801', 'Scheduled', 'job');
    select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000001","email":"aperez@pfbuildingservices.com"}',false); set role authenticated;`);
  const j = (await q1(`select warehouse_jobs(7) j`)).j.find(x => x.num === 'PFBS-7801');
  assert.deepEqual(j.requests, [{ text: 'Suite 3979 first', from: 'Chrizelle' }], 'open requests only');
  assert.equal(j.site_notes, 'Gate code 4411');
  await db.exec('reset role');
  console.log('db: client requests passed');
}

// 039: building CC list, management companies
{
  const q1 = async s => (await db.query(s)).rows[0];
  await db.exec(`reset role; insert into clients(id, name, kind) values ('00000000-0000-0000-0000-0000000c0039', 'Cushman Test', 'Management company');
    insert into clients(id, name, managed_by) values ('00000000-0000-0000-0000-0000000c0040', '601 Owner LLC (C&W)', '00000000-0000-0000-0000-0000000c0039');`);
  assert.equal((await q1(`select count(*)::int c from clients where managed_by = '00000000-0000-0000-0000-0000000c0039'`)).c, 1);
  await assert.rejects(db.query(`update clients set managed_by = id where id = '00000000-0000-0000-0000-0000000c0039'`), /clients_not_own_manager/);
  await assert.rejects(db.query(`insert into clients(name, kind) values ('X', 'Alien')`), /clients_kind_check/);
  await db.exec(`insert into properties(client_id, address) values ('00000000-0000-0000-0000-0000000c0040', '601 12th St')`);
  assert.deepEqual((await q1(`select cc_contact_ids c from properties where address = '601 12th St'`)).c, [], 'empty CC list by default');
  console.log('db: building CC & managed by passed');
}

// 040: supervisor + a visit's own client request + site map photos reach the warehouse packet
{
  const q1 = async s => (await db.query(s)).rows[0];
  await db.exec(`reset role;
    insert into proposals(num, client, status, date_sent, sent_by, client_requests, photos) values ('PFBS-7840', 'Req2 Co', 'Scheduled', '2026-10-01', 'Arturo',
      '[{"id":"a","text":"Do lobby first","from":"Mandy"},{"id":"x","text":"old one","doneAt":"2026-10-02"}]',
      '[{"path":"PFBS-7840/1.jpg","caption":"Work area"},{"path":"PFBS-7840/2.jpg","caption":"client only","crew":false}]');
    insert into visits(num, visit_date, job_no, status, kind, supervisor, client_request) values ('PFBS-7840', current_date + 1, '10840', 'Scheduled', 'job', 'Rigo Perez', 'Badge at the front desk');
    select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000001","email":"aperez@pfbuildingservices.com"}',false); set role authenticated;`);
  const j = (await q1(`select warehouse_jobs(7) j`)).j.find(x => x.num === 'PFBS-7840');
  assert.equal(j.supervisor, 'Rigo Perez');
  assert.deepEqual(j.requests, [{ text: 'Badge at the front desk', from: null }, { text: 'Do lobby first', from: 'Mandy' }], "the visit's request + the job's open ones");
  assert.deepEqual(j.photos, [{ path: 'PFBS-7840/1.jpg', caption: 'Work area' }], 'job packet photos only');
  await db.exec('reset role');
  console.log('db: supervisor, visit requests, site map passed');
}

// 041: client work schedule
{
  const q1 = async s => (await db.query(s)).rows[0];
  await db.exec(`reset role; insert into proposals(num, client, status, date_sent, sent_by, client_schedule) values ('PFBS-7841', 'Plan Co', 'Scheduled', '2026-10-01', 'Arturo', '{"rows":[{"work":"Day 1 – A1 & A2 (roof)"}]}')`);
  assert.equal((await q1(`select client_schedule->'rows'->0->>'work' w from proposals where num = 'PFBS-7841'`)).w, 'Day 1 – A1 & A2 (roof)');
  console.log('db: client work schedule passed');
}

// 042: merge two clients (the same building entered twice)
{
  const q1 = async s => (await db.query(s)).rows[0];
  const K = '00000000-0000-0000-0000-0000000c0421', G = '00000000-0000-0000-0000-0000000c0422', M = '00000000-0000-0000-0000-0000000c0423';
  await db.exec(`reset role;
    insert into clients(id, name, kind) values ('${M}', 'Mgmt Demo Co', 'Management company');
    insert into clients(id, name, billing_address) values ('${K}', 'Demo Owner LLC', null);
    insert into clients(id, name, billing_address, billing_email, managed_by, aliases) values ('${G}', '500 Demo Street', '500 Demo St., Suite 130\nSan Francisco, CA 94105', 'ap@demo.example', '${M}', '{"500 Demo"}');
    insert into client_contacts(id, client_id, name, email, is_primary) values
      ('00000000-0000-0000-0000-00000000ca01', '${K}', null, 'pm@demo.example', true),
      ('00000000-0000-0000-0000-00000000ca02', '${G}', 'Pat Demo', 'PM@demo.example', true),
      ('00000000-0000-0000-0000-00000000ca03', '${G}', 'Lee Demo', 'lee@demo.example', false);
    insert into properties(id, client_id, name, address) values
      ('00000000-0000-0000-0000-00000000cb01', '${K}', '500 Demo Street', '500 Demo Street\nSan Francisco, CA 94105'),
      ('00000000-0000-0000-0000-00000000cb02', '${G}', null, '500 Demo St., Suite 130\nSan Francisco, CA 94105'),
      ('00000000-0000-0000-0000-00000000cb03', '${G}', 'Annex', '9 Other Way\nSan Francisco, CA');
    update properties set contact_id = '00000000-0000-0000-0000-00000000ca02', cc_contact_ids = '{00000000-0000-0000-0000-00000000ca03}' where id = '00000000-0000-0000-0000-00000000cb02';
    insert into proposals(num, client, client_id, property_id, status, date_sent, sent_by) values
      ('PFBS-7421', '500 Demo Street', '${G}', '00000000-0000-0000-0000-00000000cb02', 'Sent', '2026-10-26', 'Arturo'),
      ('PFBS-7422', '500 Demo', null, null, 'Lead', null, 'Arturo');
    insert into clients(name, managed_by) values ('Sub Owner Demo', '${G}');`);
  assert.equal((await q1(`select pfbs_street_key('101 Mission St., Suite 130') a, pfbs_street_key('101 Mission Street\nSan Francisco') b`)).a, '101 MISSION ST', 'suite ignored');
  await db.exec(`insert into team_members(email,name,role) values ('e@x.com','Test Est','Estimator') on conflict do nothing;
    select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000002","email":"e@x.com"}',false); set role authenticated;`);
  await assert.rejects(db.query(`select merge_clients('${K}','${G}')`), /owner or admin/, 'estimators cannot merge');
  await db.exec(`reset role; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000001","email":"aperez@pfbuildingservices.com"}',false); set role authenticated;`);
  await assert.rejects(db.query(`select merge_clients('${K}','${K}')`), /two different/);
  const r = (await q1(`select merge_clients('${K}','${G}') r`)).r;
  assert.deepEqual([r.jobs, r.properties, r.properties_combined, r.contacts, r.contacts_combined, r.owners], [2, 1, 1, 1, 1, 1], JSON.stringify(r));
  await db.exec('reset role');
  const k = await q1(`select * from clients where id='${K}'`), g = await q1(`select * from clients where id='${G}'`);
  assert.equal(k.billing_email, 'ap@demo.example', 'blanks filled'); assert.ok(k.billing_address.startsWith('500 Demo St'));
  assert.equal(k.managed_by, M, 'manager carried over'); assert.deepEqual(k.aliases.sort(), ['500 Demo', '500 Demo Street'], 'old names kept');
  assert.equal(g.active, false); assert.equal(g.merged_into, K); assert.match(g.notes, /^Merged into Demo Owner LLC/);
  assert.equal((await q1(`select count(*)::int c from proposals where client_id='${K}'`)).c, 2, 'jobs moved, also the one only named');
  assert.equal((await q1(`select property_id from proposals where num='PFBS-7421'`)).property_id, '00000000-0000-0000-0000-00000000cb01', 'job points at the combined building');
  const b = await q1(`select contact_id, cc_contact_ids from properties where id='00000000-0000-0000-0000-00000000cb01'`);
  assert.equal(b.contact_id, '00000000-0000-0000-0000-00000000ca01', 'same-email contact combined into keep\'s');
  assert.deepEqual(b.cc_contact_ids, ['00000000-0000-0000-0000-00000000ca03'], 'CCs joined');
  assert.equal((await q1(`select name from client_contacts where id='00000000-0000-0000-0000-00000000ca01'`)).name, 'Pat Demo', 'contact blanks filled');
  assert.equal((await q1(`select count(*)::int c from client_contacts where client_id='${K}' and active and is_primary`)).c, 1, 'one company contact');
  assert.equal((await q1(`select client_id from properties where id='00000000-0000-0000-0000-00000000cb03'`)).client_id, K, 'other building moved');
  assert.equal((await q1(`select managed_by from clients where name='Sub Owner Demo'`)).managed_by, K, 'owners it managed move too');
  assert.equal((await q1(`select count(*)::int c from proposal_activity where num='PFBS-7421' and note like 'Client merged:%'`)).c, 1);
  assert.equal((await q1(`select count(*)::int c from admin_log where item like 'Merged 500 Demo Street%'`)).c, 1);
  await db.exec(`select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000001","email":"aperez@pfbuildingservices.com"}',false); set role authenticated;`);
  await assert.rejects(db.query(`select merge_clients('${K}','${G}')`), /already merged/);
  await db.exec('reset role');
  console.log('db: merge clients passed');
}
// 043: the Admin can add new services to the price book (Settings itself stays Owner-only)
{
  const q1 = async s => (await db.query(s)).rows[0];
  await db.exec(`reset role; insert into team_members(email,name,role) values ('adm@x.com','Test Admin','Admin') on conflict (email) do update set role='Admin';
    update settings set data = jsonb_set(data, '{priceBook}', '[["Window cleaning", 300, "visit", ""]]') where id = 1;
    select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000003","email":"adm@x.com"}',false); set role authenticated;`);
  const n = (await q1(`select add_price_book('[["Pressure washing - sidewalks", 3145, "", ""], ["window CLEANING", 1, "", ""]]'::jsonb) n`)).n;
  assert.equal(n, 1, 'new one added, same name skipped');
  await db.exec(`reset role;`);
  const pb = (await q1(`select data->'priceBook' pb from settings where id = 1`)).pb;
  assert.deepEqual(pb.map(r => r[0]), ['Window cleaning', 'Pressure washing - sidewalks']);
  assert.equal((await q1(`select count(*)::int c from admin_log where item like 'Price book: added 1 service%'`)).c, 1);
  await db.exec(`select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000002","email":"e@x.com"}',false); set role authenticated;`);
  await assert.rejects(db.query(`select add_price_book('[["X", 1, "", ""]]'::jsonb)`), /owner or admin/, 'estimators cannot');
  await db.exec(`reset role;`);
  console.log('db: admin adds to the price book passed');
}
// 044: the Admin runs jobs like the Owner: no senior-estimator review needed, can change a sent / approved job's scope
{
  const q1 = async s => (await db.query(s)).rows[0];
  await db.exec(`reset role; grant select, insert, update on public.proposals to authenticated; grant select, insert on all tables in schema public to authenticated; grant usage, select on all sequences in schema public to authenticated;
    select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000003","email":"adm@x.com"}',false); set role authenticated;`);
  await db.exec(`insert into proposals(num, client, status, sent_by, items) values ('PFBS-7441', 'Admin Job Co', 'Approved', 'Test Admin', '[{"type":"Service","qty":1,"description":"Windows","amount":500}]')`);
  await db.exec(`update proposals set items = '[{"type":"Service","qty":1,"description":"Windows + lobby glass","amount":800}]', amount = 800 where num = 'PFBS-7441'`);
  await db.exec(`insert into proposal_activity(num, kind, note) values ('PFBS-7441', 'review_approved', 'Looks good')`);
  await db.exec(`reset role;`);
  assert.equal((await q1(`select items->0->>'description' d from proposals where num='PFBS-7441'`)).d, 'Windows + lobby glass', 'admin changed the approved job');
  await db.exec(`insert into proposals(num, client, status, sent_by) values ('PFBS-7442', 'Est Co', 'Estimating', 'Test Est');
    select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000002","email":"e@x.com"}',false); set role authenticated;`);
  await assert.rejects(db.query(`update proposals set status = 'Sent' where num = 'PFBS-7442'`), /must review this proposal/, 'estimators still need the review');
  await db.exec(`reset role;`);
  console.log('db: admin runs jobs passed');
}
// 045: the Admin can add and edit technicians (the Crew list only; the rest of Settings stays Owner-only)
{
  const q1 = async s => (await db.query(s)).rows[0];
  await db.exec(`reset role; update settings set data = jsonb_set(data, '{expiryDays}', '90') where id = 1;
    select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000003","email":"adm@x.com"}',false); set role authenticated;`);
  const n = (await q1(`select save_crew('[["Ana Tech","ana@example.com","es",["Swing Stage"]],["Beto Demo","","en",[]]]'::jsonb, '["Swing Stage","Field supervisor"]'::jsonb) n`)).n;
  assert.equal(n, 2);
  await assert.rejects(db.query(`select save_crew('[["", "x@example.com", "es", []]]'::jsonb)`), /needs a name/);
  await db.exec(`reset role;`);
  const d = (await q1(`select data from settings where id = 1`)).data;
  assert.deepEqual(d.crew.map(r => r[0]), ['Ana Tech', 'Beto Demo']); assert.deepEqual(d.skillOptions, ['Swing Stage', 'Field supervisor']); assert.equal(Number(d.expiryDays), 90, 'nothing else changed');
  assert.ok((await q1(`select count(*)::int c from admin_log where area = 'Settings' and item = 'crew' and by_name = 'Test Admin'`)).c >= 1, 'logged with who');
  await db.exec(`select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000002","email":"e@x.com"}',false); set role authenticated;`);
  await assert.rejects(db.query(`select save_crew('[]'::jsonb)`), /owner or admin/, 'estimators cannot');
  await db.exec(`reset role;`);
  console.log('db: admin edits the crew passed');
}

// ---------- voice connector (update 046) ----------
{
  const q1 = async s => (await db.query(s)).rows[0];
  const lit = o => `'${JSON.stringify(o).replace(/'/g, "''")}'::jsonb`;
  await db.exec(`reset role; select set_config('request.jwt.claims','{}',false);
    insert into team_members(email,name,role) values ('vc-est@x.com','Voice Est','Estimator'),('vc-bd@x.com','Voice BD','BD Rep'),('vc-acc@x.com','Voice Acc','Accountant') on conflict do nothing;
    insert into clients(id,name) values ('11111111-1111-1111-1111-111111111111','Voicetest Holdings') on conflict do nothing;
    insert into properties(id,client_id,name,address,addr_key) values ('22222222-2222-2222-2222-222222222222','11111111-1111-1111-1111-111111111111','Demo Tower','2120 Example Way, Berkeley, CA',pfbs_addr_key('2120 Example Way')) on conflict do nothing;
    insert into proposals(num,sent_by,client,status,client_id,property_id,items,amount) values
      ('PFBS-9901','Arturo','Voicetest Holdings','Sent','11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222','[{"type":"Service","description":"Exterior windows\\n• 24 drops"}]',9999),
      ('PFBS-9902','Voice Est','Voicetest Holdings','Sent','11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222','[]',1)
      on conflict do nothing;`);
  // keys: only owner/admin make them, the key is shown once and only its hash is kept
  await db.exec(`select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000002","email":"vc-est@x.com"}',false); set role authenticated;`);
  await assert.rejects(db.query(`select connector_key_new('vc-est@x.com')`), /owner or admin/, 'estimators cannot make keys');
  assert.equal(await db.query(`select count(*)::int c from connector_keys`).then(r => r.rows[0].c, () => 0), 0, 'key table closed to the app');
  await db.exec(`reset role; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000001","email":"aperez@pfbuildingservices.com"}',false); set role authenticated;`);
  const kOwner = (await q1(`select connector_key_new('aperez@pfbuildingservices.com','Arturo phone') k`)).k;
  const kEst = (await q1(`select connector_key_new('VC-EST@x.com') k`)).k;
  const kBd = (await q1(`select connector_key_new('vc-bd@x.com') k`)).k;
  await assert.rejects(db.query(`select connector_key_new('vc-acc@x.com')`), /cannot use/, 'accountant has no voice key');
  assert.equal((await q1(`select count(*)::int c from connector_keys_list()`)).c, 3);
  await db.exec(`reset role; set role anon; select set_config('request.jwt.claims','{}',false)`);
  await db.exec('reset role'); assert.equal((await q1(`select count(*)::int c from connector_keys where key_hash = '${kOwner}' or key_hash like '%${kOwner.slice(5, 20)}%'`)).c, 0, 'key itself never stored');
  await db.exec('set role anon');
  await assert.rejects(db.query(`select vc_find('pfvc_wrong','2120')`), /not valid/, 'bad key refused');
  // find by spoken address (Way/Street words, any order)
  let f = (await q1(`select vc_find('${kOwner}','2120 example way berkeley') r`)).r;
  assert.equal(f.length, 1); assert.equal(f[0].client, 'Voicetest Holdings'); assert.equal(f[0].past_proposals, 2, 'owner sees both');
  f = (await q1(`select vc_find('${kEst}','Demo Tower') r`)).r;
  assert.equal(f[0].past_proposals, 1, 'estimator sees only their own');
  const pd = (await q1(`select vc_property('${kOwner}','22222222-2222-2222-2222-222222222222') r`)).r;
  assert.match(JSON.stringify(pd), /24 drops/, 'past scope shown');
  assert.doesNotMatch(JSON.stringify(pd), /9999/, 'never prices');
  // draft: estimator → sent_by them; BD rep → bd_rep them; always Estimating, unpriced
  const dr = (await q1(`select vc_draft('${kEst}', ${lit({ property_id: '22222222-2222-2222-2222-222222222222', service: 'Window Cleaning', frequency: 'One-time',
    lines: [{ title: 'Exterior window cleaning', tasks: ['24 drops, roof anchors', "Don't clean atrium glass"] }, { title: 'Screens', addon: true }],
    measurements: '24 drops, 6 floors', walk_notes: 'Roof access via stairwell B' })}) r`)).r;
  await db.exec('reset role');
  const p = await q1(`select * from proposals where num='${dr.num}'`);
  assert.equal(p.status, 'Estimating'); assert.equal(p.sent_by, 'Voice Est'); assert.equal(p.created_by, 'Voice Est');
  assert.equal(p.amount, null, 'no price'); assert.equal(p.items.length, 2); assert.equal(p.items[1].type, 'Add-on');
  assert.match(p.items[0].description, /• Don't clean atrium glass/); assert.match(p.notes, /24 drops, 6 floors/);
  assert.equal(p.property_id, '22222222-2222-2222-2222-222222222222'); assert.match(p.site_address, /2120 Example Way/);
  assert.equal((await q1(`select count(*)::int c from proposal_activity where num='${dr.num}'`)).c >= 1, true, 'activity note');
  assert.equal((await q1(`select current_setting('request.jwt.claims', true) c`)).c || '{}', '{}', 'claims cleared');
  await db.exec(`set role anon`);
  const db2 = (await q1(`select vc_draft('${kBd}', ${lit({ client_name: 'Brand New Co', site_address: '1 New St, Oakland', service: 'Pressure Wash', lines: [{ title: 'Pressure wash sidewalks' }] })}) r`)).r;
  await db.exec('reset role');
  const p2 = await q1(`select sent_by, bd_rep, client_id, client from proposals where num='${db2.num}'`);
  assert.equal(p2.sent_by, null); assert.equal(p2.bd_rep, 'Voice BD'); assert.equal(p2.client_id, null); assert.equal(p2.client, 'Brand New Co');
  await db.exec(`set role anon`);
  await assert.rejects(db.query(`select vc_draft('${kEst}', '{"lines":[]}')`), /at least one/);
  // turning a key off works at once
  await db.exec(`reset role; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000001","email":"aperez@pfbuildingservices.com"}',false); set role authenticated;`);
  const kid = (await q1(`select id from connector_keys_list() where email='vc-est@x.com'`)).id;
  await db.query(`select connector_key_revoke(${kid})`);
  await db.exec(`reset role; set role anon; select set_config('request.jwt.claims','{}',false)`);
  await assert.rejects(db.query(`select vc_find('${kEst}','2120')`), /not valid/, 'revoked key refused');
  await db.exec('reset role');
  console.log('db: voice connector passed');
}
