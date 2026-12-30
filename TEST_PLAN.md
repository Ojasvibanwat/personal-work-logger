# Test Plan & Acceptance Checklist — Personal Work Logger

Automated tests live in **[tests/run_tests.html](tests/run_tests.html)** (runs the real `Code.gs` code against faithful Google Apps Script V8 mocks) AND inside `Code.gs` via the built-in **`runSelfTests()`** function (runs safely in memory inside Apps Script without touching your real Google Sheet).

---

## Automated Test Matrix (All 16 Required Scenarios + Extras)

| # | Scenario | Automated Verification | Expected Outcome |
| --- | --- | --- | --- |
| 1 | Start a session | `tests/run_tests.html` #1, `runSelfTests` #1 | Explicit (`Start session`, `/workstart`) & NL (`Starting work`, `Beginning my work session`) create an `OPEN` session with server UTC timestamp |
| 2 | Post multiple activity updates | `tests/run_tests.html` #2, `runSelfTests` #2 | Multiple updates linked to active `SessionId`; ambiguous messages (`Almost done for today...`, `Thinking about starting work...`) saved verbatim as `ACTIVITY` |
| 3 | End a session | `tests/run_tests.html` #3, `runSelfTests` #3 | `End session`, `/end`, `Done for today`, `Finished for now`, `Stopping work` close the session cleanly |
| 4 | Calculate duration correctly | `tests/run_tests.html` #3&4, `runSelfTests` #4 | Exact second-level duration from UTC epoch milliseconds; breaks between sessions never counted |
| 5 | Prevent duplicate starts | `tests/run_tests.html` #5, `runSelfTests` #5 | Second start while session is `OPEN` or `NEEDS_REVIEW` is ignored and logged as `DUPLICATE_START_IGNORED` |
| 6 | Handle end without start | `tests/run_tests.html` #6, `runSelfTests` #6 | Message saved as `END_WITHOUT_OPEN_SESSION`; clear reply explains no session is open |
| 7 | Assign projects & dedup | `tests/run_tests.html` #7, `runSelfTests` #7 | `Project: Name` & `/project Name` deduplicate case/whitespace; rename preserves history; event reassignment keeps `Events` append-only |
| 8 | Forgotten open session | `tests/run_tests.html` #8, `runSelfTests` #8 | Overnight or `>= threshold` open session marked `NEEDS_REVIEW`, never silently closed, flagged once via `SYSTEM_REVIEW_FLAG` |
| 9 | Correct timestamps & manual add | `tests/run_tests.html` #9, `runSelfTests` #9 | Editing timestamps recomputes exact duration, validates `end > start`, appends to `CorrectionHistory` and `CORRECTION` event |
| 10 | Daily, weekly, monthly, project & custom reports | `tests/run_tests.html` #10&11, `runSelfTests` #10 | Monday–Sunday weeks, accurate month bounds, unassigned activities separated, warnings & deterministic observations included |
| 11 | Export Markdown, CSV & JSON | `tests/run_tests.html` #10&11, `runSelfTests` #11 | AI-ready Markdown separates Logged Facts vs. Observations; valid RFC-4180 CSV; structured valid JSON |
| 12 | Telegram update idempotency & `/start` | `tests/run_tests.html` #12, `runSelfTests` #12 | Duplicate `update_id` blocked via cache AND permanent `ExternalId` sheet check; `/start` only shows help |
| 13 | Reject unauthorized Telegram users | `tests/run_tests.html` #13, `runSelfTests` #13 | Wrong secret rejected immediately; non-allowlisted user rejected, message redacted in audit log, no private data exposed |
| 14 | Reject unauthorized dashboard requests | `tests/run_tests.html` #14, `runSelfTests` #14 | Missing/invalid/expired/logged-out tokens return `UNAUTHORIZED`; 5 bad logins trigger 15-minute lockout |
| 15 | Escape malicious HTML & CSV formulas | `tests/run_tests.html` #15, `runSelfTests` #15 | `<script>`/`onerror` escaped cleanly; CSV cells starting with `=`, `+`, `-`, `@` prefixed with `'`; secrets redacted from error logs |
| 16 | Handle timezone & DST boundaries | `tests/run_tests.html` #16, `runSelfTests` #16 | `2026-12-30T18:30:01Z` maps to `2026-12-31` in `Asia/Kolkata`; EDT (`UTC-4`) vs EST (`UTC-5`) parsed accurately |
| 17 | No secret leakage in diagnostics | `tests/run_tests.html` #17 | `getSettings()` & `getDiagnostics()` return booleans/counts only — never bot token, webhook secret, or passphrase hash |

---

## How to Run Automated Tests

### Option A: In Your Browser (Local)
Open `tests/run_tests.html` in Chrome or Edge. You should see `RESULTS: 16/16 PASSED, 0 FAILED` (covering all 17 numbered scenarios plus test #0 which runs the entire built-in `runSelfTests()` suite).

### Option B: Inside Google Apps Script
1. Open `Code.gs` in the Apps Script editor.
2. Select **`runSelfTests`** in the function dropdown.
3. Click **Run** and inspect the Execution log (`Self-Tests: 16/16 passed.`).

---

## Manual End-to-End Acceptance Checklist (After Deployment)

- [ ] Google Sheet `Personal Work Logger DB` is **Restricted / Private** (not shared publicly).
- [ ] All 4 tabs exist with correct headers (`Events`, `Sessions`, `Projects`, `Settings`).
- [ ] `INITIAL_PASSPHRASE` is deleted from Script Properties; only `APP_PASSPHRASE_HASH` exists.
- [ ] Wrong passphrase shows remaining attempts; 5 failures lock sign-in for 15 minutes.
- [ ] Web Dashboard opens cleanly on both laptop and phone (no horizontal overflow).
- [ ] Sending `/start` in Telegram shows help and does **not** start a session.
- [ ] Sending `/workstart Client Alpha` in Telegram starts a session visible on the web dashboard after Refresh.
- [ ] Sending an activity on Telegram and another on Web both appear in the same `Events` tab.
- [ ] Clicking **End Session** shows exact duration and increments Completed Sessions.
- [ ] Attempting to post `<img src=x onerror=alert(1)>` as an activity displays literally as plain text (no popup alert!).
- [ ] Sending a message from a different Telegram account (or testing with a fake secret URL) does **not** expose any work logs.
- [ ] Reports generate cleanly for Daily, Weekly (Mon–Sun), Monthly, Project-wise, and Custom ranges.
- [ ] **Copy Markdown for AI**, **Download .md**, **Download .csv**, **Download .json**, and **Download Full Backup (JSON)** all work.
- [ ] Editing a session timestamp saves `CorrectionHistory` and appends a `CORRECTION` row to `Events`.
- [ ] Clicking **Sign Out** returns to the login screen and invalidates the session token server-side.
