# Data Model — Personal Work Logger

Personal Work Logger uses a **private Google Sheet** as its database (4 tabs) plus **Google Apps Script Script Properties** for secrets. Never make the Google Sheet publicly shared.

All timestamps stored in the `Timestamp`, `StartTimestamp`, `EndTimestamp`, `CreatedAt`, and `UpdatedAt` columns are **server-generated UTC ISO-8601 strings** (e.g. `2026-12-30T11:37:33.123Z`). Display dates and times are always computed using the configured IANA timezone (default: `Asia/Kolkata`).

To prevent Google Sheets formula injection, user-entered text cells written by the app are formatted as plain text (`@`).

---

## Tab 1: `Events` (Append-Only Audit Log)

Every message, command, Telegram update, session change, project switch, system review flag, and correction is recorded here. Rows in `Events` are **never edited or deleted** by normal application operation.

| Column | Type | Required | Description |
| --- | --- | --- | --- |
| `EventId` | String | Yes | Unique ID (`EVT-<yyyyMMddHHmmss>-<rand>`) |
| `Timestamp` | ISO-8601 UTC String | Yes | Exact server timestamp when the event was recorded |
| `LocalDate` | String (`yyyy-MM-dd`) | Yes | Calendar date in configured timezone |
| `LocalTime` | String (`HH:mm:ss`) | Yes | Wall-clock time in configured timezone |
| `Channel` | Enum | Yes | `web`, `telegram`, or `system` |
| `OriginalMessage` | String | Yes | Exact original text submitted by the user (preserved verbatim) |
| `ParsedEventType` | Enum | Yes | See list below |
| `SessionId` | String | No | Linked session ID (`SES-...`), blank if not applicable |
| `ProjectId` | String | No | Linked project ID (`PRJ-...`), blank if unassigned |
| `ProcessingStatus` | Enum | Yes | `PROCESSED`, `IGNORED`, `REJECTED`, `NEEDS_REVIEW`, `CORRECTED`, `FAILED` |
| `ExternalId` | String | No | External deduplication ID (e.g. `tg:123456789` for Telegram `update_id`) |
| `Metadata` | JSON String | No | Non-secret structured context (actor, targetEventId, correction fields, reason) |

### `ParsedEventType` Values

- `START_SESSION` — Started a new work session
- `END_SESSION` — Closed the active work session
- `ACTIVITY` — Work activity update (including ambiguous messages)
- `SET_PROJECT` — Switched or assigned active project
- `COMMAND_SUMMARY` — Requested summary report
- `COMMAND_STATUS` — Requested current session status
- `COMMAND_HELP` — Requested help instructions
- `TELEGRAM_START_HELP` — Telegram `/start` command (shows help only; never starts a session)
- `DUPLICATE_START_IGNORED` — Start command arrived while a session was already open/needs review
- `END_WITHOUT_OPEN_SESSION` — End command arrived when no session was open
- `CORRECTION` — Audit entry recording a manual correction to a session or event project attribution
- `SYSTEM_REVIEW_FLAG` — Automatic flag marking an overnight or unusually long open session as `NEEDS_REVIEW`
- `UNAUTHORIZED_TELEGRAM` — Rejected Telegram webhook from a non-allowlisted user (message text redacted)

---

## Tab 2: `Sessions`

Stores one row per work session. Durations are always calculated from exact `StartTimestamp` and `EndTimestamp` epoch milliseconds — never from rounded clock strings.

| Column | Type | Required | Description |
| --- | --- | --- | --- |
| `SessionId` | String | Yes | Unique ID (`SES-<yyyyMMddHHmmss>-<rand>`) |
| `StartTimestamp` | ISO-8601 UTC String | Yes | Exact session start time |
| `EndTimestamp` | ISO-8601 UTC String | No | Exact session end time (blank while open) |
| `DurationSeconds` | Integer | Yes | Exact duration in seconds (`0` while open; recomputed on close/correction) |
| `DisplayDuration` | String | Yes | Human-readable duration (e.g. `2h 15m 30s`, `0m` while open) |
| `Status` | Enum | Yes | `OPEN`, `CLOSED`, or `NEEDS_REVIEW` |
| `ProjectId` | String | No | Current project attributed to the session (`PRJ-...`) |
| `Notes` | String | No | Optional session notes or closing summary |
| `CreatedAt` | ISO-8601 UTC String | Yes | When the session row was created |
| `UpdatedAt` | ISO-8601 UTC String | Yes | When the session row was last updated |
| `CorrectionHistory` | JSON String | No | Array of `{ at, by, channel, reason, changes }` records |

### Session Status Transitions

```text
(none)  --[start command]--> OPEN
OPEN    --[end command]----> CLOSED
OPEN    --[overnight/long]-> NEEDS_REVIEW   (never silently closed)
NEEDS_REVIEW --[end cmd]---> CLOSED
NEEDS_REVIEW --[correction]-> CLOSED (or OPEN if end time not supplied)
CLOSED  --[correction]-----> CLOSED (with CorrectionHistory + CORRECTION event)
```

---

## Tab 3: `Projects`

Stores projects with case- and whitespace-insensitive deduplication.

| Column | Type | Required | Description |
| --- | --- | --- | --- |
| `ProjectId` | String | Yes | Unique ID (`PRJ-<yyyyMMddHHmmss>-<rand>`) |
| `Name` | String | Yes | Display name (trimmed, single-spaced) |
| `NormalizedName` | String | Yes | Lowercase collapsed key used to prevent duplicates |
| `Description` | String | No | Optional short description |
| `Status` | Enum | Yes | `ACTIVE` or `ARCHIVED` |
| `CreatedAt` | ISO-8601 UTC String | Yes | Creation timestamp |
| `UpdatedAt` | ISO-8601 UTC String | Yes | Last rename/status-change timestamp |

Renaming a project updates `Name` and `NormalizedName` while keeping `ProjectId` unchanged, so all historical sessions and events automatically show the updated name.

---

## Tab 4: `Settings` (Non-Secret Settings Only)

Stores only non-sensitive application preferences. **Never store passwords, passphrase hashes, Telegram bot tokens, webhook secrets, or auth tokens in this sheet.**

| Key | Default Value | Description |
| --- | --- | --- |
| `APP_NAME` | `Personal Work Logger` | Display title shown in UI and reports |
| `TIMEZONE` | `Asia/Kolkata` | IANA timezone used for dates, reports, and overnight detection |
| `LONG_SESSION_THRESHOLD_HOURS` | `12` | Open sessions exceeding this duration are flagged `NEEDS_REVIEW` |
| `OVERNIGHT_REVIEW_ENABLED` | `true` | Flag open sessions that started on a previous local calendar date |
| `DEFAULT_PROJECT_ID` | `""` | Optional default project when starting a session without specifying one |
| `WEEK_START` | `MONDAY` | Fixed Monday–Sunday reporting week |
| `SCHEMA_VERSION` | `1.0.0` | Internal data schema version |

---

## Script Properties (Secrets & Access Control — NOT in Google Sheets)

Configured in **Apps Script Editor → Project Settings → Script Properties**:

| Property Name | Purpose |
| --- | --- |
| `SPREADSHEET_ID` | Google Sheet ID used as the database |
| `APP_PASSPHRASE_HASH` | Salted iterated SHA-256 hash (`v1$<iter>$<salt>$<hash>`) of dashboard passphrase |
| `TELEGRAM_BOT_TOKEN` | Token issued by `@BotFather` |
| `TELEGRAM_WEBHOOK_SECRET` | High-entropy random secret checked on every `doPost` webhook call |
| `TELEGRAM_ALLOWED_USER_IDS` | Comma-separated numeric Telegram user IDs allowed to interact with the bot |
| `WEB_APP_URL` | Deployed Apps Script `/exec` URL (used by `registerTelegramWebhook()`) |
| `SESSION_TTL_MINUTES` | Optional dashboard login expiration in minutes (default `720` = 12 hours) |
| `AUTH_STATE_JSON` | Internal server-side auth session hashes and failed-login rate-limit state |

> **Temporary property (auto-deleted):** When setting or rotating your dashboard passphrase, you may temporarily add `INITIAL_PASSPHRASE` and run `setAppPassphrase()`. The function hashes it, saves `APP_PASSPHRASE_HASH`, and immediately deletes `INITIAL_PASSPHRASE`.
