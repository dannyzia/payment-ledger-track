# dp Ledger Track: Student Fees, Expenses, Reports and Franchisor View

Plan v0.1 · 2026-12-13 · For Ziaur Rahman, Digital Papyrus

Basis: your requirements of 2026-12-13, and the repo `payment-ledger-track` as it stands on `main` (`f5886fe`): the database migrations, `DECISIONS.md`, the plan documents in `docs/plans/`, and the super-admin requirements doc. I read the code and documents. I did not run the app.

Status labels: **Built** (in the repo today), **Partial**, **New**. Priority: **M** must, **S** should, **C** could.

---

## 1. Read this first

1. **This is a new product layer, not a tweak.** Today the app records payments against a free-text "customer name". Your list adds students, fee heads, receipts, monthly dues, expenses, cash-flow reports, a franchisor account and messages to parents. It touches the database, the offline sync engine, the reports, the roles and the printed output. Treat it as the next major release.
2. **Half of your section 3 is already built.** Commission net of VAT, VAT with a per-entry override, and method charges borne by the center (cash 0%, MFS 1.15%, Visa 1.5%) are decisions CLT-POLICY-Q1 to Q4, and the app does them today. What is new is setting VAT and commission **per fee head**.
3. **Build on the existing ledger. Do not build a second one.** A student's fee payment becomes an ordinary entry that also points to a student and a fee head. That keeps everything that already works: immutable entries, the void and supersede chain, offline sync, settlements, reconciliation and month close.
4. **The franchisor account is the most valuable item and the most sensitive.** It lets BRAC Kumon check the commission it is owed. It also shows a third party the revenue of independent franchisees, down to the student, and the students are children. It needs the centers' consent, disclosure and the least data that does the job (section 6). It is your business decision.
5. **Do not promise any of this in outreach until it ships.** The current messages, the one-page summary and the tour video describe the app that exists. Keep them that way.
6. **Start the pilot on the current app now, and build this in phases** (section 7). Waiting for the full list before the first center uses the app would delay the one thing that tells you whether the product is wanted.
7. **The Android app is installed by hand, so updates are manual.** Every phase here changes the app, and a customer on an old version will not get it automatically. A visible "update available" notice should ship before Phase 1 (Phase 0).

---

## 2. Your requirements and what the app has today

| # | Your requirement | Today | Gap | Phase |
|---|---|---|---|---|
| 1 | One franchisor account, view and report only: revenue per center and per student | None. Roles are `super_admin`, `owner`, `admin`, `staff` | New role, center grants, read-only reports, access log | 4 |
| 2 | Five revenue heads, with fee amount, VAT and commission % per head, set by the center admin | Built per center: rate profile with VAT mode, commission rate and base, method rates, published versions. No fee heads | Fee heads and per-head rates inside the rate profile version | 1 |
| 3 | Student registration: name, guardian name, three phones, email, address, photo | None | Students table, guardian fields, private photo storage | 1 |
| 4 | Automatic roll number: center acronym + YYMMDD + 3 digits | Entries get numbers like `E-YYYYMM-000NNN` | Roll number generator, safe for offline use | 1 |
| 5 | Admission and tuition entry: pick a student by name or guardian primary phone, amount, method | Entry form: free-text customer, method chips, amount, local-first save | Student picker, fee head, month paid for | 1 |
| 6 | PDF for admission and tuition, with print | Monthly statement prints through the browser print dialog. No receipts | Receipt layouts, reprint, Bangla-safe fonts | 1 |
| 7 | Commission net of VAT, VAT per entry, method charges on the center | **Built** | Per-head overrides (item 2) | 1 |
| 8 | Expenses: heads fixed by the center, remark and amount required, method, VAT | None | Expense heads, expense entries that work offline | 3 |
| 9 | Reports: revenue by type, expense by type, cash flow, bank reconciliation | Monthly report (gross, VAT, commission, charges, net) with CSV, XLSX and print; settlements; statement reconciliation (Mode A, Mode B adapters) | New aggregates and period selectors | 3 |
| 10 | One page of pending payments: green Done, red Pending; Pending opens Payment or Communication | None. There is no concept of a due fee | Dues, the page, the payment hand-off | 2 |
| 11 | Communication: Call (primary phone), SMS and Mail, with texts the center can set | None | Templates, call, SMS and mail links, attempt log | 2 |

---

## 3. Product design

### 3.1 Roles

| Capability | Super admin | Owner | Admin | Staff | Franchisor |
|---|---|---|---|---|---|
| Register students, record fees and expenses | yes | yes | yes | yes (assumed) | no |
| Void or supersede entries (existing rules) | yes | yes | yes | request only | no |
| Set fee heads, rates, expense heads, templates | yes | yes | yes | no | no |
| Pending payments page | yes | yes | yes | yes | no |
| Center reports | yes | yes | yes | no (assumed) | no |
| View other centers | yes | no | no | no | granted centers only |
| Write anything | yes | own center | own center | own center | **never** |

`franchisor` is a new role with no center. Only the super admin can create it.

### 3.2 Fee heads and rates

Five heads for every center. The names follow your list; item (e) is assumed to be the 2-subject half month, because your list repeats the full 2-subject head (question 1 in section 9).

1. Admission Fee
2. Monthly Tuition Fee, 1 subject
3. Monthly Tuition Fee, 2 subjects
4. Half Monthly Tuition Fee, 1 subject
5. Half Monthly Tuition Fee, 2 subjects (assumed)

Each head carries, per center: fee amount, VAT (mode and rate, or manual), and BRAC Kumon commission %. The center owner or admin sets them. They live **inside the rate profile**, next to the method rates, so they get the existing behaviour for free: published versions, an effective date, and a snapshot stored on every entry so old entries never change when a rate changes.

The calculation does not change (decision Q2): net after deductions = amount − VAT − commission − method charge borne by the center. Commission base stays "amount minus VAT" (Q3). An illustration only: tuition Tk 2,500, VAT 0, commission 42%, bKash 1.15% gives commission 1,050.00, charge 28.75 and net 1,421.25.

A per-entry override of VAT or commission, with a reason, already exists and stays. An amount that differs from the fee schedule is allowed, requires a reason, and is flagged in reports.

### 3.3 Students and roll numbers

Fields: name, guardian name, primary phone, second phone, WhatsApp number, email, address, photo, enrolment date, status (active, inactive, withdrawn), current tuition head (1 or 2 subjects). The photo is optional, compressed on the device to roughly 150 KB, stored in a private bucket and shown through short-lived signed links, the same way settlement receipts are shown today.

**Roll number:** center acronym + YYMMDD + 3-digit counter, for example `BANS2` + `261213` + `001` gives `BANS2261213001`.
- The acronym is a per-center setting that you assign, unique across the platform. The existing center code (2 to 8 capital letters or digits) can serve as the acronym.
- The counter starts at 001 for each center and each registration date, in Asia/Dhaka time, and the maximum is 999 a day.
- The server assigns it when the registration syncs. The device creates the student with an ordinary unique ID immediately, so a phone with no network can still register a student and take the first fee. The roll shows as "pending" until the sync, exactly like entry numbers show `#LOCAL-…` today.
- A roll number never changes and is never reused.
- Students are never deleted. They are marked withdrawn, which also stops new dues.

### 3.4 Fee entries

**Admission:** search a student by name or guardian primary phone, the head is Admission Fee with the amount pre-filled, choose the method, add the transaction reference when the method needs one, save. A receipt follows.

**Tuition:** search a student, the head defaults to the student's current plan, choose the month being paid for, amount pre-filled, method, save. A receipt follows. The form warns when the same student, head and month is paid twice.

Both go through the same local-first save, sync, void and supersede paths as every entry today. Receipts print from local data, so they work offline.

### 3.5 Receipts

- One layout for Admission and one for Tuition. Contents: center name, legal entity name and address, receipt number (the entry number), date, student name and roll number, guardian name, fee head and the month paid for, amount, VAT, method and reference, issued by.
- A reprint is stamped "Duplicate". A voided entry prints "Void".
- The receipt is generated from the stored entry whenever it is needed. Nothing is stored twice.
- Default size A5 portrait through the print dialog, the same mechanism as the monthly statement, with the existing phone print hand-off.
- Bengali names must print correctly. The layout embeds a Bengali font.

### 3.6 Dues and the pending payments page

A **due** is one amount a student owes for one fee head for one month.
- A server job creates the month's dues on the 1st, for every active student's current tuition plan, using the fee schedule in force. The due date is a per-center setting (assumed: the 10th).
- A first month that starts mid-month uses a Half Monthly head, chosen by staff when the student is admitted.
- A due is closed by an ordinary fee entry. Withdrawn students get no new dues.

**The page:** pick a month, search, filter. Each row: student, roll number, guardian primary phone, fee head, amount, and a button.
- **Green Done:** opens the receipt.
- **Red Pending:** opens two options.
  - **Payment:** the fee entry form, pre-filled. Saving closes the due.
  - **Communication:** three options.
    1. **Call:** dials the guardian's primary phone.
    2. **SMS:** a ready text from the center's template, opened in the phone's own SMS app. The staff member presses send.
    3. **Mail:** a ready email from the center's template to the guardian's email.
  - I suggest a fourth, **WhatsApp**, because you already capture the guardian's WhatsApp number. It opens a chat with the template filled in.
- Each attempt is logged (who, when, which channel), so two staff do not chase the same parent on the same day.

**Templates:** per center, edited by the owner or admin. They use placeholders (`{student}`, `{guardian}`, `{amount}`, `{month}`, `{due_date}`, `{center}`), in Bangla or English. The app supplies a default text.

**Partial payments:** assumed not in the first version. A due is closed by one entry. A different amount needs a reason, and any remainder stays pending.

### 3.7 Expenses

- **Expense heads:** created and renamed only by the owner or admin. Starter list: Rent, Electricity Bill, WASA Bill, Misc. Staff can only pick from the list.
- **Entry:** date, head, amount, VAT (optional, per entry, with the center's default), payment method (cash, MFS, card), remark (required, free text), who and when.
- **Method charge:** computed from the center's published method rates and borne by the center, as for revenue.
- Immutable, with void and supersede, and it works offline, the same as revenue entries.
- **BRAC Kumon commission** is not typed. It is computed from the fee entries. In reports it appears as an expense line. I recommend making it a **monthly payable**, like VAT and method charges, so month close can track when it was paid to BRAC Kumon. That is also what the franchisor view needs (question 11).

### 3.8 Reports

All reports leave out voided and superseded entries, as the monthly report does today. Each has the period choices: this month, last month, 3 months, 6 months, this year. Exports use the existing CSV, XLSX and print paths.

| Report | Shows |
|---|---|
| Revenue by type | Per fee head: amount, VAT, commission, method charges, net, count. Total revenue |
| Expense by type | Per expense head: amount, VAT, method charges, count. Total expense |
| Cash flow | A monthly series. In: collections by method. Out: expenses, method charges, VAT paid, commission paid. Net cash flow. Opening balances are not tracked in this version |
| Bank reconciliation | The existing statement reconciliation (Mode A and the Mode B adapters). An extra comparison of deposits against the ledger by method is optional (question 10) |
| Pending payments | Section 3.6 |

"This year" needs a decision: calendar year or the Bangladesh fiscal year (July to June). Assumed calendar, with fiscal as a setting (question 9).

### 3.9 Franchisor account

**What it is:** one login for BRAC Kumon head office. It can only read and export.

**Views**
1. Revenue by center: period selector, totals for revenue, VAT, commission and net, ranked.
2. Center detail: revenue by fee head and by month.
3. Student level: roll number, name, fee head, month paid for, amount, date, receipt number.
4. Commission by center and month: what is due and, once commission is a payable, what was paid.
5. Exports: CSV, XLSX, print. Every export is logged.

**Safeguards**
- Created by the super admin only, and with two-factor sign-in.
- Sees only centers with an active **grant**. A grant records who gave it and when, and can be revoked. Whether a grant is given center by center or for all centers at once is your business decision (question 12).
- Guardian phone, email, address and the photo are **hidden** by default. The student's roll number and name are visible, because you asked for revenue "against which student".
- No write route accepts this role. A test proves it for every route, as the super-admin routes are tested today.
- Every view and export is written to an access log the super admin can read. I recommend each center can see when head office viewed or exported its data.

### 3.10 Language

The app is English only today, with one message file. Your receipts and your messages to parents will mostly be Bangla. I recommend the new screens, the receipts and the message templates are Bangla-ready from Phase 1, and the rest of the app follows. This is a decision (question 21).

---

## 4. Data model (indicative; the builder finalises)

Every table carries `center_id`, uses integer poisha, has row-level security, is written to the audit log, and follows the existing append-only rules.

| Table | Purpose | Main columns |
|---|---|---|
| `students` | One row per child | id, center_id, roll_no (unique per center), name, guardian_name, guardian_phone_1, guardian_phone_2, guardian_whatsapp, guardian_email, guardian_address, photo_path, tuition_fee_head_id, enrolled_on, status, created_by |
| `roll_counters` | Daily roll sequence | center_id, day, next_seq |
| `fee_heads` | The five heads per center | id, center_id, code, name, kind (admission, tuition, half), subjects (1 or 2), active |
| `fee_head_rates` | Rates inside a rate profile version | rate_profile_id, fee_head_id, amount_poisha, vat_mode, vat_value, commission_bps |
| `entries` (extended) | Fee payments | add student_id, fee_head_id, period_month (all optional, so old entries stay valid) |
| `fee_dues` | What a student owes | id, center_id, student_id, fee_head_id, period_month, amount_poisha, due_date, status, paid_entry_id |
| `expense_heads` | Expense list | id, center_id, name, active, sort_order |
| `expense_entries` | Expenses | id, center_id, expense_head_id, entry_date, amount_poisha, vat_poisha, method_id, charge_poisha, remark (required), created_by, plus the void and supersede fields |
| `message_templates` | Per center texts | center_id, channel (sms, email, whatsapp), language, subject, body |
| `communication_log` | Attempts | center_id, student_id, due_id, channel, by, at |
| `franchisor_grants` | Which centers head office may read | center_id, granted_by, granted_at, revoked_at |
| `franchisor_access_log` | What head office viewed | user_id, center_id, report, filters, at |

`user_role` gains `franchisor`.

---

## 5. Impact on what already exists

- **Sync engine and local database.** New local stores, a schema version bump, new operation types in the push function. Entries carry a snapshot with an engine version, and the server refuses a push with the wrong version with `upgrade_required`, which shows the non-dismissible "Application Update Required" screen. Keep the snapshot change additive so old devices are not locked out, and test it before release.
- **Calculation engine.** Per-head rates feed the same engine. No formula changes.
- **Rate profiles.** They gain fee head rates. The super admin's rate cloning has to carry them.
- **Settlements and month close.** Fee entries flow through unchanged. Expenses sit outside settlements until commission becomes a payable.
- **Audit.** Every new table is audited. Super-admin actions stay hidden from center audit pages, as decided on 2026-11-14.
- **Backup.** Students and photos must be in the nightly backup and the restore drill before the first real student is stored. Confirm the storage files are covered.
- **Demo site and marketing.** The demo seed has to include students, fee heads, dues and expenses, and the monthly reset has to recreate them. After each phase the tour stills and the video are re-shot.
- **APK updates.** Add an in-app "update available" notice with a download link (Phase 0). A minimum-version check is already a requirement in the super-admin doc (SA-CFG-04) and is not built.
- **Super-admin panel.** Gains the franchisor account, the grants and the access log.

---

## 6. Privacy, security and compliance (the students are children)

- Student names, photos and guardian contact details are personal data of minors. Collect the minimum. The photo is optional.
- Photos go in a private bucket, shown through short-lived signed links, never public links.
- The center that registers a student is responsible for the parents' consent. Provide a plain consent line the center can print or show at registration. I am not a lawyer and have not checked current Bangladesh data-protection rules. Have a local lawyer review the consent wording, the franchisor access and the retention before real student data is stored.
- **Erasure vs an immutable ledger.** Entries keep a copy of the customer name, and entries cannot be edited. A deletion request therefore needs an audited maintenance routine that anonymises the student and the copied names, using the pattern of the existing audited purge routine (CLT-D-030). Plan it before launch, not after.
- The franchisor sees the least data that serves the purpose (section 3.9), is logged, and is revocable.
- Storage has a cost. At roughly 150 KB a photo, 10,000 students is about 1.5 GB, which is more than the free Supabase storage tier gives. Budget for the paid plan before storing photos at scale.
- Backups hold this data. They are already encrypted; keep it that way and keep the keys out of the repo.

---

## 7. Phases

| Phase | Delivers | Depends on | Size | Done when |
|---|---|---|---|---|
| **0. Now** | Pilot starts on the **current app**. "Update available" notice in the app | Nothing | Small | A new APK shows a notice to older installs |
| **1. Students and fee receipts** | Fee heads and per-head rates, student registration with photo, roll numbers, admission and tuition entries, receipts with print, Bangla-ready receipts, demo seed and tour refresh | Phase 0 | Large | A center registers a student offline, takes an admission fee and a tuition fee, prints both receipts, and the numbers match the ledger |
| **2. Dues and pending page** | Monthly dues, the Green and Red page, Payment hand-off, call, SMS, mail and WhatsApp with center templates, attempt log | Phase 1 | Medium | The page matches the ledger for a whole month, and a pending row leads to a paid receipt |
| **3. Expenses and reports** | Expense heads and entries, revenue and expense by type, cash flow, commission as a payable, reconciliation hook-up | Phase 1 | Large | A month's reports reconcile to the entries and the settlements |
| **4. Franchisor view** | `franchisor` role, grants, revenue by center and student, commission view, exports, access log | Phase 1 (3 for commission paid) | Medium | One franchisor login reads only granted centers, can write nothing, and every view is logged |
| **5. Polish** | Full Bangla app, optional SMS gateway, deposits-vs-ledger check, partial payments, fiscal year | As needed | Medium | Per item |

The order of 2, 3 and 4 depends on what you need first: head-office visibility (put 4 early) or daily branch use (2 and 3 first). See question 2.

---

## 8. Acceptance (headline)

- A roll number is unique within a center, never reused, and follows `ACRONYM + YYMMDD + NNN`.
- A fee entry for a student calculates exactly like today's entries, and the snapshot records the head and its rates.
- Receipts print offline, show the roll number as pending until the sync, and a reprint says "Duplicate".
- A student and a fee taken offline sync without losing or duplicating anything.
- The pending page agrees with the ledger: a paid due is Green, an unpaid one is Red, and nothing is both.
- Every expense has a remark and a head from the center's list.
- Revenue by type and expense by type sum to the totals on the monthly report.
- A franchisor login receives 403 on every write route, sees only granted centers, and every export appears in the access log.
- Hidden fields (guardian phone, email, address, photo) never reach a franchisor response.
- After each phase: the demo seed, the monthly reset and the tour videos are updated.

---

## 9. Open questions and assumptions

| # | Question | Assumed until you answer | Blocks |
|---|---|---|---|
| 1 | Is item (e) "Half Monthly Tuition Fee, 2 subjects"? Your list repeats "Monthly Tuition Fee, 2 Sub" | Yes | Phase 1 |
| 2 | What matters first: franchisor visibility, or branch daily use (dues, expenses)? | Branch use first, franchisor after Phase 1 | Order of 2 to 4 |
| 3 | Acronym format: "3 letters and 1 number" or the example BANS2 (4 letters and 1 number)? Who assigns it? | Per-center setting you assign; the center code can be reused | Phase 1 |
| 4 | Roll counter: resets daily (max 999), or a running counter per center? | Resets daily | Phase 1 |
| 5 | Is commission % set per fee head, or once per center? | Per head | Phase 1 |
| 6 | VAT per head: a rate, or a fixed amount? | Mode and rate, like today | Phase 1 |
| 7 | Partial payments of a due | Not in the first version | Phase 2 |
| 8 | Due date of the monthly fee | 10th, per-center setting | Phase 2 |
| 9 | "This Year": calendar year or fiscal (July to June) | Calendar, fiscal as a setting | Phase 3 |
| 10 | "Bank reconciliation": the existing statement reconciliation, or also deposits against the ledger? | Existing only | Phase 3 |
| 11 | Make BRAC Kumon commission a monthly payable so its payment is tracked? | Yes | Phase 3 and 4 |
| 12 | Franchisor: all centers at once, or each center opts in? Which fields? Do centers see when head office viewed? | Opt-in grants; roll number and name only; centers can see | Phase 4 |
| 13 | SMS: open the phone's SMS app with the text, or a paid SMS gateway? | Phone's SMS app | Phase 2 |
| 14 | Mail: open the mail app, or send from the system? | Mail app link first | Phase 2 |
| 15 | Receipt size: A5 or A4 through print, or a thermal printer? | A5 through print | Phase 1 |
| 16 | Can staff register students and record fees, or only owner and admin? | Staff can | Phase 1 |
| 17 | Is the student photo required? | Optional | Phase 1 |
| 18 | Do you track which subjects a student takes, or only 1 or 2? | Only the count | Phase 1 |
| 19 | Who may withdraw a student? | Owner and admin | Phase 1 |
| 20 | Consent wording and data retention for minors | A lawyer reviews before real data | Phase 1 |
| 21 | Bangla: new screens, receipts and templates in Phase 1, full app later? | Yes | Phase 1 |

You own the business and legal decisions (CLT-D-035). The builder owns the technical ones.

---

## 10. Out of scope for now

Online fee collection or a payment gateway, accounting or tax filing, payroll, inventory, a parent app or portal, attendance, worksheets and grading, a second currency, iOS, Google Play, and bulk WhatsApp messaging through an API.

---

## 11. Risks, bluntly

1. **Scope against the pilot.** This is months of work. If the first center must wait for it, you lose the learning the pilot gives. Start the pilot on what exists.
2. **Children's data.** One leak or complaint can end the product. Minimise the data, get the consent wording reviewed, and test backups and erasure before real students go in.
3. **Franchisor politics.** Branches are independent owners. A head-office view that surprises them will cost you the branches. Disclose it and make it opt-in, or start with head office's own sign-off and a clear notice to every branch.
4. **Version lock-out.** A calculation or snapshot change can block old installs. Keep changes additive and ship the update notice first.
5. **Hosting cost.** Photos and student rows leave the free tiers. Know the monthly cost before you set the price.
6. **Promising early.** Outreach must describe only what has shipped.

---

## 12. Next steps

1. **You:** answer the open questions, above all 1, 2, 3, 5 and 12.
2. **Claude:** turn your answers into v0.2 of this plan and one builder brief per phase, in the numbered plan format the repo already uses.
3. **Builder:** Phase 0 (the update notice), then the Phase 1 plan document for review before any code.
4. **Both:** after each phase, update the demo seed, re-shoot the tour, and only then add the new feature to the outreach messages.
