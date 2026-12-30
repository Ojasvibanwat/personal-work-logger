# Beginner-Friendly Setup & Deployment Guide

This guide walks you through setting up **Personal Work Logger** from scratch. You do **not** need to write or edit any code — only copy and paste the provided files, fill in your own secret values, and click a few buttons.

> **Safety reminder:** Never share your Google Sheet publicly, never share screenshots of your Script Properties, and never paste your Telegram Bot Token or Webhook Secret into public chats or code files.

---

## Step 1: Create Your Google Apps Script Project

1. Open [script.google.com](https://script.google.com) in your browser and sign in with your Google account.
2. Click **New project** (top-left).
3. Click **Untitled project** at the top and rename it to **`Personal Work Logger`**.

---

## Step 2: Copy the Project Files Into Apps Script

In the left sidebar of the Apps Script editor, you will see **Files** (`Code.gs`). Add each file carefully so the **exact file names** match:

1. **`Code.gs`**
   - Click `Code.gs`, select all existing text, delete it, and paste the full contents of `Code.gs`.
2. **`Index.html`**
   - Click the **+** next to Files → **HTML**.
   - Name it **`Index`** (Apps Script adds `.html` automatically).
   - Replace all contents with the contents of `Index.html`.
3. **`CSS.html`**
   - Click **+** → **HTML** → name it **`CSS`**.
   - Replace all contents with the contents of `CSS.html`.
4. **`JavaScript.html`**
   - Click **+** → **HTML** → name it **`JavaScript`**.
   - Replace all contents with the contents of `JavaScript.html`.
5. **`appsscript.json`** (manifest)
   - Click the **gear icon (Project Settings)** on the left.
   - Check the box **Show "appsscript.json" manifest file in editor**.
   - Go back to **Editor**, click `appsscript.json`, and replace all contents with `appsscript.json`.
6. Click the **Save** icon (floppy disk) or press `Ctrl+S`.

---

## Step 3: Create Your Private Google Sheet Database

You do not even need to create the columns by hand!

1. In the Apps Script editor, open `Code.gs`.
2. In the function dropdown at the top toolbar (next to **Run**), select **`setupDatabase`**.
3. Click **Run**.
4. Google will ask for permissions (**Authorization required**):
   - Click **Review permissions**.
   - Choose your Google account.
   - If you see *"Google hasn't verified this app"*, click **Advanced** → **Go to Personal Work Logger (unsafe)**. *(This is normal for your own personal Apps Script project.)*
   - Click **Allow**.
5. After it finishes, look at the **Execution log** at the bottom:
   - It prints the URL of your brand-new **private** Google Sheet (`Personal Work Logger DB`).
   - All 4 tabs (`Events`, `Sessions`, `Projects`, `Settings`) and headers are already created!
   - Your Sheet ID is automatically saved in **Script Properties** as `SPREADSHEET_ID`.

> **Want to use an existing Google Sheet instead?** Copy the long ID from its URL (`https://docs.google.com/spreadsheets/d/THIS_PART_HERE/edit`), add it in **Project Settings → Script Properties** under key `SPREADSHEET_ID`, and then run `setupDatabase`.

**Important:** Keep the Google Sheet **Restricted / Private** (only you can access it). Never set Share to "Anyone with the link".

---

## Step 4: Set Your Strong Dashboard Passphrase

Use a strong passphrase of **at least 10 characters** (for example, 3–4 random words plus numbers/symbols). Do **not** use a short PIN.

1. Click **Project Settings** (gear icon on left).
2. Scroll down to **Script Properties** → click **Add script property**.
   - **Property:** `INITIAL_PASSPHRASE`
   - **Value:** your strong passphrase (example: `BlueMango-Train-2026!`)
3. Click **Save script properties**.
4. Go back to **Editor** (`Code.gs`).
5. From the function dropdown, select **`setAppPassphrase`** and click **Run**.
6. Wait for the log message: *"Passphrase hash saved and INITIAL_PASSPHRASE deleted."*
   - Your plaintext passphrase is now **gone** and replaced by a salted iterated SHA-256 hash (`APP_PASSPHRASE_HASH`).

---

## Step 5: Run the Built-In Self-Tests (Optional Verification)

1. In `Code.gs`, select **`runSelfTests`** from the function dropdown.
2. Click **Run**.
3. Check the Execution log — it runs in memory (does **not** touch your real Sheet) and should print:
   `Self-Tests: 16/16 passed.`

---

## Step 6: Deploy the Web App

1. Click **Deploy** (top-right blue button) → **New deployment**.
2. Click the gear icon next to *Select type* → choose **Web app**.
3. Fill in these exact settings:
   - **Description:** `Personal Work Logger v1`
   - **Execute as:** **`Me`**
   - **Who has access:** **`Anyone`**
     *(Required so Telegram's servers can deliver webhook messages to `doPost`. See the security explanation below.)*
4. Click **Deploy**.
5. Copy the **Web app URL** (looks like `https://script.google.com/macros/s/AKfycb.../exec`).
6. Open that URL in your laptop or phone browser — you should see the **Sign In** screen!
7. Sign in with the passphrase you created in Step 4.

### Why "Who has access: Anyone" Is Safe Here (Simple Explanation)
- Telegram's servers do not have a Google login, so Telegram can only reach `doPost` if the Web App URL accepts incoming requests.
- **Anyone opening the URL does NOT get access to your data:**
  - The dashboard requires your strong passphrase, verified on Google's server (with 5-attempt lockout and expiring session tokens).
  - Your Google Sheet stays **100% private** inside your Google Drive.
  - The Telegram webhook rejects any request missing your high-entropy secret AND rejects any sender whose numeric Telegram ID is not in your allowlist.
- Still, treat your Web App URL like a private bookmark and never post it publicly.

---

## Step 7: Create & Connect Your Telegram Bot

### 7A. Create the bot with BotFather
1. Open Telegram and search for **`@BotFather`** (verified blue checkmark).
2. Send **`/newbot`**.
3. Give it a display name (e.g. `My Work Logger`).
4. Give it a unique username ending in `bot` (e.g. `ojasvi_worklog_bot`).
5. BotFather replies with a **Bot Token** like `1234567890:AAH...`. Copy it and keep it secret!

### 7B. Find your numeric Telegram User ID
1. In Telegram, search for **`@userinfobot`** (or `@RawDataBot`).
2. Send **`/start`**.
3. Note your **Id** number (digits only, e.g. `987654321`).

### 7C. Add Telegram settings to Script Properties
1. In Apps Script → **Project Settings** → **Script Properties**, add these 3 properties:
   - `TELEGRAM_BOT_TOKEN` → the token from BotFather
   - `TELEGRAM_ALLOWED_USER_IDS` → your numeric Telegram user ID (if you ever want more than one, separate with commas)
   - `WEB_APP_URL` → your deployed `/exec` URL from Step 6
2. Click **Save script properties**.

### 7D. Generate the webhook secret & register Telegram automatically
1. Go back to **Editor** (`Code.gs`).
2. Select **`generateWebhookSecret`** → click **Run**. *(Creates a 64-character random secret inside Script Properties without printing it in logs.)*
3. Select **`registerTelegramWebhook`** → click **Run**.
4. Check the Execution log: you should see `Telegram setWebhook HTTP 200 | ok=true`.
5. Optionally run **`checkTelegramWebhook`** to verify `Webhook registered: true` and `Last error message: None`.

> **Note about Apps Script updates:** Whenever you edit `Code.gs` or HTML later, click **Deploy → Manage deployments → Edit (pencil) → New version → Deploy** so the **same** `/exec` URL stays active!

---

## Step 8: Enable Automatic Overnight Review (Optional, Recommended)

1. In `Code.gs`, select **`installDailyReviewTrigger`** → click **Run**.
2. Once every day around 09:00 AM, Apps Script checks for any forgotten open session and marks it **`NEEDS_REVIEW`** (without ever silently closing it!).

---

## Step 9: Test Your Complete Workflow

1. Open your Telegram bot and send **`/start`** → it must show help and must **NOT** start a session.
2. Send **`/workstart Test Project`** → replies with session started time.
3. Send **`Drafted weekly plan`** → replies logged at current time.
4. Open the **Web Dashboard** on your laptop → click **Refresh** → confirm you see the active session, live timer, `Test Project`, and the Telegram activity!
5. Send **`/status`** on Telegram → confirms active session & elapsed time.
6. Click **End Session** on the web dashboard → confirms duration saved.
7. Go to **Reports** → click **Generate Report** → try **Copy Markdown for AI** and paste into ChatGPT/Claude/Gemini!

---

## Step 10: How to Back Up & Restore Your Data

### Backup (Recommended weekly or monthly)
1. Open the dashboard → **Settings & Backup**.
2. Click **Download Full Backup (JSON)** (saves all 4 tabs: `Events`, `Sessions`, `Projects`, `Settings` — never secrets).
3. You can also download individual **CSV** files for `Events`, `Sessions`, and `Projects`.
4. Alternatively, in Google Sheets click **File → Make a copy** to keep a snapshot in Google Drive.

### Restore
1. Open your Google Sheet (`Personal Work Logger DB`).
2. To restore from a **Sheet copy**: copy its Spreadsheet ID into Script Properties `SPREADSHEET_ID`.
3. To restore from **CSV exports**: create a new Google Sheet, run `setupDatabase()`, then open each tab (`Events`, `Sessions`, `Projects`) and use **File → Import → Upload** → *Replace current sheet* (keeping the header row on row 1).

---

## Step 11: Add to Your Phone Home Screen

- **Android (Chrome):** Open your Web App URL → tap **⋮** → **Add to Home screen** → **Add**.
- **iPhone (Safari):** Open your Web App URL → tap **Share** → **Add to Home Screen** → **Add**.
- *(For instant logging with zero login wait on mobile, use your Telegram bot!)*

---

## Updating Your Passphrase Later

1. Add `INITIAL_PASSPHRASE` again in Script Properties with your new passphrase (10+ characters).
2. Run **`setAppPassphrase`** in `Code.gs`.
3. Old passphrase and all active browser login sessions are immediately invalidated.
