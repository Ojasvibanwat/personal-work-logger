/**
 * Zero-dependency Node.js test runner for Personal Work Logger (Code.gs).
 * Runs automatically in GitHub Actions on every push/PR.
 * Usage: node tests/run_tests.node.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

function tzParts(dateObj, tz) {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  });
  const parts = {};
  fmt.formatToParts(dateObj).forEach((p) => { parts[p.type] = p.value; });
  return parts;
}

function parseInTz(str, tz) {
  const m = String(str).match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/);
  if (!m) return new Date(NaN);
  const targetUtc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  let guess = targetUtc;
  for (let i = 0; i < 4; i++) {
    const p = tzParts(new Date(guess), tz);
    const rendered = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
    const diff = targetUtc - rendered;
    if (diff === 0) break;
    guess += diff;
  }
  return new Date(guess);
}

let uuidSeq = 1;
const sentTelegram = [];

const sandbox = {
  console,
  Math,
  Date,
  JSON,
  Object,
  Array,
  String,
  Number,
  Boolean,
  RegExp,
  Error,
  parseInt,
  parseFloat,
  isNaN,
  encodeURIComponent,
  Utilities: {
    DigestAlgorithm: { SHA_256: 'SHA_256' },
    Charset: { UTF_8: 'UTF_8' },
    computeDigest: (_alg, text) => {
      const buf = crypto.createHash('sha256').update(String(text), 'utf8').digest();
      return Array.from(buf, (b) => (b > 127 ? b - 256 : b));
    },
    getUuid: () => '00000000-0000-4000-8000-' + String(uuidSeq++).padStart(12, '0'),
    formatDate: (dateObj, tz, pattern) => {
      const p = tzParts(dateObj, tz);
      return pattern
        .replace('yyyy', p.year)
        .replace('MM', p.month)
        .replace('dd', p.day)
        .replace('HH', p.hour)
        .replace('mm', p.minute)
        .replace('ss', p.second);
    },
    parseDate: (str, tz) => parseInTz(str, tz)
  },
  Logger: { log: () => {} },
  ContentService: {
    MimeType: { TEXT: 'text/plain' },
    createTextOutput: (txt) => ({ text: txt, setMimeType() { return this; } })
  },
  UrlFetchApp: {
    fetch: (url, opts) => {
      sentTelegram.push({ url, opts });
      return { getResponseCode: () => 200, getContentText: () => '{"ok":true}' };
    }
  },
  LockService: {
    getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} })
  }
};

vm.createContext(sandbox);
const codePath = path.join(__dirname, '..', 'Code.gs');
vm.runInContext(fs.readFileSync(codePath, 'utf8'), sandbox, { filename: 'Code.gs' });

const results = [];
function test(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
  } catch (err) {
    results.push({ name, ok: false, detail: err && err.message ? err.message : String(err) });
  }
}
function eq(a, b, msg) {
  if (a !== b) throw new Error(`${msg || 'Mismatch'}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
}
function ok(cond, msg) {
  if (!cond) throw new Error(msg || 'Assertion failed');
}

function resetEnv(startIso = '2026-12-30T03:30:00.000Z') {
  let nowMs = new Date(startIso).getTime();
  const cacheMem = {};
  sentTelegram.length = 0;
  sandbox._TEST_ADAPTER_ = {
    skipLock: false,
    now: () => nowMs,
    setNow: (iso) => { nowMs = new Date(iso).getTime(); },
    props: {
      SPREADSHEET_ID: 'NODE_TEST_SHEET',
      TELEGRAM_BOT_TOKEN: '123456:FAKE_NODE_TEST_TOKEN',
      TELEGRAM_WEBHOOK_SECRET: 'node-test-high-entropy-secret-123456',
      TELEGRAM_ALLOWED_USER_IDS: '987654321',
      APP_PASSPHRASE_HASH: sandbox.hashPassphrase_('NodeTestPass#2026')
    },
    cache: {
      get: (k) => (Object.prototype.hasOwnProperty.call(cacheMem, k) ? cacheMem[k] : null),
      put: (k, v) => { cacheMem[k] = String(v); },
      remove: (k) => { delete cacheMem[k]; }
    },
    store: { Events: [], Sessions: [], Projects: [], Settings: [] }
  };
  sandbox.ensureSchema_();
  return sandbox._TEST_ADAPTER_;
}

test('Built-in Code.gs runSelfTests()', () => {
  const res = sandbox.runSelfTests();
  eq(res.failed, 0, 'Self-test failures');
});

test('Single-trip dashboard snapshot returned by mutating web APIs', () => {
  resetEnv();
  const tok = sandbox.login('NodeTestPass#2026').authToken;
  const p = sandbox.createProject(tok, { name: 'Alpha' });
  ok(p.ok && p.dashboard && p.dashboard.projects.length === 1, 'createProject must include dashboard');

  const st = sandbox.startSession(tok, '', 'Beta New');
  ok(st.ok && st.dashboard && st.dashboard.activeSession.projectName === 'Beta New', 'startSession with newProjectName must include dashboard');

  const act = sandbox.submitMessage(tok, 'Shipped fast single-trip update');
  ok(act.ok && act.event.ProjectId === st.session.ProjectId, 'Activity must inherit active session project');
  ok(act.dashboard && act.dashboard.timeline.length >= 2, 'submitMessage must include dashboard');

  const end = sandbox.endSession(tok, 'Wrapped up sprint');
  ok(end.ok && end.dashboard && !end.dashboard.activeSession, 'endSession must return closed dashboard snapshot');
});

test('Telegram /workstart without project prompts inline keyboard & handles tap', () => {
  const env = resetEnv();
  const tok = sandbox.login('NodeTestPass#2026').authToken;
  const p = sandbox.createProject(tok, { name: 'Client App' }).project;

  const out = sandbox.handleTelegramWebhook_({
    parameter: { secret: env.props.TELEGRAM_WEBHOOK_SECRET },
    postData: {
      contents: JSON.stringify({
        update_id: 201,
        message: { from: { id: 987654321 }, chat: { id: 987654321 }, text: '/workstart' }
      })
    }
  });
  eq(out.status, 'PROCESSED');
  const sendCall = sentTelegram.find((c) => c.url.includes('/sendMessage'));
  ok(sendCall, 'Expected sendMessage call');
  const payload = JSON.parse(sendCall.opts.payload);
  ok(payload.reply_markup && payload.reply_markup.inline_keyboard, 'Expected inline project keyboard');

  const cbOut = sandbox.handleTelegramWebhook_({
    parameter: { secret: env.props.TELEGRAM_WEBHOOK_SECRET },
    postData: {
      contents: JSON.stringify({
        update_id: 202,
        callback_query: {
          id: 'cbq-1',
          from: { id: 987654321 },
          message: { chat: { id: 987654321 } },
          data: 'setproj:' + p.ProjectId
        }
      })
    }
  });
  eq(cbOut.status, 'PROCESSED_CALLBACK');
  eq(sandbox.readTable_('Sessions')[0].ProjectId, p.ProjectId, 'Callback tap must assign project');

  // Unauthorized callback user rejected
  const badCb = sandbox.handleTelegramWebhook_({
    parameter: { secret: env.props.TELEGRAM_WEBHOOK_SECRET },
    postData: {
      contents: JSON.stringify({
        update_id: 203,
        callback_query: {
          id: 'cbq-2',
          from: { id: 111111 },
          message: { chat: { id: 111111 } },
          data: 'setproj:' + p.ProjectId
        }
      })
    }
  });
  eq(badCb.status, 'UNAUTHORIZED_USER');
});

test('doGet() only uses GAS-allowed viewport meta tag', () => {
  const allowed = new Set(['viewport', 'google-site-verification']);
  const metas = [];
  sandbox.HtmlService = {
    XFrameOptionsMode: { DEFAULT: 'DEFAULT' },
    createTemplateFromFile: () => ({
      evaluate: () => {
        const api = {
          setTitle: () => api,
          addMetaTag: (n, c) => {
            if (!allowed.has(n)) throw new Error('Disallowed meta tag: ' + n);
            metas.push({ n, c });
            return api;
          },
          setXFrameOptionsMode: () => api
        };
        return api;
      }
    })
  };
  sandbox.doGet();
  eq(metas.length, 1);
  eq(metas[0].n, 'viewport');
});

test('doPost(e) returns undefined (no 302 redirect on Telegram)', () => {
  const env = resetEnv();
  const out = sandbox.doPost({
    parameter: { secret: env.props.TELEGRAM_WEBHOOK_SECRET },
    postData: {
      contents: JSON.stringify({
        update_id: 301,
        message: { from: { id: 987654321 }, chat: { id: 987654321 }, text: '/help' }
      })
    }
  });
  eq(out, undefined);
});

test('Auth enforcement & zero secret leakage in diagnostics', () => {
  const env = resetEnv();
  eq(sandbox.getDashboardState('bad-tok').code, 'UNAUTHORIZED');
  const tok = sandbox.login('NodeTestPass#2026').authToken;
  const s = JSON.stringify(sandbox.getSettings(tok));
  ok(!s.includes(env.props.TELEGRAM_BOT_TOKEN));
  ok(!s.includes(env.props.TELEGRAM_WEBHOOK_SECRET));
  ok(!s.includes(env.props.APP_PASSPHRASE_HASH));
});

let failed = 0;
for (const r of results) {
  if (r.ok) {
    console.log(`[PASS] ${r.name}`);
  } else {
    failed++;
    console.error(`[FAIL] ${r.name} — ${r.detail}`);
  }
}
console.log(`\nNode Tests: ${results.length - failed}/${results.length} passed, ${failed} failed.`);
process.exit(failed === 0 ? 0 : 1);
