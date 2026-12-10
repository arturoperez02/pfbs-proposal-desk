# Proposal Desk: Zapier and SharePoint setup

Do these after running `sql/007_leads_followups_reports.sql` in Supabase.

## Your integration key (needed for every Zap)

Supabase → SQL Editor → New query → run:

```sql
select token from public.integration_keys;
```

Copy the long code. Treat it like a password: it goes only into Zapier, never into email or the website.
To replace it later (if it leaks), run:
`update public.integration_keys set token = replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','');`
then paste the new one into each Zap.

Every Zap below uses **Webhooks by Zapier → POST** with these settings:

| Setting | Value |
|---|---|
| URL | `https://igerptqlkbxmmajixlao.supabase.co/rest/v1/rpc/<function>` |
| Payload type | json |
| Headers | `apikey` = your Supabase anon key (the one in config.js) · `Content-Type` = `application/json` |

Webhooks, multi-step Zaps and Looping need a paid Zapier plan (Professional or higher).

## Zap 1: Monday follow-up drafts

1. **Trigger:** Schedule by Zapier → Every Week → Monday, 7:00 AM.
2. **Action:** Webhooks by Zapier → POST to `.../rpc/zap_followups`. Data: `token` = your key.
3. **Action:** Looping by Zapier → Create Loop From Line Items → map `emails to`, `emails subject`, `emails html`, `emails num`.
4. **Action (inside the loop):** Microsoft Outlook → **Create Draft Email**. To = `to`, Subject = `subject`, Body = `html`, Body format = HTML.

Each run returns the proposals whose follow-up is due (day 3, 10, 21, then every 2 weeks until it expires) and that have a contact email, at most 25.
Each one is logged as a follow-up on the proposal, so it moves to the next step. You review the drafts in Outlook and send.

## Zap 2: Monthly report

1. **Trigger:** Schedule by Zapier → Every Month → day 1, 7:00 AM.
2. **Action:** Webhooks by Zapier → POST to `.../rpc/zap_monthly_report`. Data: `token` = your key. (It reports on last month.)
3. **Action:** Microsoft Outlook → **Send Email**. To = aperez@pfbuildingservices.com, Subject = `subject`, Body = `html`, Body format = HTML.

The same report is in the app: Sales → **Monthly report** (any month, with Print / PDF).

## Zap 5: Weekly backup to SharePoint

Needs database update 015.

1. **Trigger:** Schedule by Zapier → Every Week → Sunday, 11:00 PM.
2. **Action:** Webhooks by Zapier → POST to `.../rpc/zap_backup`. Data: `token` = your key.
3. **Action:** Microsoft OneDrive (or SharePoint) → **Create New Text File** (or the closest "create file from text" action). Folder = a Backups folder, e.g. *Clients › Admin › CRM backups*. File name = `filename`. File content = `content`.

Each Sunday you get one file, e.g. *PFBS Proposal Desk backup 2026-10-18.json*, with every proposal, its history, prospects, the team list, settings, commission payouts and the change log. Keep at least the last 8. If something is ever deleted by mistake, send the file and it can be restored.
Owners and admins can also make one any time: Settings → **Download backup**.

## HousecallPro → Proposal Desk (add steps to your existing Zaps)

In HousecallPro, put the PFBS number in the job description when you create the job, for example `PFBS-0801`.
Use the HCP **Job #** (the number customers see on their confirmation) for `hcp_job` everywhere, the same number you type in the CRM when a job is approved.

- **Job scheduled:** new Zap, trigger Housecall Pro → New Scheduled Job. Action: Webhooks POST to `.../rpc/zap_hcp` with data
  `token` = your key, `event` = `scheduled`, `ref` = the job description, `hcp_job` = Job #.
  The proposal moves to **Scheduled** and gets the HCP job #.
- **Job finished:** don't make a new Zap. Open your existing **"PFBS – Job finished → Service report"** Zap and add one more step at the end:
  Webhooks POST to `.../rpc/zap_hcp` with `token`, `event` = `completed`, `ref` = the job description, `hcp_job` = Job #.
  The proposal moves to **Invoiced** at the same moment the service report is created.

HousecallPro's Zapier connection has no "invoice paid" trigger, so **Paid** is still marked in the Proposal Desk.

## HousecallPro: paid invoices (optional, needs HCP MAX + a paid Zapier plan)

Needs database update 016. Without this, Oscar marks jobs Paid from the Jobs tab → **Waiting on payment** list.

1. **Trigger:** Webhooks by Zapier → **Catch Hook**. Copy the webhook URL Zapier gives you.
2. In HousecallPro: **My Apps → Webhooks** (MAX plan) → add that URL and tick the **job.paid** event (or **invoice.paid**).
3. **Action:** Webhooks by Zapier → POST to `.../rpc/zap_hcp`. Data: `token` = your key, `event` = `paid`, `ref` = the job **description** field from the hook, `hcp_job` = the job **number** field.

The job moves to **Paid**, Date paid is set to today (commission starts), and a note is added to its history.
It matches on the PFBS number in the job description first, so keep putting "PFBS-0806" in every HCP job description.

## Service report app → Proposal Desk

Open your Zap that runs when Oscar approves a report (the one that makes the Outlook draft) and add a step:
Webhooks POST to `.../rpc/zap_report_sent` with `token` = your key, `hcp_job` = the job_id from the report,
`ref` = the job number or notes (anything containing the PFBS number also works), and `report_url` = the report link if the step has one.
The job in the Proposal Desk then shows **"Service report sent"** with the date, and the **No service report** filter on the Pipeline
lists finished jobs whose report hasn't gone out.

## Service reports inside the CRM (update 017)

The service report screens now live at **apps.pfbservices.com/reports.html**, using the CRM login (Owner, Admin and Senior Estimator).
The old Cloudflare app keeps working until step 3, so nothing breaks while you try it.

1. Run `sql/017_service_reports.sql` in Supabase.
2. Try one: open a scheduled job → Job tab → **Write service report**. The client, contact email, address and scope come from the job.
   Add a photo and tap **Approve & email**: the PDF downloads and an Outlook email opens with the client, subject and message filled in.
   Attach the PDF and send (Outlook adds your signature). The job shows "Sent to the client". **Email again** on a sent report repeats this.
3. Switch over: open the **"PFBS – Job finished → Service report"** Zap. In the step that posts to the old Cloudflare link, change:
   - URL → `https://igerptqlkbxmmajixlao.supabase.co/rest/v1/rpc/zap_report_job`
   - Payload type → json
   - Headers → `apikey` = your anon key · `Content-Type` = `application/json` · `Prefer` = `params=single-object`
   - Data → keep every field it sends today, and add `token` = your integration key, `job_number` = Job # (the one customers see), `job_id` = Job ID, `client`, `email`, `line_items`, `notes` = job description, `start`, `end`.

   The reply still has `review_url` (now a CRM link), so any later step that uses it keeps working.
   If the Zap has a step that emails Oscar "a report is ready", delete it: new reports show in the CRM (Jobs → **Service reports to send**, and the count on the **Reports** button).
   The report links itself to the PFBS job by the PFBS number in the HCP job description, or by the HCP job # (or job ID).
4. After a week with no problems: clear "Old service report app link" in Settings. Turn off the "report approved → Outlook draft" Zap; the CRM opens the email itself now. Keep the Cloudflare app for a while as a read-only archive of old reports.

## Invoicing in the CRM (update 018)

1. Run `sql/018_invoicing.sql` in Supabase.
2. Settings → **Invoicing**: check the message, terms, address, phone, email, website and license #.
3. On the day you stop invoicing in HousecallPro: Settings → Invoicing → **Next invoice #** = your last HCP invoice # + 1 → **Set**.
4. For clients whose AP needs a PO#, open one of their jobs → Proposal tab → "Client requires a PO# on invoices" = Yes,
   and fill in "Billing (AP) email". New proposals for that client copy both automatically.
5. To invoice: Jobs → **Invoice** on a scheduled job (or the job's Job tab → Create invoice) → check the lines → **Save & email**.
   The PDF downloads and Outlook opens to the AP email; attach and send. Payments: Jobs → Open invoices → **Record payment**.

## Clients (update 019)

1. Run `sql/019_clients.sql` in Supabase.
2. In HousecallPro: Customers → Export (the CSV file).
3. In the CRM: Settings → **Clients** → **Import HousecallPro customers…** → pick the file → check the preview → **Import**.
   People at the same company become contacts under one client (spelling variants like "c/o Lincoln Property Company"
   are merged and kept as "also known as"); addresses become properties; the billing office becomes the billing address.
   Existing proposals are linked to their client automatically. Safe to run again later: nothing is duplicated or overwritten.
4. Open the **Clients** tab and spot-check your biggest clients: fix names, set the AP email and "Requires a PO#".

## Schedule (update 020)

1. Run `sql/020_schedule.sql` in Supabase.
2. Settings → **Crew**: one tech per line, `Name | email | es` (or `en`): the language of their schedule email.
   Also check Work types, Equipment and Vehicles.
3. Approved jobs show a **Schedule** button on the Jobs tab (also: the job → Job tab → Schedule). Recurring jobs start
   with a repeat rule from the proposal (Quarterly = every 3 months; change it to "first Tuesday" or "day 15").
   Visits are created about 12 months ahead and keep rolling forward. Changing a recurring visit asks
   "Only this visit" or "This and all future visits", like HousecallPro.
4. Every week: Schedule → **Crew emails** → pick the week → **Draft** for each tech (English or Spanish) → Outlook.
5. Keep TechSched and HCP's schedule running side by side for a week or two, then stop entering jobs there.
6. Run `sql/022_jobs_contacts.sql` and `sql/023_job_no_on_approval.sql` too. On switch-over day: Settings → **Job numbers** → HCP's last job # + 1 → **Set**.
   From then on, approving a proposal turns it into a job with the next job #. Until then the job # is the HCP job #
   typed when the proposal is approved.

## Money tab and your accountant (update 021)

1. Run `sql/021_money.sql` in Supabase.
2. Add your accountant: Settings → Team → add her email with the role **Accountant**. She signs in like everyone else
   and sees only **Money** and **Clients**: what's owed, aging by client, payments, deposits, and CSV exports.
   She can record payments and deposit dates; she can't see proposals, estimates or commission.
3. **Switch-over day** (when you stop invoicing in HousecallPro): HousecallPro → Invoices → Actions → Export, then
   CRM Settings → Invoicing → **Import open HousecallPro invoices…**. The open balances come in as sent invoices, and new
   CRM invoices continue after the highest number. From then on, record payments only in the CRM.

## SharePoint auto-save

1. entra.microsoft.com → App registrations → **New registration**: name `PFBS Proposal Desk`, accounts in this organization only.
2. **Authentication → Add a platform → Single-page application**, redirect URI
   `https://apps.pfbservices.com/auth.html`. No secret is needed (this is why it works with your tenant policy).
3. **API permissions → Add → Microsoft Graph → Delegated:** `Files.ReadWrite.All` and `Sites.ReadWrite.All` → **Grant admin consent**.
4. Copy the **Application (client) ID** and **Directory (tenant) ID** into `config.js` (`SP_CLIENT_ID`, `SP_TENANT_ID`).

In a proposal, Files → **Choose SharePoint folder** (it suggests Clients / client / property / service from your existing folders).
After that, every proposal, estimate and change order PDF downloads and also saves into that folder, named like
`WC 10-9-2026 Metro Center Senior - PFBS-0801.pdf`. Other files in the folder (OPOS, photos, contracts) are untouched.


## Warehouse (KitTracker) inside the CRM (updates 025 + 026)

KitTracker now lives in the CRM: **Warehouse** in the menu (apps.pfbservices.com/warehouse.html). Same screens, PIN,
scanner and labels; the CRM database and sign-in. The old KitTracker keeps working until you switch.

1. Supabase (the **CRM** project) → SQL Editor → run `sql/025_warehouse_feed.sql`, then `sql/026_warehouse.sql`.
2. Supabase (CRM project) → **Authentication → Users → Add user → Create new user**: the warehouse tablet's email
   (for example `warehouse@pfbuildingservices.com`), a password, tick **Auto confirm user**. Do not add it to the CRM team.
3. CRM → **Settings → Warehouse (KitTracker)** → type that email → **Add**.
4. Same card → **Copy data from the old KitTracker** → sign in with the old KitTracker tablet login. It copies inventory,
   templates, vehicles, keys, repairs, packed jobs and settings (including the PIN). Safe to run again on switch day.
5. On the warehouse tablet: open apps.pfbservices.com/warehouse.html → sign in with the tablet email and password → add it
   to the home screen. The office team just clicks **Warehouse** in the CRM (already signed in).
6. New Job → **📋 Import from CRM Schedule**: tap a scheduled job and the kit fills in. Once packed, the job in the CRM
   shows "Kit packed / picked up / returned".

The tablet login can use the warehouse and read upcoming jobs. It cannot see prices, proposals, clients or money.
To cut a device off, remove its email in Settings → Warehouse.


## Bring TechSched's jobs into the CRM schedule (update 027)

1. Supabase (CRM project) → SQL Editor → run `sql/027_techsched_import.sql`.
2. CRM → **Schedule → Import from TechSched**. It lists TechSched's upcoming jobs (not completed) and links each one to
   its CRM job by job # or street address. Fix any link in the list, untick anything you don't want, then **Import selected**.
3. Run it again whenever Oscar adds or changes jobs in TechSched: new ones are added, imported ones are updated, nothing
   is duplicated. TechSched is only read, never changed.
4. When Oscar schedules in the CRM only, stop using TechSched; the crew emails come from Schedule → Crew emails.


## Paid HousecallPro invoices as a record (update 028)

1. Supabase (CRM project) → SQL Editor → run `sql/028_hcp_paid_invoices.sql`.
2. In HousecallPro export both **Invoices** (Customers → Invoices → Actions → Export) and **Jobs** (Customers → Jobs → Actions → Export).
3. CRM → Settings → Invoicing → Import open HousecallPro invoices → pick the invoices file → Import. When it asks about the
   paid ones, pick the Jobs file → Continue. Paid invoices come in as history with their job's amount.
4. Look any invoice up in Money → **Find an invoice**. History invoices never change a job, commission or what's owed.

## AI reader: sign-in sheets and lift invoices (Jobs → 📥 Paperwork inbox, and 📷 on each hours card)
Drop (or paste, or pick) the sign-in sheet photos the techs text you and the lift company's final invoices (PDF from the
email, or a photo) into **Jobs → 📥 Paperwork inbox**. Claude (Anthropic's AI) reads each one and works out which job it
belongs to:
- a **sign-in sheet** fills that job's hours card (gold = read, red = not sure). Check it and click **Save hours**.
- a **lift invoice** shows the job and lift it matched, with the total and dates. Click **Apply to the job** to save the
  final cost (job profit uses it), the invoice #, delivered / picked up, and file the PDF in the client folder (Rentals).
Nothing is saved until someone checks it. Everything still works by typing if the AI isn't set up.

One-time setup (about 10 minutes):
1. **Anthropic account**: go to console.anthropic.com, sign up with your company email, open **Billing**, add a card and
   set a monthly limit ($5 is plenty: a sheet or invoice costs about a cent). Then **API Keys → Create key**, name it
   "PFBS AI reader" and copy it. Don't paste it anywhere else.
2. **Save the key in Supabase**: Supabase → your project → **Edge Functions → Secrets → Add new secret**:
   name `ANTHROPIC_API_KEY`, value = the key. Save.
3. **Add the reader**: Supabase → **Edge Functions → Deploy a new function → Via Editor**. Name it exactly
   `ai-reader`, delete the sample code, paste everything from `supabase/functions/ai-reader/index.ts`
   in this repository (on GitHub, open the file and click **Raw** to copy it), and click **Deploy**. Leave "Verify JWT" on.
4. Try it: CRM → Jobs → drop one sign-in sheet photo into the Paperwork inbox.

Only managers and the accountant can use it; the key stays in Supabase and never reaches the page.

## Sign-in emails (code + link) — one-time setup in Supabase (Arturo 12/7)

The sign-in page lets a new or locked-out person type a **6-digit code** from the email (Outlook and
Microsoft Defender open links to scan them, which can use up a one-time link before the person clicks it).
For the code to be in the email, add it to the email templates once:

1. Supabase → **Authentication → Emails → Templates**.
2. **Magic link** template: add this line near the top of the message body:
   `<p>Your sign-in code: <b>{{ .Token }}</b></p>` — keep the existing link too. Save.
3. **Confirm signup** template: add the same line. Save.
4. Supabase → **Authentication → URL Configuration**: Site URL = `https://apps.pfbservices.com`, and under
   **Redirect URLs** add `https://apps.pfbservices.com/**`.
5. Recommended: Supabase → **Authentication → Emails → SMTP Settings** → use your own email sender
   (Microsoft 365: smtp.office365.com, port 587, a mailbox like noreply@…). Supabase's built-in sender only
   sends a few emails an hour and often lands in spam.

Adding someone in Settings → Team now emails them right away; **✉ Send sign-in email** sends it again.
They open apps.pfbservices.com, type their email and the code, then create a password (then the 6-digit
phone code, if their role must use it).

## Adding people without going into Supabase (Arturo 12/7)

One-time setup (about 3 minutes). After this, adding someone in **Settings → Team** (or a Warehouse login) creates their
sign-in and emails them the code. You never use Supabase → Authentication → Add user again.

1. Supabase → **Edge Functions → Deploy a new function → Via Editor**. Name it exactly `team-invite`.
2. Delete the sample code, paste everything from `supabase/functions/team-invite/index.ts` in this repository
   (on GitHub, open the file and click **Raw** to copy it), and click **Deploy**. Leave "Verify JWT" on.
3. Done. No key to add: Supabase gives the function its own access.

It only works for the Owner / an Admin, and only creates sign-ins for emails already on the team list or the warehouse
logins, so nobody else can make themselves an account.


## WhatsApp field reports (update 047, Arturo 12/9)

Rigo sends voice notes, texts and photos (in Spanish) to **PFBS Operaciones** on WhatsApp. The Supabase Edge Function
`whatsapp-webhook` writes down each voice note, translates it, finds the job (Job # → address on today's / upcoming
jobs → his only job today, asked as a yes/no question; it never guesses), asks him in Spanish for what's missing
(one question at a time: job, status, crew & hours, problems), and when he stops for a few minutes (3 min when
nothing is missing, 15 min otherwise) it saves an **internal** field report on the job, emails it to the people you
pick, and answers him "Recibido ✅ …". Rigo never touches email. Client names, phones and emails are never sent to him.

In the CRM: the job's **Job tab → 📱 Field notes** (urgent box, status, what the next visit needs, problems, crew &
hours, client requests as leads, English + Spanish, audio + photos), the **visit editor** shows "Next visit needs",
the job's hours card has **📱 Use Rigo's hours** (one click, you still check and Save hours), and My to-do lists
urgent reports, reports with no job (link them there) and, for you, client requests heard on site.

### 1. Database
Run `sql/047_field_reports.sql` in the SQL Editor (after 046). It adds `wa_senders` (the phones allowed to send),
`field_reports`, `wa_messages` and a private storage bucket `field-reports` for the audio and photos.

### 2. In the CRM: who can send and who gets the email
Settings → **WhatsApp field reports**: add Rigo's number (and yours, for testing) with his crew name (so his hours
match him). Messages from any other number are ignored and not stored. Type the emails that get the reports
(e.g. Oscar's) and Save settings.

### 3. Meta (WhatsApp Cloud API): a permanent token
1. business.facebook.com → **Business settings → Users → System users → Add**: name "PFBS CRM", role Admin.
2. **Add assets** → Apps → "PFBS Operaciones" → Full control. Also **WhatsApp accounts** → your WhatsApp Business account → Full control.
3. **Generate new token** → app "PFBS Operaciones", expiration **Never**, permissions `whatsapp_business_messaging`
   and `whatsapp_business_management` → copy it (it's shown once). This is `WA_TOKEN`.
4. developers.facebook.com → your app → **WhatsApp → API Setup**: copy the **Phone number ID** of +1 650-482-8603 (not the number itself). This is `WA_PHONE_ID`.
5. **App settings → Basic → App secret → Show**: this is `WA_APP_SECRET` (used to check that every message really comes from Meta).
6. Make up a long random word for `WA_VERIFY_TOKEN` (any text, e.g. from a password generator). You'll type it once more in step 7.

### 4. Microsoft (sending the email from Outlook)
1. entra.microsoft.com → **App registrations → New registration**: "PFBS Field Reports", single tenant, no redirect.
2. **API permissions → Add → Microsoft Graph → Application permissions → Mail.Send** → **Grant admin consent**.
3. **Certificates & secrets → New client secret** (24 months; put a reminder to renew it) → copy the **Value**.
4. From **Overview** copy the Directory (tenant) ID and the Application (client) ID.
5. Pick the mailbox it sends from, e.g. `operations@pfbuildingservices.com` (an existing mailbox or shared mailbox).
   Optional but recommended: in Exchange PowerShell limit the app to that one mailbox with
   `New-ApplicationAccessPolicy -AppId <client id> -PolicyScopeGroupId operations@pfbuildingservices.com -AccessRight RestrictAccess`.

### 5. Speech-to-text and the AI
- `OPENAI_API_KEY`: platform.openai.com → API keys (used only to write down the voice notes, Spanish).
- `ANTHROPIC_API_KEY`: already set for the AI reader; the same key is used to understand and translate the note.

### 6. Secrets (Supabase → Project settings → Edge Functions → Secrets). You type these; they are never in the repo or the page.
| Name | What |
|---|---|
| `WA_TOKEN` | Meta system-user token (step 3.3) |
| `WA_PHONE_ID` | Phone number ID (3.4) |
| `WA_APP_SECRET` | App secret (3.5) |
| `WA_VERIFY_TOKEN` | the word you made up (3.6) |
| `OPENAI_API_KEY` | speech-to-text |
| `ANTHROPIC_API_KEY` | (already there) |
| `MS_TENANT_ID`, `MS_CLIENT_ID`, `MS_CLIENT_SECRET` | from step 4 |
| `MS_SENDER` | the mailbox it sends from |
| `WA_CRON_SECRET` | another made-up long word (for the every-2-minutes job below) |
| optional `CRM_URL` | defaults to https://apps.pfbservices.com |

### 7. Deploy the function and point WhatsApp at it
1. Supabase → **Edge Functions → Deploy a new function → via editor**, name `whatsapp-webhook`, paste the whole of
   `supabase/functions/whatsapp-webhook-single/index.ts` (one file, all the code) (or `supabase functions deploy whatsapp-webhook --no-verify-jwt`).
2. In the function's **Details**, turn **Verify JWT OFF** (Meta can't sign in; the function checks Meta's signature itself).
3. developers.facebook.com → your app → **WhatsApp → Configuration → Webhook → Edit**:
   Callback URL `https://<your-project>.supabase.co/functions/v1/whatsapp-webhook`, Verify token = `WA_VERIFY_TOKEN` → **Verify and save**.
4. Under **Webhook fields**, **Subscribe** to `messages`.
5. If the app is still in Development mode, switch it to **Live** (App settings), or messages from Rigo's phone won't arrive.

### 7b. Connect the WhatsApp account to the app (one time; real messages don't arrive without it)
Meta's screens connect the webhook to the *app*, but the *Messaging account* that owns the number must also be told to
send its messages to the app. In the CRM: Settings → WhatsApp field reports → **🔗 Connect WhatsApp**.
- It must say **✅ Connected**. If it asks for an ID, use the **Messaging account** ID
  (Business settings → Business assets → **Messaging accounts** → PFBUILDINGSERVICES → ID), not the "WhatsApp account" ID.
- The system user (PFBS_CRM) needs **full control on the Messaging account too** (Messaging accounts → People → Assign people),
  not only on the WhatsApp account and the app. After adding it, generate a new token and save it as `WA_TOKEN`.
- The button lists the token's permissions; it needs `whatsapp_business_management` and `whatsapp_business_messaging`.

### 8. The every-2-minutes check (finishes reports when Rigo stops talking)
SQL Editor (Database → Extensions: turn on `pg_cron` and `pg_net` first), replace the two values:
```sql
select cron.schedule('field-reports-sweep', '*/2 * * * *', $$
  select net.http_post(
    url := 'https://<your-project>.supabase.co/functions/v1/whatsapp-webhook',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-secret','<WA_CRON_SECRET>'),
    body := '{"sweep":true}'::jsonb);
$$);
```
Without it, reports still finish when Rigo sends his next message or when someone opens the CRM.

### 9. Testing checklist (send from your own phone first: add it in step 2)
- [ ] Meta "Verify and save" works (step 7.3) → the function answers the handshake.
- [ ] A text from a number **not** on the list → no answer, nothing in the CRM.
- [ ] Voice note in Spanish with a real Job #, status, techs and hours → about 3 minutes later "Recibido ✅ Trabajo #…" on WhatsApp, the email arrives (subject "Field Report - Job #… - <property>"), and the job's Job tab shows it under 📱 Field notes with the audio.
- [ ] Voice note with only the street address → it finds the job (or asks "¿Es el trabajo #… ?" — answer "sí").
- [ ] Voice note with no job → it asks "¿Cuál es el número de trabajo…?"; don't answer → after 15 min the report is sent anyway and shows in My to-do → Field reports with no job; link it there.
- [ ] Say "the anchor is loose" (a safety problem) → subject starts with **URGENT:** and the job shows the red box.
- [ ] Send a photo right after → it's added to the same report.
- [ ] Say "the manager asked for a quote on the garage" → My to-do → Leads from the field (yours).
- [ ] Open the job's hours card → **📱 Use Rigo's hours** fills the hours; check and Save hours.
- [ ] No emails set in Settings → the report still saves and the card says "Not emailed" with the reason.
- [ ] Then add Rigo's number.
