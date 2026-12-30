# Personal Work Logger

A **zero-cost, private, self-hosted** personal work logging application built on **Google Apps Script + Google Sheets + Telegram Bot API**.

Log when you start working, when you stop, and what you do in between — from your laptop web dashboard or your phone via Telegram — and generate **AI-ready factual reports** you can paste directly into ChatGPT, Claude, Gemini, or any chatbot.

---

## Key Features

- **Zero recurring cost:** Runs entirely on your free Google account and a free Telegram bot. No servers, no Firebase, no Supabase, no paid AI APIs.
- **Dual input, one backend:** Both the responsive web dashboard and Telegram feed into the exact same `processMessage_()` pipeline and append-only event log.
- **Deterministic command & NL parsing:** Recognizes explicit commands (`/workstart`, `/end`, `/project`, `/status`, `/summary`, `/help`, `Start session`, `End session`, `Project: Name`) plus conservative natural-language phrases (`Starting work`, `Beginning my work session`, `Done for today`, `Finished for now`, `Stopping work`). Ambiguous messages are always saved verbatim as activities. Telegram `/start` only shows help and never starts a session.
- **Safe time tracking:** Uses server-generated UTC timestamps (default display timezone: `Asia/Kolkata`, configurable later), calculates exact duration in seconds, excludes breaks, prevents simultaneous open sessions, never silently closes sessions, and flags overnight or long sessions as `NEEDS_REVIEW`.
- **Full audit trail & corrections:** `Events` is strictly append-only. Timestamp corrections, forgotten manual sessions, and activity project reassignments record who/when/why in audit history.
- **Project management:** Case- and whitespace-insensitive deduplication, renaming without breaking history, active session switching, archive/restore, and project-wise hour totals.
- **AI-ready reporting & exports:** Daily, Weekly (Monday–Sunday), Monthly, Project-wise, and Custom Date Range reports in **Markdown** (optimised for AI chatbots), **CSV** (formula-injection safe), and **JSON**. Reports strictly separate **Logged Facts** from **Calculated Observations** and never invent accomplishments.
- **Security built in:** Salted iterated SHA-256 passphrase auth, persistent rate limiting, expiring server-side session tokens, `LockService` concurrency protection, Script Properties for secrets, webhook secret validation, numeric Telegram user ID allowlist, idempotent `update_id` handling, and HTML escaping everywhere.

---

## Architecture Overview

```text
  Phone (Telegram App)             Laptop / Phone (Browser)
         │                                    │
         ▼                                    ▼
  Telegram Bot API                 Apps Script HTML Service
  POST /exec?secret=...            (Index.html + CSS + JS)
         │                                    │
         ▼                          google.script.run(authToken, ...)
     doPost(e)                                │
  (secret + user allowlist                    ▼
   + update_id dedup)                Authenticated API
         │                                    │
         └──────────────┬─────────────────────┘
                        ▼
               processMessage_()
          (LockService + Deterministic
             Parser + Time Engine)
                        │
        ┌───────────────┴───────────────┐
        ▼                               ▼
  Private Google Sheet           Script Properties
  (Events, Sessions,             (Passphrase hash, Bot
   Projects, Settings)            token, Webhook secret,
                                  Allowed TG user IDs)
```

---

## File Map

| File | Purpose |
| --- | --- |
| `Code.gs` | Complete Google Apps Script V8 backend (auth, parser, domain engine, reports, exports, Telegram webhook, setup helpers, built-in `runSelfTests()`) |
| `Index.html` | Responsive HTML dashboard template (login screen, 5 views, 4 modals) |
| `CSS.html` | Modern light/dark responsive styles (mobile bottom nav + desktop sidebar) |
| `JavaScript.html` | Client-side UI logic, live timer, XSS escaping, exports, `google.script.run` wrapper |
| `appsscript.json` | Apps Script V8 manifest (timezone `Asia/Kolkata`, minimal OAuth scopes) |
| `SETUP_GUIDE.md` | Complete beginner-friendly step-by-step setup, deployment, Telegram, and backup guide |
| `DATA_MODEL.md` | Exact schema documentation for the 4 Google Sheets tabs and Script Properties |
| `TEST_PLAN.md` | Automated test matrix (all 16+ scenarios) and manual end-to-end checklist |
| `tests/run_tests.html` | Standalone automated test runner executing `Code.gs` against faithful GAS mocks |

---

## Quick Start

Start with **[SETUP_GUIDE.md](SETUP_GUIDE.md)** — it walks you through every single click from creating the Apps Script project to connecting Telegram and running your first backup.

## Known Limitations (Honest & Transparent)

1. **Google Apps Script `doPost(e)` does not expose HTTP headers.** For this reason, Telegram webhook validation uses a high-entropy `?secret=...` query parameter over HTTPS instead of the `X-Telegram-Bot-Api-Secret-Token` header.
2. **Publicly reachable Web App URL:** For Telegram to deliver webhooks, the Apps Script Web App must be deployed with *Who has access: Anyone*. Data remains protected because the Google Sheet stays strictly **private**, the dashboard requires your passphrase (server-side verified), and `doPost` requires both the webhook secret and your numeric Telegram user ID.
3. **No root-level Service Worker PWA on Apps Script:** Apps Script serves HTML inside a sandboxed iframe, so true offline Service Worker caching isn't available without external hosting. Instead, the app provides mobile **Add to Home Screen** instructions plus Telegram as a fast native mobile client.
4. **Google Sheets scale:** Ideal for personal logging (tens of thousands of rows easily). Download periodic JSON/CSV backups from **Settings & Backup** and consider archiving old years if your `Events` tab ever exceeds ~50,000 rows.
5. **Apps Script daily quotas:** Free Google accounts include generous daily limits for `UrlFetchApp` and script execution (more than enough for personal logging).
