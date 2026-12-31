# Auto-Deploy from GitHub to Google Apps Script (Free)

Every push to `main` automatically runs **automated tests** (`.github/workflows/ci-deploy.yml`).
If you also add 3 optional GitHub Secrets once, GitHub Actions will **automatically ship your code straight to your live Google Apps Script Web App** after tests pass — keeping the **exact same `/exec` URL** so your Telegram webhook never breaks.

*(Until those secrets are added, tests still run cleanly and the deploy step safely skips itself.)*

---

## One-Time Setup (About 5 Minutes)

### 1. Enable the Apps Script API
1. Open [script.google.com/home/usersettings](https://script.google.com/home/usersettings).
2. Turn **Google Apps Script API** **ON**.

### 2. Get your `APPS_SCRIPT_ID` and `APPS_SCRIPT_DEPLOYMENT_ID`
- **Script ID:** Open your project on `script.google.com` → **Project Settings** (gear icon) → copy **Script ID**.
- **Deployment ID:** Click **Deploy → Manage deployments** → copy **Deployment ID** (the `AKfycb...` ID of your live Web App deployment).

### 3. Generate `CLASPRC_JSON` once on your computer
1. Install Node.js LTS (if not installed):
   ```powershell
   winget install OpenJS.NodeJS.LTS
   ```
2. Log in with Google's official `clasp` CLI:
   ```powershell
   npm install -g @google/clasp
   clasp login
   ```
3. Open `C:\Users\<YOUR_NAME>\.clasprc.json` and copy its entire JSON contents.

> **Security:** Treat `.clasprc.json` like a password. Never commit it to GitHub (already blocked by `.gitignore`).

### 4. Add the 3 GitHub Secrets
On GitHub → your repo → **Settings → Secrets and variables → Actions → New repository secret**:

| Secret Name | Value |
| --- | --- |
| `APPS_SCRIPT_ID` | Your Script ID from step 2 |
| `APPS_SCRIPT_DEPLOYMENT_ID` | Your active Web App Deployment ID (`AKfycb...`) |
| `CLASPRC_JSON` | Full JSON contents of `.clasprc.json` from step 3 |

---

## How It Works After Setup

1. You (or your AI assistant) push changes to `main`.
2. GitHub Actions runs `node tests/run_tests.node.js` against `Code.gs`.
3. **Only if all tests pass**, it runs:
   - `clasp push --force` (uploads only the 5 files allowed by `.claspignore`)
   - `clasp deploy -i <DEPLOYMENT_ID>` (updates your live `/exec` URL in place)
4. Your phone dashboard, laptop dashboard, and Telegram bot are all instantly updated!
