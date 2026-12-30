# Personal Work Logger — Quick Guide

A free, private work tracker built on **Google Sheets + Google Apps Script + Telegram**.
Log work from your **laptop/phone dashboard** or **Telegram** — both save to the same private Google Sheet.

---

## What It Does

- Tracks **when you start**, **when you stop**, and **what you do in between**.
- Uses **server timestamps** (default timezone: `Asia/Kolkata`, changeable in Settings).
- Counts **exact seconds** worked. Breaks between sessions never count.
- Prevents duplicate open sessions and flags forgotten overnight/long sessions as **`NEEDS_REVIEW`** (never silently closes them).
- Keeps **`Events` append-only** (every message & correction keeps full audit history).
- Generates **AI-ready factual reports** (no invented tasks) for ChatGPT, Claude, or Gemini.

---

## Everyday Commands (Web Box & Telegram)

| Command | Action |
| --- | --- |
| `/workstart` or `Start session` | Start a work session |
| `/workstart Project Name` | Start a session under a project |
| `/end` or `End session` | Stop the active session |
| `/end short note` | Stop session with a closing note |
| `/project Name` or `Project: Name` | Switch active project (auto-creates if new) |
| `/status` or `status` | Show current session, elapsed time & today total |
| `/summary` (`today` / `yesterday` / `week` / `month`) | Show quick work summary |
| `/help` or `help` | Show command list |
| `/start` *(Telegram)* | Shows help only — never starts a session |

**Natural phrases supported:** `Starting work`, `Beginning my work session`, `Done for today`, `Finished for now`, `Stopping work`.
**Everything else** (including ambiguous text like *"almost done for today with QA"*) is saved verbatim as an activity update.

---

## Dashboard Pages

| Page | Purpose |
| --- | --- |
| **Dashboard** | Today's total, completed sessions, live timer, Start/End buttons, message box, timeline (`Fix Project` on activities) |
| **Sessions** | Filter (`All`, `Open`, `Needs Review`, `Closed`), fix wrong timestamps, add forgotten sessions, view audit trail |
| **Reports** | Daily, Weekly (Mon–Sun), Monthly, Project-wise, Custom range; **Copy Markdown for AI**, Download `.md` / `.csv` / `.json` |
| **Projects** | Create, rename, archive/restore projects (duplicates by case/spaces blocked) |
| **Settings & Backup** | Timezone, long-session threshold, overnight check, default project, JSON/CSV backups, setup status checks |

---

## How to Update Your Passphrase

1. Open your project at [script.google.com](https://script.google.com).
2. Click **Project Settings** (gear icon on the left) → **Script Properties**.
3. Click **Add script property**:
   - **Property:** `INITIAL_PASSPHRASE`
   - **Value:** your new passphrase (10+ characters)
4. Click **Save script properties**.
5. Go back to **Editor (`Code.gs`)**, choose **`setAppPassphrase`** in the top dropdown, and click **Run**.

What happens automatically:
- Your new passphrase is stored as a **salted hash** (`APP_PASSPHRASE_HASH`).
- `INITIAL_PASSPHRASE` is **immediately deleted**.
- All active browser logins are **signed out** so only the new passphrase works.

---

## Where Your Data Lives

- **Google Sheet (4 tabs, keep Private):** `Events` (raw log), `Sessions` (start/end/duration), `Projects`, `Settings` (non-secret only).
- **Script Properties (private secrets):** `SPREADSHEET_ID`, `APP_PASSPHRASE_HASH`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_ALLOWED_USER_IDS`, `WEB_APP_URL`.

---

## After Editing Code in Apps Script

Always update the **same** deployment URL:
**Deploy → Manage deployments → Edit (pencil) → Version: New version → Deploy**.

---

## Quick Backup

Open the dashboard → **Settings & Backup → Download Full Backup (JSON)** (or export individual CSVs). Backups never contain secrets.
