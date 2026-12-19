# Auth email templates — dp Ledger Track

The five Supabase Auth emails are **not stored in this repository**. They live only in the
Supabase dashboard, under **Authentication → Emails**, in each project. Changing them needs
a person with dashboard access, twice: once for the **production** project
(`tobobydowcglgmpsrxui`) and once for the **demo** project.

This file is the source of truth for the wording. Paste from here, do not retype.

**Template edits need custom SMTP or the Pro plan.** On a free project with the default
email provider, Supabase refuses the change (API: `400 entitlement_required`; the dashboard
editor is blocked too) for any project created on or after 2026-06-01.

- Sender name (SMTP "from" name): **dp Ledger Track**
- Reply-to / support address: `admin@klt.digital-papyrus.com`
- Brand colour for the button: `#004E98`; text colour `#0D1B32`; background `#F6F5F1`.

Every template below keeps the Supabase variables exactly as Supabase emits them:
`{{ .ConfirmationURL }}`, `{{ .Token }}`, `{{ .Email }}`, `{{ .NewEmail }}`, `{{ .SiteURL }}`.
Do not rename them.

---

## 1. Invite user

**Subject**

```
You are invited to dp Ledger Track
```

**Body**

```html
<h2>You are invited to dp Ledger Track</h2>
<p>Your centre's ledger is ready. Set your password to start recording fee payments.</p>
<p>
  <a href="{{ .ConfirmationURL }}"
     style="background:#004E98;color:#ffffff;padding:12px 20px;border-radius:8px;text-decoration:none;display:inline-block">
    Set your password
  </a>
</p>
<p>This link works once and expires. If you did not expect this invitation, ignore this email.</p>
<p>dp Ledger Track — payment ledger for centre fee payments.<br />Help: admin@klt.digital-papyrus.com</p>
```

---

## 2. Reset password (recovery)

**Subject**

```
Reset your dp Ledger Track password
```

**Body**

```html
<h2>Reset your password</h2>
<p>Use the button below to choose a new password for {{ .Email }}.</p>
<p>
  <a href="{{ .ConfirmationURL }}"
     style="background:#004E98;color:#ffffff;padding:12px 20px;border-radius:8px;text-decoration:none;display:inline-block">
    Choose a new password
  </a>
</p>
<p>If you did not ask for this, you can ignore this email. Your password stays the same.</p>
<p>dp Ledger Track — payment ledger for centre fee payments.<br />Help: admin@klt.digital-papyrus.com</p>
```

---

## 3. Confirm signup

**Subject**

```
Confirm your dp Ledger Track account
```

**Body**

```html
<h2>Confirm your account</h2>
<p>Confirm {{ .Email }} to finish setting up your dp Ledger Track account.</p>
<p>
  <a href="{{ .ConfirmationURL }}"
     style="background:#004E98;color:#ffffff;padding:12px 20px;border-radius:8px;text-decoration:none;display:inline-block">
    Confirm account
  </a>
</p>
<p>If you did not create this account, ignore this email.</p>
<p>dp Ledger Track — payment ledger for centre fee payments.<br />Help: admin@klt.digital-papyrus.com</p>
```

---

## 4. Magic link

**Subject**

```
Your dp Ledger Track sign-in link
```

**Body**

```html
<h2>Sign in to dp Ledger Track</h2>
<p>Use the button below to sign in as {{ .Email }}. The link works once and expires shortly.</p>
<p>
  <a href="{{ .ConfirmationURL }}"
     style="background:#004E98;color:#ffffff;padding:12px 20px;border-radius:8px;text-decoration:none;display:inline-block">
    Sign in
  </a>
</p>
<p>If you did not ask for this link, ignore this email.</p>
<p>dp Ledger Track — payment ledger for centre fee payments.<br />Help: admin@klt.digital-papyrus.com</p>
```

---

## 5. Change email address

**Subject**

```
Confirm your new email address for dp Ledger Track
```

**Body**

```html
<h2>Confirm your new email address</h2>
<p>Confirm the change from {{ .Email }} to {{ .NewEmail }} for your dp Ledger Track account.</p>
<p>
  <a href="{{ .ConfirmationURL }}"
     style="background:#004E98;color:#ffffff;padding:12px 20px;border-radius:8px;text-decoration:none;display:inline-block">
    Confirm new address
  </a>
</p>
<p>If you did not ask for this change, ignore this email and tell your administrator.</p>
<p>dp Ledger Track — payment ledger for centre fee payments.<br />Help: admin@klt.digital-papyrus.com</p>
```

---

## 6. Reauthentication (six digits)

Supabase also sends a reauthentication code. No product name is in it; leave it as it is.

---

## Checklist for the person applying these

1. Supabase dashboard → correct project → Authentication → Emails.
2. Open each template, replace the subject and the body with the block above.
3. Check the project's SMTP "sender name" reads **dp Ledger Track** (Auth → SMTP settings).
4. Send one test invite and one test reset to a real mailbox you own.
5. Repeat steps 1–4 in the other project (production **and** demo).
6. Record the date and the person in `docs/orchestration/LEDGER.md`.
