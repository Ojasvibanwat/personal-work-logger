/**
 * ============================================================================
 * Personal Work Logger — Google Apps Script Backend (V8 Runtime)
 * ============================================================================
 * Zero-cost, self-hosted personal work logging backend backed by Google Sheets
 * and connected to both a responsive HTML Service dashboard and Telegram Bot.
 *
 * SECURITY NOTES:
 * - All secrets live exclusively in Script Properties (NEVER in code or Sheets).
 * - Google Sheet must remain PRIVATE (never shared publicly).
 * - Dashboard endpoints verify a server-side expiring auth token on every call.
 * - Telegram webhooks validate a query-string secret (?secret=...) because
 *   Apps Script doPost(e) does not expose HTTP request headers.
 * ============================================================================
 */

// ----------------------------------------------------------------------------
// 1. CONFIGURATION & CONSTANTS
// ----------------------------------------------------------------------------

var APP_CONFIG = {
  APP_NAME: 'Personal Work Logger',
  DEFAULT_TIMEZONE: 'Asia/Kolkata',
  DEFAULT_LONG_SESSION_HOURS: 12,
  DEFAULT_OVERNIGHT_REVIEW: true,
  SCHEMA_VERSION: '1.0.0',
  HASH_ITERATIONS: 1000,
  SESSION_TTL_MINUTES_DEFAULT: 720, // 12 hours
  MAX_ACTIVE_AUTH_SESSIONS: 10,
  MAX_LOGIN_ATTEMPTS: 5,
  LOGIN_LOCKOUT_MINUTES: 15,
  MIN_PASSPHRASE_LENGTH: 10,
  MAX_MESSAGE_LENGTH: 4000,
  MAX_PROJECT_NAME_LENGTH: 80,
  MAX_NOTE_LENGTH: 1000,
  MAX_REASON_LENGTH: 500,
  LOCK_WAIT_MS: 20000
};

var PROP_KEYS = {
  SPREADSHEET_ID: 'SPREADSHEET_ID',
  APP_PASSPHRASE_HASH: 'APP_PASSPHRASE_HASH',
  INITIAL_PASSPHRASE: 'INITIAL_PASSPHRASE',
  TELEGRAM_BOT_TOKEN: 'TELEGRAM_BOT_TOKEN',
  TELEGRAM_WEBHOOK_SECRET: 'TELEGRAM_WEBHOOK_SECRET',
  TELEGRAM_ALLOWED_USER_IDS: 'TELEGRAM_ALLOWED_USER_IDS',
  WEB_APP_URL: 'WEB_APP_URL',
  SESSION_TTL_MINUTES: 'SESSION_TTL_MINUTES',
  AUTH_STATE_JSON: 'AUTH_STATE_JSON'
};

var SHEET_NAMES = {
  EVENTS: 'Events',
  SESSIONS: 'Sessions',
  PROJECTS: 'Projects',
  SETTINGS: 'Settings'
};

var SHEET_HEADERS = {
  Events: [
    'EventId',
    'Timestamp',
    'LocalDate',
    'LocalTime',
    'Channel',
    'OriginalMessage',
    'ParsedEventType',
    'SessionId',
    'ProjectId',
    'ProcessingStatus',
    'ExternalId',
    'Metadata'
  ],
  Sessions: [
    'SessionId',
    'StartTimestamp',
    'EndTimestamp',
    'DurationSeconds',
    'DisplayDuration',
    'Status',
    'ProjectId',
    'Notes',
    'CreatedAt',
    'UpdatedAt',
    'CorrectionHistory'
  ],
  Projects: [
    'ProjectId',
    'Name',
    'NormalizedName',
    'Description',
    'Status',
    'CreatedAt',
    'UpdatedAt'
  ],
  Settings: [
    'Key',
    'Value',
    'Description',
    'UpdatedAt'
  ]
};

var EVENT_TYPES = {
  START_SESSION: 'START_SESSION',
  END_SESSION: 'END_SESSION',
  ACTIVITY: 'ACTIVITY',
  SET_PROJECT: 'SET_PROJECT',
  COMMAND_SUMMARY: 'COMMAND_SUMMARY',
  COMMAND_STATUS: 'COMMAND_STATUS',
  COMMAND_HELP: 'COMMAND_HELP',
  TELEGRAM_START_HELP: 'TELEGRAM_START_HELP',
  DUPLICATE_START_IGNORED: 'DUPLICATE_START_IGNORED',
  END_WITHOUT_OPEN_SESSION: 'END_WITHOUT_OPEN_SESSION',
  CORRECTION: 'CORRECTION',
  SYSTEM_REVIEW_FLAG: 'SYSTEM_REVIEW_FLAG',
  UNAUTHORIZED_TELEGRAM: 'UNAUTHORIZED_TELEGRAM'
};

var PROCESSING_STATUS = {
  PROCESSED: 'PROCESSED',
  IGNORED: 'IGNORED',
  REJECTED: 'REJECTED',
  NEEDS_REVIEW: 'NEEDS_REVIEW',
  CORRECTED: 'CORRECTED',
  FAILED: 'FAILED'
};

var SESSION_STATUS = {
  OPEN: 'OPEN',
  CLOSED: 'CLOSED',
  NEEDS_REVIEW: 'NEEDS_REVIEW'
};

var PROJECT_STATUS = {
  ACTIVE: 'ACTIVE',
  ARCHIVED: 'ARCHIVED'
};

var DEFAULT_SETTINGS_DEFS = [
  { key: 'APP_NAME', value: 'Personal Work Logger', desc: 'Display title shown in the dashboard and reports' },
  { key: 'TIMEZONE', value: 'Asia/Kolkata', desc: 'IANA timezone used for dates, reports, and overnight detection' },
  { key: 'LONG_SESSION_THRESHOLD_HOURS', value: '12', desc: 'Open sessions lasting at least this many hours are flagged NEEDS_REVIEW' },
  { key: 'OVERNIGHT_REVIEW_ENABLED', value: 'true', desc: 'Flag open sessions that started on a previous calendar date' },
  { key: 'DEFAULT_PROJECT_ID', value: '', desc: 'Optional ProjectId applied when starting a session without picking a project' },
  { key: 'WEEK_START', value: 'MONDAY', desc: 'Reporting week boundary (Monday to Sunday)' },
  { key: 'SCHEMA_VERSION', value: '1.0.0', desc: 'Internal data schema version' }
];

// Optional test adapter hook so unit tests can run safely in memory without
// modifying any real Google Sheet or Script Properties.
var _TEST_ADAPTER_ = null;
// Request-scoped Spreadsheet handle cache (avoids repeated openById RPCs per click)
var _REQ_SS_ = null;
var _REQ_SS_ID_ = null;
var SCHEMA_CACHE_KEY = 'pwl_schema_verified_v1';

// ----------------------------------------------------------------------------
// 2. UTILITY, TIMEZONE & SECURITY HELPERS
// ----------------------------------------------------------------------------

function nowDate_() {
  if (_TEST_ADAPTER_ && typeof _TEST_ADAPTER_.now === 'function') {
    return new Date(_TEST_ADAPTER_.now());
  }
  return new Date();
}

function nowIso_(optDate) {
  return (optDate || nowDate_()).toISOString();
}

function getProp_(key) {
  if (_TEST_ADAPTER_ && _TEST_ADAPTER_.props) {
    return Object.prototype.hasOwnProperty.call(_TEST_ADAPTER_.props, key)
      ? _TEST_ADAPTER_.props[key]
      : null;
  }
  return PropertiesService.getScriptProperties().getProperty(key);
}

function setProp_(key, value) {
  if (_TEST_ADAPTER_ && _TEST_ADAPTER_.props) {
    _TEST_ADAPTER_.props[key] = String(value);
    return;
  }
  PropertiesService.getScriptProperties().setProperty(key, String(value));
}

function deleteProp_(key) {
  if (_TEST_ADAPTER_ && _TEST_ADAPTER_.props) {
    delete _TEST_ADAPTER_.props[key];
    return;
  }
  PropertiesService.getScriptProperties().deleteProperty(key);
}

function getCache_() {
  if (_TEST_ADAPTER_ && _TEST_ADAPTER_.cache) {
    return _TEST_ADAPTER_.cache;
  }
  return CacheService.getScriptCache();
}

function withScriptLock_(fn) {
  if (_TEST_ADAPTER_ && _TEST_ADAPTER_.skipLock) {
    return fn();
  }
  var lock = LockService.getScriptLock();
  var acquired = lock.tryLock(APP_CONFIG.LOCK_WAIT_MS);
  if (!acquired) {
    throw new Error('The logger is busy processing another update. Please try again in a few seconds.');
  }
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function generateId_(prefix, optDate) {
  var d = optDate || nowDate_();
  var stamp = formatDateInTz_(d, 'UTC', 'yyyyMMddHHmmss');
  var rand = computeSha256Hex_(Utilities.getUuid() + '|' + d.getTime() + '|' + Math.random()).slice(0, 6).toUpperCase();
  return prefix + '-' + stamp + '-' + rand;
}

function bytesToHex_(bytes) {
  var out = '';
  for (var i = 0; i < bytes.length; i++) {
    var v = bytes[i];
    if (v < 0) v += 256;
    out += (v < 16 ? '0' : '') + v.toString(16);
  }
  return out;
}

function computeSha256Hex_(text) {
  var digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    String(text),
    Utilities.Charset.UTF_8
  );
  return bytesToHex_(digest);
}

function generateSaltHex_() {
  return computeSha256Hex_(Utilities.getUuid() + '|' + Utilities.getUuid() + '|' + Date.now()).slice(0, 32);
}

function generateHighEntropyToken_() {
  var p1 = computeSha256Hex_(Utilities.getUuid() + '|' + Math.random() + '|' + Date.now());
  var p2 = computeSha256Hex_(Utilities.getUuid() + '|' + p1 + '|' + Math.random());
  return (p1 + p2).slice(0, 64);
}

/**
 * Constant-time string comparison to reduce timing side-channel leakage.
 */
function constantTimeEquals_(a, b) {
  var sa = String(a === null || a === undefined ? '' : a);
  var sb = String(b === null || b === undefined ? '' : b);
  var len = Math.max(sa.length, sb.length);
  var diff = sa.length ^ sb.length;
  for (var i = 0; i < len; i++) {
    var ca = i < sa.length ? sa.charCodeAt(i) : 0;
    var cb = i < sb.length ? sb.charCodeAt(i) : 0;
    diff |= (ca ^ cb);
  }
  return diff === 0;
}

function hashPassphrase_(passphrase, optSaltHex, optIterations) {
  var salt = optSaltHex || generateSaltHex_();
  var iterations = optIterations || APP_CONFIG.HASH_ITERATIONS;
  var acc = salt + ':' + String(passphrase);
  for (var i = 0; i < iterations; i++) {
    acc = computeSha256Hex_(salt + ':' + acc + ':' + i);
  }
  return 'v1$' + iterations + '$' + salt + '$' + acc;
}

function verifyPassphrase_(passphrase, storedHash) {
  if (!passphrase || !storedHash) return false;
  var parts = String(storedHash).split('$');
  if (parts.length !== 4 || parts[0] !== 'v1') return false;
  var iterations = parseInt(parts[1], 10);
  var salt = parts[2];
  var expected = parts[3];
  if (!iterations || iterations < 1 || !salt || !expected) return false;
  var candidate = hashPassphrase_(passphrase, salt, iterations);
  return constantTimeEquals_(candidate, storedHash);
}

function redactSecrets_(msg) {
  var s = String(msg === null || msg === undefined ? '' : msg);
  s = s.replace(/bot[0-9]+:[A-Za-z0-9_-]+/g, 'bot[REDACTED]');
  s = s.replace(/([?&]secret=)[^&\s]+/gi, '$1[REDACTED]');
  return s;
}

function formatDateInTz_(dateObj, timeZone, pattern) {
  var tz = isValidTimeZone_(timeZone) ? timeZone : APP_CONFIG.DEFAULT_TIMEZONE;
  return Utilities.formatDate(dateObj, tz, pattern);
}

function isValidTimeZone_(tz) {
  if (!tz || typeof tz !== 'string') return false;
  var trimmed = tz.trim();
  if (!trimmed || trimmed.length > 64) return false;
  if (!/^[A-Za-z0-9_+\-/]+$/.test(trimmed)) return false;
  try {
    Utilities.formatDate(new Date(0), trimmed, 'yyyy-MM-dd');
    return true;
  } catch (e) {
    return false;
  }
}

function getLocalParts_(isoOrDate, timeZone) {
  var d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  var tz = isValidTimeZone_(timeZone) ? timeZone : APP_CONFIG.DEFAULT_TIMEZONE;
  return {
    date: formatDateInTz_(d, tz, 'yyyy-MM-dd'),
    time: formatDateInTz_(d, tz, 'HH:mm:ss'),
    shortTime: formatDateInTz_(d, tz, 'HH:mm'),
    display: formatDateInTz_(d, tz, 'yyyy-MM-dd HH:mm:ss')
  };
}

function isValidDateStr_(dateStr) {
  if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  var parts = dateStr.split('-');
  var y = parseInt(parts[0], 10);
  var m = parseInt(parts[1], 10);
  var d = parseInt(parts[2], 10);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  var dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function isValidTimeStr_(timeStr) {
  if (typeof timeStr !== 'string') return false;
  if (!/^\d{2}:\d{2}(:\d{2})?$/.test(timeStr)) return false;
  var p = timeStr.split(':');
  var h = parseInt(p[0], 10);
  var mi = parseInt(p[1], 10);
  var s = p.length === 3 ? parseInt(p[2], 10) : 0;
  return h >= 0 && h <= 23 && mi >= 0 && mi <= 59 && s >= 0 && s <= 59;
}

/**
 * Parses a local date ('yyyy-MM-dd') and time ('HH:mm' or 'HH:mm:ss') in the
 * specified IANA timezone into a UTC ISO-8601 timestamp string.
 * Handles DST transitions correctly via Utilities.parseDate.
 */
function parseLocalDateTimeToIso_(dateStr, timeStr, timeZone) {
  if (!isValidDateStr_(dateStr)) {
    throw new Error('Invalid date format. Please use YYYY-MM-DD.');
  }
  if (!isValidTimeStr_(timeStr)) {
    throw new Error('Invalid time format. Please use HH:MM or HH:MM:SS.');
  }
  var normalizedTime = timeStr.length === 5 ? timeStr + ':00' : timeStr;
  var tz = isValidTimeZone_(timeZone) ? timeZone : APP_CONFIG.DEFAULT_TIMEZONE;
  var parsed = Utilities.parseDate(dateStr + ' ' + normalizedTime, tz, 'yyyy-MM-dd HH:mm:ss');
  if (!parsed || isNaN(parsed.getTime())) {
    throw new Error('Could not parse date/time in timezone ' + tz + '.');
  }
  return parsed.toISOString();
}

function addDaysToDateStr_(dateStr, deltaDays) {
  var parts = dateStr.split('-');
  var dt = new Date(Date.UTC(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10)));
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  var y = dt.getUTCFullYear();
  var m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  var d = String(dt.getUTCDate()).padStart(2, '0');
  return y + '-' + m + '-' + d;
}

/**
 * Computes Monday..Sunday bounds for the week containing dateStr.
 */
function getWeekBoundsMondaySunday_(dateStr) {
  var parts = dateStr.split('-');
  var dt = new Date(Date.UTC(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10)));
  var dow = dt.getUTCDay(); // 0=Sun, 1=Mon, ... 6=Sat
  var diffToMonday = dow === 0 ? -6 : 1 - dow;
  var startDate = addDaysToDateStr_(dateStr, diffToMonday);
  var endDate = addDaysToDateStr_(startDate, 6);
  return { startDate: startDate, endDate: endDate };
}

function getMonthBounds_(yearMonthOrDateStr) {
  var ym = String(yearMonthOrDateStr || '').slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(ym)) {
    throw new Error('Invalid month format. Please use YYYY-MM.');
  }
  var parts = ym.split('-');
  var y = parseInt(parts[0], 10);
  var m = parseInt(parts[1], 10);
  if (m < 1 || m > 12) throw new Error('Invalid month value.');
  var lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    startDate: ym + '-01',
    endDate: ym + '-' + String(lastDay).padStart(2, '0'),
    month: ym
  };
}

function formatDuration_(totalSeconds) {
  var sec = Math.max(0, Math.round(Number(totalSeconds) || 0));
  var h = Math.floor(sec / 3600);
  var m = Math.floor((sec % 3600) / 60);
  var s = sec % 60;
  if (h > 0) {
    return h + 'h ' + String(m).padStart(2, '0') + 'm' + (s > 0 ? ' ' + String(s).padStart(2, '0') + 's' : '');
  }
  if (m > 0) {
    return m + 'm' + (s > 0 ? ' ' + String(s).padStart(2, '0') + 's' : '');
  }
  return s + 's';
}

function computeDurationSeconds_(startIso, endIso) {
  if (!startIso || !endIso) return 0;
  var startMs = new Date(startIso).getTime();
  var endMs = new Date(endIso).getTime();
  if (isNaN(startMs) || isNaN(endMs) || endMs < startMs) return 0;
  return Math.round((endMs - startMs) / 1000);
}

function normalizeProjectDisplayName_(name) {
  return String(name || '').trim().replace(/\s+/g, ' ');
}

function normalizeProjectKey_(name) {
  return normalizeProjectDisplayName_(name).toLowerCase();
}

function sanitizeText_(val, maxLen) {
  var s = String(val === null || val === undefined ? '' : val);
  // Remove null bytes and non-printable control chars except newline/tab
  s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  if (maxLen && s.length > maxLen) {
    s = s.slice(0, maxLen);
  }
  return s;
}

function escapeHtml_(str) {
  return String(str === null || str === undefined ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Neutralizes spreadsheet formula injection (CSV/Excel/Sheets safety)
 * and applies RFC-4180 CSV quoting.
 */
function escapeCsvCell_(val) {
  var s = String(val === null || val === undefined ? '' : val);
  if (/^[=+\-@\t\r]/.test(s)) {
    s = "'" + s;
  }
  if (/[",\r\n]/.test(s)) {
    s = '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

function escapeMarkdownText_(val) {
  var s = String(val === null || val === undefined ? '' : val);
  return s.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
}

function safeJsonParse_(str, fallback) {
  if (!str) return fallback;
  try {
    return JSON.parse(String(str));
  } catch (e) {
    return fallback;
  }
}

function formatIsoSafe_(val) {
  if (val === null || val === undefined || val === '') return '';
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

// ----------------------------------------------------------------------------
// 3. STORAGE & SCHEMA LAYER (GOOGLE SHEETS)
// ----------------------------------------------------------------------------

function getSpreadsheet_() {
  if (_TEST_ADAPTER_ && _TEST_ADAPTER_.store) {
    return null;
  }
  var id = getProp_(PROP_KEYS.SPREADSHEET_ID);
  if (!id) {
    throw new Error('SPREADSHEET_ID is not configured in Script Properties. Please run setupDatabase() first.');
  }
  if (_REQ_SS_ && _REQ_SS_ID_ === id) {
    return _REQ_SS_;
  }
  _REQ_SS_ = SpreadsheetApp.openById(id);
  _REQ_SS_ID_ = id;
  return _REQ_SS_;
}

function invalidateSchemaCache_() {
  _REQ_SS_ = null;
  _REQ_SS_ID_ = null;
  var cache = getCache_();
  if (cache) {
    try { cache.remove(SCHEMA_CACHE_KEY); } catch (e) {}
  }
}

function ensureSheetWithHeaders_(ss, name, headers) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  var lastRow = sheet.getLastRow();
  if (lastRow === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
  } else {
    var existing = sheet.getRange(1, 1, 1, Math.max(headers.length, sheet.getLastColumn())).getValues()[0];
    var missing = false;
    for (var i = 0; i < headers.length; i++) {
      if (String(existing[i] || '').trim() !== headers[i]) {
        missing = true;
        break;
      }
    }
    if (missing) {
      // Only fill missing trailing headers so existing columns are preserved safely
      for (var j = 0; j < headers.length; j++) {
        if (!String(existing[j] || '').trim()) {
          sheet.getRange(1, j + 1).setValue(headers[j]).setFontWeight('bold');
        }
      }
    }
  }
  return sheet;
}

function ensureSchema_() {
  if (_TEST_ADAPTER_ && _TEST_ADAPTER_.store) {
    Object.keys(SHEET_HEADERS).forEach(function (name) {
      if (!_TEST_ADAPTER_.store[name]) {
        _TEST_ADAPTER_.store[name] = [];
      }
    });
    if (_TEST_ADAPTER_.store.Settings.length === 0) {
      var ts = nowIso_();
      DEFAULT_SETTINGS_DEFS.forEach(function (def) {
        _TEST_ADAPTER_.store.Settings.push({
          Key: def.key,
          Value: def.value,
          Description: def.desc,
          UpdatedAt: ts
        });
      });
    }
    return;
  }

  // Fast path: skip repeated header & Settings RPCs when verified within the last hour
  var cache = getCache_();
  if (cache && !(_TEST_ADAPTER_ && _TEST_ADAPTER_.disableSchemaCache)) {
    try {
      if (cache.get(SCHEMA_CACHE_KEY) === '1') {
        return;
      }
    } catch (e) {}
  }

  var ss = getSpreadsheet_();
  ensureSheetWithHeaders_(ss, SHEET_NAMES.EVENTS, SHEET_HEADERS.Events);
  ensureSheetWithHeaders_(ss, SHEET_NAMES.SESSIONS, SHEET_HEADERS.Sessions);
  ensureSheetWithHeaders_(ss, SHEET_NAMES.PROJECTS, SHEET_HEADERS.Projects);
  var settingsSheet = ensureSheetWithHeaders_(ss, SHEET_NAMES.SETTINGS, SHEET_HEADERS.Settings);

  // Seed default non-secret settings if missing
  var existingSettings = readTable_(SHEET_NAMES.SETTINGS);
  var existingKeys = {};
  existingSettings.forEach(function (row) {
    existingKeys[String(row.Key || '')] = true;
  });
  var tsNow = nowIso_();
  DEFAULT_SETTINGS_DEFS.forEach(function (def) {
    if (!existingKeys[def.key]) {
      appendRowSafe_(SHEET_NAMES.SETTINGS, {
        Key: def.key,
        Value: def.value,
        Description: def.desc,
        UpdatedAt: tsNow
      }, settingsSheet);
    }
  });
  if (cache) {
    try { cache.put(SCHEMA_CACHE_KEY, '1', 3600); } catch (e) {}
  }
}

function readTable_(tableName) {
  var headers = SHEET_HEADERS[tableName];
  if (!headers) throw new Error('Unknown table: ' + tableName);

  if (_TEST_ADAPTER_ && _TEST_ADAPTER_.store) {
    var arr = _TEST_ADAPTER_.store[tableName] || [];
    return arr.map(function (obj, idx) {
      var copy = { _rowIndex: idx + 2 };
      headers.forEach(function (h) {
        copy[h] = obj[h] !== undefined && obj[h] !== null ? obj[h] : '';
      });
      return copy;
    });
  }

  var ss = getSpreadsheet_();
  var sheet = ensureSheetWithHeaders_(ss, tableName, headers);
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  var values = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  var rows = [];
  for (var r = 0; r < values.length; r++) {
    var row = values[r];
    // Skip completely empty rows
    var hasData = false;
    for (var c = 0; c < headers.length; c++) {
      if (row[c] !== '' && row[c] !== null && row[c] !== undefined) {
        hasData = true;
        break;
      }
    }
    if (!hasData) continue;
    var obj = { _rowIndex: r + 2 };
    for (var k = 0; k < headers.length; k++) {
      var h = headers[k];
      var cellVal = row[k];
      if (cellVal instanceof Date) {
        obj[h] = cellVal.toISOString();
      } else {
        obj[h] = cellVal === null || cellVal === undefined ? '' : cellVal;
      }
    }
    // Coerce numeric fields cleanly
    if (tableName === SHEET_NAMES.SESSIONS) {
      obj.DurationSeconds = Number(obj.DurationSeconds) || 0;
    }
    rows.push(obj);
  }
  return rows;
}

/**
 * Formats a value for safe plain-text storage inside Google Sheets
 * so user text starting with =, +, -, @ is never evaluated as a formula.
 */
function sheetSafeValue_(val, colName) {
  if (val === null || val === undefined) return '';
  if (colName === 'DurationSeconds') return Number(val) || 0;
  var s = String(val);
  // Keep raw text in Sheets while setting cell number format to '@'
  return s;
}

function appendRowSafe_(tableName, obj, optSheet) {
  var headers = SHEET_HEADERS[tableName];
  if (!headers) throw new Error('Unknown table: ' + tableName);

  if (_TEST_ADAPTER_ && _TEST_ADAPTER_.store) {
    if (!_TEST_ADAPTER_.store[tableName]) _TEST_ADAPTER_.store[tableName] = [];
    var record = {};
    headers.forEach(function (h) {
      record[h] = obj[h] !== undefined && obj[h] !== null ? obj[h] : '';
    });
    _TEST_ADAPTER_.store[tableName].push(record);
    return _TEST_ADAPTER_.store[tableName].length + 1;
  }

  var sheet = optSheet || ensureSheetWithHeaders_(getSpreadsheet_(), tableName, headers);
  var nextRow = sheet.getLastRow() + 1;
  var values = headers.map(function (h) { return sheetSafeValue_(obj[h], h); });
  var range = sheet.getRange(nextRow, 1, 1, headers.length);
  // Set plain text format on every non-numeric column BEFORE setValues to prevent
  // Sheets from auto-converting dates or evaluating formulas like =SUM(...)
  var formats = headers.map(function (h) {
    return h === 'DurationSeconds' ? '0' : '@';
  });
  range.setNumberFormats([formats]);
  range.setValues([values]);
  return nextRow;
}

function updateRowById_(tableName, idColumn, idValue, updatedObj) {
  if (tableName === SHEET_NAMES.EVENTS) {
    throw new Error('Events table is append-only and cannot be modified in place.');
  }
  var headers = SHEET_HEADERS[tableName];

  if (_TEST_ADAPTER_ && _TEST_ADAPTER_.store) {
    var arr = _TEST_ADAPTER_.store[tableName] || [];
    for (var i = 0; i < arr.length; i++) {
      if (String(arr[i][idColumn]) === String(idValue)) {
        headers.forEach(function (h) {
          if (Object.prototype.hasOwnProperty.call(updatedObj, h)) {
            arr[i][h] = updatedObj[h] !== undefined && updatedObj[h] !== null ? updatedObj[h] : '';
          }
        });
        return true;
      }
    }
    return false;
  }

  var sheet = ensureSheetWithHeaders_(getSpreadsheet_(), tableName, headers);
  var rows = readTable_(tableName);
  for (var r = 0; r < rows.length; r++) {
    if (String(rows[r][idColumn]) === String(idValue)) {
      var targetRow = rows[r]._rowIndex;
      var values = headers.map(function (h) {
        var val = Object.prototype.hasOwnProperty.call(updatedObj, h) ? updatedObj[h] : rows[r][h];
        return sheetSafeValue_(val, h);
      });
      var range = sheet.getRange(targetRow, 1, 1, headers.length);
      var formats = headers.map(function (h) {
        return h === 'DurationSeconds' ? '0' : '@';
      });
      range.setNumberFormats([formats]);
      range.setValues([values]);
      return true;
    }
  }
  return false;
}

function getSettingsMap_() {
  var rows = readTable_(SHEET_NAMES.SETTINGS);
  var map = {
    APP_NAME: APP_CONFIG.APP_NAME,
    TIMEZONE: APP_CONFIG.DEFAULT_TIMEZONE,
    LONG_SESSION_THRESHOLD_HOURS: APP_CONFIG.DEFAULT_LONG_SESSION_HOURS,
    OVERNIGHT_REVIEW_ENABLED: APP_CONFIG.DEFAULT_OVERNIGHT_REVIEW,
    DEFAULT_PROJECT_ID: '',
    WEEK_START: 'MONDAY',
    SCHEMA_VERSION: APP_CONFIG.SCHEMA_VERSION
  };
  rows.forEach(function (r) {
    var k = String(r.Key || '').trim();
    var v = String(r.Value === undefined || r.Value === null ? '' : r.Value).trim();
    if (!k) return;
    if (k === 'LONG_SESSION_THRESHOLD_HOURS') {
      var num = parseFloat(v);
      map[k] = (!isNaN(num) && num > 0 && num <= 168) ? num : APP_CONFIG.DEFAULT_LONG_SESSION_HOURS;
    } else if (k === 'OVERNIGHT_REVIEW_ENABLED') {
      map[k] = v.toLowerCase() !== 'false' && v !== '0';
    } else if (k === 'TIMEZONE') {
      map[k] = isValidTimeZone_(v) ? v : APP_CONFIG.DEFAULT_TIMEZONE;
    } else {
      map[k] = v;
    }
  });
  return map;
}

function upsertSetting_(key, value, description) {
  var rows = readTable_(SHEET_NAMES.SETTINGS);
  var ts = nowIso_();
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].Key) === String(key)) {
      return updateRowById_(SHEET_NAMES.SETTINGS, 'Key', key, {
        Value: String(value),
        Description: description || rows[i].Description || '',
        UpdatedAt: ts
      });
    }
  }
  appendRowSafe_(SHEET_NAMES.SETTINGS, {
    Key: String(key),
    Value: String(value),
    Description: description || '',
    UpdatedAt: ts
  });
  return true;
}

/**
 * Overlays append-only CORRECTION events targeting specific EventId project
 * attributions, keeping the original Events rows completely immutable.
 */
function buildEffectiveEventProjectMap_(events) {
  var map = {};
  events.forEach(function (ev) {
    if (ev.ParsedEventType !== EVENT_TYPES.CORRECTION) return;
    var meta = safeJsonParse_(ev.Metadata, null);
    if (meta && meta.correctionType === 'EVENT_PROJECT' && meta.targetEventId) {
      map[String(meta.targetEventId)] = {
        projectId: String(meta.newProjectId || ''),
        correctedAt: formatIsoSafe_(ev.Timestamp),
        reason: meta.reason || ''
      };
    }
  });
  return map;
}

// ----------------------------------------------------------------------------
// 4. SECURITY & AUTHENTICATION LAYER
// ----------------------------------------------------------------------------

function getSessionTtlMs_() {
  var raw = getProp_(PROP_KEYS.SESSION_TTL_MINUTES);
  var mins = parseInt(raw, 10);
  if (isNaN(mins) || mins < 15 || mins > 10080) {
    mins = APP_CONFIG.SESSION_TTL_MINUTES_DEFAULT;
  }
  return mins * 60 * 1000;
}

function getAuthState_() {
  var raw = getProp_(PROP_KEYS.AUTH_STATE_JSON);
  var parsed = safeJsonParse_(raw, null);
  if (!parsed || typeof parsed !== 'object') {
    return { sessions: [], failedAttempts: 0, firstFailureAt: 0, lockedUntil: 0 };
  }
  return {
    sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
    failedAttempts: Number(parsed.failedAttempts) || 0,
    firstFailureAt: Number(parsed.firstFailureAt) || 0,
    lockedUntil: Number(parsed.lockedUntil) || 0
  };
}

function saveAuthState_(state) {
  setProp_(PROP_KEYS.AUTH_STATE_JSON, JSON.stringify(state));
}

function pruneAuthSessions_(state, nowMs) {
  state.sessions = (state.sessions || []).filter(function (s) {
    return s && s.tokenHash && Number(s.expiresAt) > nowMs;
  });
  if (state.sessions.length > APP_CONFIG.MAX_ACTIVE_AUTH_SESSIONS) {
    state.sessions = state.sessions.slice(state.sessions.length - APP_CONFIG.MAX_ACTIVE_AUTH_SESSIONS);
  }
  return state;
}

function verifyAuthToken_(authToken) {
  if (!authToken || typeof authToken !== 'string' || authToken.length < 20) {
    return { valid: false, reason: 'Missing or invalid session token.' };
  }
  var tokenHash = computeSha256Hex_(authToken);
  var nowMs = nowDate_().getTime();

  // Fast cache check first
  var cache = getCache_();
  var cacheKey = 'auth_' + tokenHash.slice(0, 32);
  var cachedExp = cache ? cache.get(cacheKey) : null;
  if (cachedExp && Number(cachedExp) > nowMs) {
    return { valid: true, tokenHash: tokenHash };
  }

  // Authoritative Script Properties check
  var state = getAuthState_();
  var found = false;
  for (var i = 0; i < state.sessions.length; i++) {
    var s = state.sessions[i];
    if (constantTimeEquals_(s.tokenHash, tokenHash) && Number(s.expiresAt) > nowMs) {
      found = true;
      break;
    }
  }
  if (!found) {
    return { valid: false, reason: 'Your session has expired. Please sign in again.' };
  }
  if (cache) {
    try { cache.put(cacheKey, String(nowMs + 10 * 60 * 1000), 600); } catch (e) {}
  }
  return { valid: true, tokenHash: tokenHash };
}

function requireAuth_(authToken) {
  var check = verifyAuthToken_(authToken);
  if (!check.valid) {
    var err = new Error(check.reason || 'Unauthorized.');
    err.code = 'UNAUTHORIZED';
    throw err;
  }
  return check;
}

function handleApiError_(err) {
  var code = (err && err.code) ? String(err.code) : 'ERROR';
  var msg = redactSecrets_(err && err.message ? err.message : 'An unexpected error occurred.');
  return { ok: false, code: code, error: msg };
}

/**
 * Public: returns non-sensitive bootstrap metadata for the login screen.
 */
function getPublicAppInfo() {
  var hasPassphrase = Boolean(getProp_(PROP_KEYS.APP_PASSPHRASE_HASH));
  var hasSpreadsheet = Boolean(getProp_(PROP_KEYS.SPREADSHEET_ID));
  return {
    ok: true,
    appName: APP_CONFIG.APP_NAME,
    configured: hasPassphrase && hasSpreadsheet,
    hasPassphrase: hasPassphrase,
    hasSpreadsheet: hasSpreadsheet
  };
}

/**
 * Public: authenticates the dashboard user with salted hash verification,
 * persistent rate limiting, and expiring server-side session token.
 */
function login(passphrase) {
  try {
    return withScriptLock_(function () {
      var nowMs = nowDate_().getTime();
      var state = pruneAuthSessions_(getAuthState_(), nowMs);

      if (state.lockedUntil && Number(state.lockedUntil) > nowMs) {
        var waitMins = Math.ceil((Number(state.lockedUntil) - nowMs) / 60000);
        return {
          ok: false,
          code: 'RATE_LIMITED',
          error: 'Too many failed sign-in attempts. Please wait ' + waitMins + ' minute(s) and try again.'
        };
      }

      var storedHash = getProp_(PROP_KEYS.APP_PASSPHRASE_HASH);
      if (!storedHash) {
        return {
          ok: false,
          code: 'NOT_CONFIGURED',
          error: 'App passphrase is not configured yet. Follow SETUP_GUIDE.md to run setAppPassphrase().'
        };
      }

      if (typeof passphrase !== 'string' || passphrase.length === 0) {
        return { ok: false, code: 'INVALID_INPUT', error: 'Please enter your passphrase.' };
      }

      var ok = verifyPassphrase_(passphrase, storedHash);
      if (!ok) {
        var windowMs = APP_CONFIG.LOGIN_LOCKOUT_MINUTES * 60 * 1000;
        if (!state.firstFailureAt || (nowMs - Number(state.firstFailureAt)) > windowMs) {
          state.failedAttempts = 1;
          state.firstFailureAt = nowMs;
        } else {
          state.failedAttempts = (Number(state.failedAttempts) || 0) + 1;
        }
        var remaining = APP_CONFIG.MAX_LOGIN_ATTEMPTS - state.failedAttempts;
        if (state.failedAttempts >= APP_CONFIG.MAX_LOGIN_ATTEMPTS) {
          state.lockedUntil = nowMs + windowMs;
          state.failedAttempts = 0;
          state.firstFailureAt = 0;
          saveAuthState_(state);
          return {
            ok: false,
            code: 'RATE_LIMITED',
            error: 'Too many failed attempts. Sign-in is locked for ' + APP_CONFIG.LOGIN_LOCKOUT_MINUTES + ' minutes.'
          };
        }
        saveAuthState_(state);
        return {
          ok: false,
          code: 'INVALID_PASSPHRASE',
          error: 'Incorrect passphrase. ' + remaining + ' attempt(s) remaining before temporary lockout.'
        };
      }

      // Reset rate-limit counters on success
      state.failedAttempts = 0;
      state.firstFailureAt = 0;
      state.lockedUntil = 0;

      var token = generateHighEntropyToken_();
      var tokenHash = computeSha256Hex_(token);
      var expiresAt = nowMs + getSessionTtlMs_();
      state.sessions.push({
        tokenHash: tokenHash,
        createdAt: nowMs,
        expiresAt: expiresAt
      });
      pruneAuthSessions_(state, nowMs);
      saveAuthState_(state);

      var cache = getCache_();
      if (cache) {
        try { cache.put('auth_' + tokenHash.slice(0, 32), String(Math.min(expiresAt, nowMs + 6 * 3600 * 1000)), 21600); } catch (e) {}
      }

      return {
        ok: true,
        authToken: token,
        expiresAt: new Date(expiresAt).toISOString()
      };
    });
  } catch (err) {
    return handleApiError_(err);
  }
}

/**
 * Public: immediately revokes the provided auth token server-side.
 */
function logout(authToken) {
  try {
    if (authToken && typeof authToken === 'string') {
      var tokenHash = computeSha256Hex_(authToken);
      withScriptLock_(function () {
        var state = getAuthState_();
        state.sessions = (state.sessions || []).filter(function (s) {
          return !constantTimeEquals_(s.tokenHash, tokenHash);
        });
        saveAuthState_(state);
      });
      var cache = getCache_();
      if (cache) {
        try { cache.remove('auth_' + tokenHash.slice(0, 32)); } catch (e) {}
      }
    }
    return { ok: true };
  } catch (err) {
    return handleApiError_(err);
  }
}

// ----------------------------------------------------------------------------
// 5. DETERMINISTIC MESSAGE PARSER (NO AI API REQUIRED)
// ----------------------------------------------------------------------------

/**
 * Parses a raw message deterministically.
 * - Explicit slash commands & explicit text commands
 * - Conservative anchored natural-language phrases
 * - Ambiguous messages ALWAYS fall back to ACTIVITY
 * - Telegram /start shows help and NEVER starts a work session
 */
function parseMessage_(rawText, channel) {
  var original = sanitizeText_(rawText, APP_CONFIG.MAX_MESSAGE_LENGTH);
  var trimmed = original.trim();
  if (!trimmed) {
    return { type: 'EMPTY', projectName: '', note: '', summaryRange: '', isTelegramStart: false };
  }

  // Normalize internal spaces for comparison only (never alters original)
  var lower = trimmed.toLowerCase();

  // --- 1) Slash commands (work on both Telegram and Web) ---
  var slashMatch = trimmed.match(/^\/([a-zA-Z]+)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/);
  if (slashMatch) {
    var cmd = slashMatch[1].toLowerCase();
    var arg = (slashMatch[2] || '').trim();

    if (cmd === 'start') {
      return {
        type: EVENT_TYPES.TELEGRAM_START_HELP,
        projectName: '',
        note: '',
        summaryRange: '',
        matchedRule: 'slash:/start'
      };
    }
    if (cmd === 'help') {
      return {
        type: EVENT_TYPES.COMMAND_HELP,
        projectName: '',
        note: '',
        summaryRange: '',
        matchedRule: 'slash:/help'
      };
    }
    if (cmd === 'workstart') {
      return {
        type: EVENT_TYPES.START_SESSION,
        projectName: normalizeProjectDisplayName_(arg),
        note: '',
        summaryRange: '',
        matchedRule: 'slash:/workstart'
      };
    }
    if (cmd === 'end') {
      return {
        type: EVENT_TYPES.END_SESSION,
        projectName: '',
        note: sanitizeText_(arg, APP_CONFIG.MAX_NOTE_LENGTH),
        summaryRange: '',
        matchedRule: 'slash:/end'
      };
    }
    if (cmd === 'summary') {
      var sr = normalizeSummaryRange_(arg);
      return {
        type: EVENT_TYPES.COMMAND_SUMMARY,
        projectName: '',
        note: '',
        summaryRange: sr,
        matchedRule: 'slash:/summary'
      };
    }
    if (cmd === 'status') {
      return {
        type: EVENT_TYPES.COMMAND_STATUS,
        projectName: '',
        note: '',
        summaryRange: '',
        matchedRule: 'slash:/status'
      };
    }
    if (cmd === 'project') {
      return {
        type: EVENT_TYPES.SET_PROJECT,
        projectName: normalizeProjectDisplayName_(arg),
        note: '',
        summaryRange: '',
        matchedRule: 'slash:/project'
      };
    }
    // Unknown slash command → preserve safely as activity update
    return {
      type: EVENT_TYPES.ACTIVITY,
      projectName: '',
      note: trimmed,
      summaryRange: '',
      matchedRule: 'unknown_slash_as_activity'
    };
  }

  // --- 2) Explicit "Project: Name" command ---
  var projectPrefix = trimmed.match(/^project\s*:\s*(.+)$/i);
  if (projectPrefix) {
    return {
      type: EVENT_TYPES.SET_PROJECT,
      projectName: normalizeProjectDisplayName_(projectPrefix[1]),
      note: '',
      summaryRange: '',
      matchedRule: 'explicit:project_colon'
    };
  }

  // --- 3) Explicit "Start session" (with optional ": Project Name") ---
  var startSessionWithProj = trimmed.match(/^start\s+session\s*:\s*(.+)$/i);
  if (startSessionWithProj) {
    return {
      type: EVENT_TYPES.START_SESSION,
      projectName: normalizeProjectDisplayName_(startSessionWithProj[1]),
      note: '',
      summaryRange: '',
      matchedRule: 'explicit:start_session_project'
    };
  }

  // Strip trailing punctuation (., !, ?) for exact phrase comparisons
  var strippedLower = lower.replace(/[.!]+$/g, '').replace(/\s+/g, ' ').trim();

  if (strippedLower === 'start session') {
    return { type: EVENT_TYPES.START_SESSION, projectName: '', note: '', summaryRange: '', matchedRule: 'explicit:start_session' };
  }
  if (strippedLower === 'end session') {
    return { type: EVENT_TYPES.END_SESSION, projectName: '', note: '', summaryRange: '', matchedRule: 'explicit:end_session' };
  }
  if (strippedLower === 'status') {
    return { type: EVENT_TYPES.COMMAND_STATUS, projectName: '', note: '', summaryRange: '', matchedRule: 'explicit:status' };
  }
  if (strippedLower === 'help') {
    return { type: EVENT_TYPES.COMMAND_HELP, projectName: '', note: '', summaryRange: '', matchedRule: 'explicit:help' };
  }
  var summaryExplicit = strippedLower.match(/^summary(?:\s+(today|yesterday|week|month))?$/);
  if (summaryExplicit) {
    return {
      type: EVENT_TYPES.COMMAND_SUMMARY,
      projectName: '',
      note: '',
      summaryRange: normalizeSummaryRange_(summaryExplicit[1] || 'today'),
      matchedRule: 'explicit:summary'
    };
  }

  // --- 4) Conservative Natural-Language Recognition (exact anchored only) ---
  var nlStartPhrases = [
    'starting work',
    'beginning my work session',
    'starting my work session',
    'start work',
    'beginning work',
    'i am starting work',
    "i'm starting work",
    'i am beginning my work session',
    "i'm beginning my work session"
  ];
  if (nlStartPhrases.indexOf(strippedLower) !== -1) {
    return { type: EVENT_TYPES.START_SESSION, projectName: '', note: '', summaryRange: '', matchedRule: 'nl:start' };
  }

  var nlEndPhrases = [
    'done for today',
    'finished for now',
    'stopping work',
    'done working',
    'finished working',
    'done for now',
    'i am done for today',
    "i'm done for today",
    'i am finished for now',
    "i'm finished for now",
    'i am stopping work',
    "i'm stopping work"
  ];
  if (nlEndPhrases.indexOf(strippedLower) !== -1) {
    return { type: EVENT_TYPES.END_SESSION, projectName: '', note: '', summaryRange: '', matchedRule: 'nl:end' };
  }

  // --- 5) Default: Activity update (never guess commands!) ---
  return {
    type: EVENT_TYPES.ACTIVITY,
    projectName: '',
    note: trimmed,
    summaryRange: '',
    matchedRule: 'default:activity'
  };
}

function normalizeSummaryRange_(raw) {
  var s = String(raw || '').trim().toLowerCase();
  if (s === 'yesterday' || s === 'week' || s === 'month' || s === 'today') return s;
  return 'today';
}

// ----------------------------------------------------------------------------
// 6. CORE DOMAIN ENGINE (SHARED BY WEB DASHBOARD & TELEGRAM)
// ----------------------------------------------------------------------------

function appendEvent_(params) {
  var d = params.dateObj || nowDate_();
  var tz = params.timeZone || APP_CONFIG.DEFAULT_TIMEZONE;
  var local = getLocalParts_(d, tz);
  var eventObj = {
    EventId: generateId_('EVT', d),
    Timestamp: d.toISOString(),
    LocalDate: local.date,
    LocalTime: local.time,
    Channel: params.channel || 'web',
    OriginalMessage: sanitizeText_(params.originalMessage, APP_CONFIG.MAX_MESSAGE_LENGTH),
    ParsedEventType: params.parsedEventType,
    SessionId: params.sessionId || '',
    ProjectId: params.projectId || '',
    ProcessingStatus: params.processingStatus || PROCESSING_STATUS.PROCESSED,
    ExternalId: params.externalId || '',
    Metadata: params.metadata ? JSON.stringify(params.metadata) : ''
  };
  appendRowSafe_(SHEET_NAMES.EVENTS, eventObj);
  return eventObj;
}

function getProjectsIndex_(projects) {
  var byId = {};
  var byKey = {};
  projects.forEach(function (p) {
    byId[String(p.ProjectId)] = p;
    byKey[String(p.NormalizedName || normalizeProjectKey_(p.Name))] = p;
  });
  return { byId: byId, byKey: byKey };
}

function findOrCreateProject_(rawName, optDescription, optDate) {
  var cleanName = normalizeProjectDisplayName_(rawName);
  if (!cleanName) {
    throw new Error('Project name cannot be empty.');
  }
  if (cleanName.length > APP_CONFIG.MAX_PROJECT_NAME_LENGTH) {
    throw new Error('Project name must be ' + APP_CONFIG.MAX_PROJECT_NAME_LENGTH + ' characters or fewer.');
  }
  var key = normalizeProjectKey_(cleanName);
  var projects = readTable_(SHEET_NAMES.PROJECTS);
  for (var i = 0; i < projects.length; i++) {
    var existingKey = String(projects[i].NormalizedName || normalizeProjectKey_(projects[i].Name));
    if (existingKey === key) {
      return { project: projects[i], created: false };
    }
  }
  var d = optDate || nowDate_();
  var ts = d.toISOString();
  var newProj = {
    ProjectId: generateId_('PRJ', d),
    Name: cleanName,
    NormalizedName: key,
    Description: sanitizeText_(optDescription || '', APP_CONFIG.MAX_NOTE_LENGTH),
    Status: PROJECT_STATUS.ACTIVE,
    CreatedAt: ts,
    UpdatedAt: ts
  };
  appendRowSafe_(SHEET_NAMES.PROJECTS, newProj);
  return { project: newProj, created: true };
}

function findActiveSession_(sessions) {
  var active = null;
  for (var i = 0; i < sessions.length; i++) {
    var s = sessions[i];
    if (s.Status === SESSION_STATUS.OPEN || s.Status === SESSION_STATUS.NEEDS_REVIEW) {
      // Pick the most recent open/review session if somehow more than one exists
      if (!active || String(s.StartTimestamp) > String(active.StartTimestamp)) {
        active = s;
      }
    }
  }
  return active;
}

/**
 * Checks open sessions for overnight or unusually long duration.
 * Marks them NEEDS_REVIEW (NEVER silently closes them!) and appends a
 * SYSTEM_REVIEW_FLAG audit event once.
 */
function checkAndFlagStaleSessions_(nowD, settings, optSessions) {
  var sessions = optSessions || readTable_(SHEET_NAMES.SESSIONS);
  var tz = settings.TIMEZONE || APP_CONFIG.DEFAULT_TIMEZONE;
  var thresholdSec = (Number(settings.LONG_SESSION_THRESHOLD_HOURS) || APP_CONFIG.DEFAULT_LONG_SESSION_HOURS) * 3600;
  var overnightEnabled = settings.OVERNIGHT_REVIEW_ENABLED !== false;
  var todayLocal = getLocalParts_(nowD, tz).date;
  var flagged = [];

  for (var i = 0; i < sessions.length; i++) {
    var s = sessions[i];
    if (s.Status !== SESSION_STATUS.OPEN) continue;

    var startLocalDate = getLocalParts_(s.StartTimestamp, tz).date;
    var elapsedSec = computeDurationSeconds_(s.StartTimestamp, nowD.toISOString());
    var reasons = [];

    if (overnightEnabled && startLocalDate < todayLocal) {
      reasons.push('Session remained open past midnight (started ' + startLocalDate + ', today is ' + todayLocal + ')');
    }
    if (elapsedSec >= thresholdSec) {
      reasons.push('Session elapsed time (' + formatDuration_(elapsedSec) + ') exceeded ' + settings.LONG_SESSION_THRESHOLD_HOURS + 'h threshold');
    }

    if (reasons.length > 0) {
      var reasonText = reasons.join('; ');
      var updated = {
        Status: SESSION_STATUS.NEEDS_REVIEW,
        UpdatedAt: nowD.toISOString()
      };
      updateRowById_(SHEET_NAMES.SESSIONS, 'SessionId', s.SessionId, updated);
      s.Status = SESSION_STATUS.NEEDS_REVIEW;
      s.UpdatedAt = updated.UpdatedAt;

      appendEvent_({
        dateObj: nowD,
        timeZone: tz,
        channel: 'system',
        originalMessage: 'Session ' + s.SessionId + ' flagged NEEDS_REVIEW: ' + reasonText,
        parsedEventType: EVENT_TYPES.SYSTEM_REVIEW_FLAG,
        sessionId: s.SessionId,
        projectId: s.ProjectId || '',
        processingStatus: PROCESSING_STATUS.NEEDS_REVIEW,
        metadata: { reasons: reasons, elapsedSeconds: elapsedSec }
      });
      flagged.push({ sessionId: s.SessionId, reason: reasonText });
    }
  }
  return flagged;
}

function hasExternalEventId_(events, externalId) {
  if (!externalId) return false;
  for (var i = 0; i < events.length; i++) {
    if (String(events[i].ExternalId) === String(externalId)) {
      return true;
    }
  }
  return false;
}

function buildHelpText_(channel) {
  var isTg = channel === 'telegram';
  var lines = [
    'Personal Work Logger — Commands',
    '',
    'Start / End:',
    '• /workstart (or /workstart Project Name)',
    '• /end (or /end closing note)',
    '• Plain text: "Start session", "End session"',
    '• Natural phrases: "Starting work", "Beginning my work session", "Done for today", "Finished for now", "Stopping work"',
    '',
    'Projects & Status:',
    '• /project Project Name  (or "Project: Project Name")',
    '• /status — Show current session & today total',
    '• /summary [today|yesterday|week|month] — Get a quick summary',
    '• /help — Show this help message'
  ];
  if (isTg) {
    lines.push('• /start — Shows this help (never starts a work session)');
  }
  lines.push('');
  lines.push('Anything else you send is saved verbatim as an activity update.');
  return lines.join('\n');
}

function buildStatusText_(nowD, settings, projects, sessions, events) {
  var tz = settings.TIMEZONE || APP_CONFIG.DEFAULT_TIMEZONE;
  var today = getLocalParts_(nowD, tz).date;
  var projIdx = getProjectsIndex_(projects);
  var active = findActiveSession_(sessions);

  var closedTodaySec = 0;
  var closedTodayCount = 0;
  sessions.forEach(function (s) {
    if (s.Status === SESSION_STATUS.CLOSED && s.StartTimestamp) {
      if (getLocalParts_(s.StartTimestamp, tz).date === today) {
        closedTodaySec += Number(s.DurationSeconds) || 0;
        closedTodayCount += 1;
      }
    }
  });

  var lines = ['Status (' + today + ', ' + tz + ')'];
  if (active) {
    var elapsed = computeDurationSeconds_(active.StartTimestamp, nowD.toISOString());
    var pName = active.ProjectId && projIdx.byId[active.ProjectId] ? projIdx.byId[active.ProjectId].Name : 'Unassigned';
    var startDisp = getLocalParts_(active.StartTimestamp, tz).display;
    lines.push('• Current session: ' + active.Status + ' (' + active.SessionId + ')');
    lines.push('• Started: ' + startDisp);
    lines.push('• Elapsed: ' + formatDuration_(elapsed));
    lines.push('• Project: ' + pName);
    if (active.Status === SESSION_STATUS.NEEDS_REVIEW) {
      lines.push('⚠️ This session stayed open overnight or unusually long. Please review/correct timestamps in the dashboard or send /end.');
    }
  } else {
    lines.push('• Current session: Not working (no open session)');
  }
  lines.push('• Completed today: ' + closedTodayCount + ' session(s), ' + formatDuration_(closedTodaySec));
  return lines.join('\n');
}

function buildCompactSummaryText_(rangeKey, nowD, settings) {
  var tz = settings.TIMEZONE || APP_CONFIG.DEFAULT_TIMEZONE;
  var today = getLocalParts_(nowD, tz).date;
  var params = { type: 'daily', date: today };
  if (rangeKey === 'yesterday') {
    params = { type: 'daily', date: addDaysToDateStr_(today, -1) };
  } else if (rangeKey === 'week') {
    params = { type: 'weekly', date: today };
  } else if (rangeKey === 'month') {
    params = { type: 'monthly', month: today.slice(0, 7) };
  }
  var report = buildReportData_(params, nowD, settings);
  var lines = [
    'Summary — ' + report.title,
    '• Tracked (closed): ' + report.totals.displayClosedDuration + ' across ' + report.totals.closedSessions + ' session(s)'
  ];
  if (report.totals.openSessions > 0) {
    lines.push('• Open/Review: ' + report.totals.openSessions + ' session(s) (' + report.totals.displayOpenElapsed + ' elapsed, not finalized)');
  }
  if (report.projectBreakdown.length > 0) {
    lines.push('• Projects:');
    report.projectBreakdown.slice(0, 6).forEach(function (pb) {
      lines.push('  - ' + pb.projectName + ': ' + pb.displayDuration);
    });
  }
  if (report.unassignedActivities.length > 0) {
    lines.push('• Unassigned activities: ' + report.unassignedActivities.length);
  }
  if (report.warnings.length > 0) {
    lines.push('⚠️ Warnings: ' + report.warnings.length + ' (check web dashboard for details)');
  }
  return lines.join('\n');
}

/**
 * Single unified backend pipeline for BOTH web dashboard messages and Telegram messages.
 * Always executes under LockService to prevent duplicate open sessions or race conditions.
 */
function processMessage_(rawText, channel, optOptions) {
  var options = optOptions || {};
  return withScriptLock_(function () {
    ensureSchema_();
    var nowD = nowDate_();
    var settings = getSettingsMap_();
    var tz = settings.TIMEZONE || APP_CONFIG.DEFAULT_TIMEZONE;
    var externalId = options.externalId || '';
    var events = readTable_(SHEET_NAMES.EVENTS);

    // Permanent idempotency check for Telegram update IDs
    if (externalId && hasExternalEventId_(events, externalId)) {
      return {
        ok: true,
        duplicate: true,
        reply: 'Already processed this update.',
        eventType: 'DUPLICATE_EXTERNAL_ID'
      };
    }

    var projects = readTable_(SHEET_NAMES.PROJECTS);
    var sessions = readTable_(SHEET_NAMES.SESSIONS);
    checkAndFlagStaleSessions_(nowD, settings, sessions);

    var original = sanitizeText_(rawText, APP_CONFIG.MAX_MESSAGE_LENGTH);
    var parsed = parseMessage_(original, channel);
    if (parsed.type === 'EMPTY') {
      return { ok: false, error: 'Please enter a message before sending.', reply: 'Please enter a message before sending.' };
    }

    var projIdx = getProjectsIndex_(projects);
    var active = findActiveSession_(sessions);
    var actor = options.actor || channel;
    var baseMeta = {
      actor: actor,
      matchedRule: parsed.matchedRule || ''
    };
    if (options.meta) {
      Object.keys(options.meta).forEach(function (k) { baseMeta[k] = options.meta[k]; });
    }

    // --- Telegram /start: HELP ONLY, never starts a session ---
    if (parsed.type === EVENT_TYPES.TELEGRAM_START_HELP) {
      var helpStartEv = appendEvent_({
        dateObj: nowD,
        timeZone: tz,
        channel: channel,
        originalMessage: original,
        parsedEventType: EVENT_TYPES.TELEGRAM_START_HELP,
        sessionId: active ? active.SessionId : '',
        projectId: active ? (active.ProjectId || '') : '',
        processingStatus: PROCESSING_STATUS.PROCESSED,
        externalId: externalId,
        metadata: baseMeta
      });
      return {
        ok: true,
        event: helpStartEv,
        reply: buildHelpText_(channel)
      };
    }

    // --- /help or help ---
    if (parsed.type === EVENT_TYPES.COMMAND_HELP) {
      var helpEv = appendEvent_({
        dateObj: nowD,
        timeZone: tz,
        channel: channel,
        originalMessage: original,
        parsedEventType: EVENT_TYPES.COMMAND_HELP,
        sessionId: active ? active.SessionId : '',
        projectId: active ? (active.ProjectId || '') : '',
        processingStatus: PROCESSING_STATUS.PROCESSED,
        externalId: externalId,
        metadata: baseMeta
      });
      return {
        ok: true,
        event: helpEv,
        reply: buildHelpText_(channel)
      };
    }

    // --- /status or status ---
    if (parsed.type === EVENT_TYPES.COMMAND_STATUS) {
      var statusEv = appendEvent_({
        dateObj: nowD,
        timeZone: tz,
        channel: channel,
        originalMessage: original,
        parsedEventType: EVENT_TYPES.COMMAND_STATUS,
        sessionId: active ? active.SessionId : '',
        projectId: active ? (active.ProjectId || '') : '',
        processingStatus: PROCESSING_STATUS.PROCESSED,
        externalId: externalId,
        metadata: baseMeta
      });
      return {
        ok: true,
        event: statusEv,
        reply: buildStatusText_(nowD, settings, projects, sessions, events)
      };
    }

    // --- /summary or summary ---
    if (parsed.type === EVENT_TYPES.COMMAND_SUMMARY) {
      var sumEv = appendEvent_({
        dateObj: nowD,
        timeZone: tz,
        channel: channel,
        originalMessage: original,
        parsedEventType: EVENT_TYPES.COMMAND_SUMMARY,
        sessionId: active ? active.SessionId : '',
        projectId: active ? (active.ProjectId || '') : '',
        processingStatus: PROCESSING_STATUS.PROCESSED,
        externalId: externalId,
        metadata: baseMeta
      });
      return {
        ok: true,
        event: sumEv,
        reply: buildCompactSummaryText_(parsed.summaryRange || 'today', nowD, settings)
      };
    }

    // --- START SESSION ---
    if (parsed.type === EVENT_TYPES.START_SESSION) {
      if (active) {
        var dupEv = appendEvent_({
          dateObj: nowD,
          timeZone: tz,
          channel: channel,
          originalMessage: original,
          parsedEventType: EVENT_TYPES.DUPLICATE_START_IGNORED,
          sessionId: active.SessionId,
          projectId: active.ProjectId || '',
          processingStatus: PROCESSING_STATUS.IGNORED,
          externalId: externalId,
          metadata: Object.assign({}, baseMeta, { reason: 'Session already open', activeStatus: active.Status })
        });
        var activeStartDisp = getLocalParts_(active.StartTimestamp, tz).display;
        var extraWarn = active.Status === SESSION_STATUS.NEEDS_REVIEW
          ? ' It is flagged NEEDS_REVIEW — please close or fix its end time first.'
          : '';
        return {
          ok: true,
          ignored: true,
          event: dupEv,
          session: active,
          reply: 'A session is already open (' + active.SessionId + ', started ' + activeStartDisp + '). No new session was created.' + extraWarn
        };
      }

      var chosenProjectId = options.projectId || '';
      var chosenProjectName = '';
      if (parsed.projectName) {
        var projResult = findOrCreateProject_(parsed.projectName, '', nowD);
        chosenProjectId = projResult.project.ProjectId;
        chosenProjectName = projResult.project.Name;
      } else if (chosenProjectId && projIdx.byId[chosenProjectId]) {
        chosenProjectName = projIdx.byId[chosenProjectId].Name;
      } else if (!chosenProjectId && settings.DEFAULT_PROJECT_ID && projIdx.byId[settings.DEFAULT_PROJECT_ID]) {
        chosenProjectId = settings.DEFAULT_PROJECT_ID;
        chosenProjectName = projIdx.byId[chosenProjectId].Name;
      } else {
        chosenProjectId = '';
      }

      var startIso = nowD.toISOString();
      var newSession = {
        SessionId: generateId_('SES', nowD),
        StartTimestamp: startIso,
        EndTimestamp: '',
        DurationSeconds: 0,
        DisplayDuration: '0s',
        Status: SESSION_STATUS.OPEN,
        ProjectId: chosenProjectId,
        Notes: sanitizeText_(options.notes || '', APP_CONFIG.MAX_NOTE_LENGTH),
        CreatedAt: startIso,
        UpdatedAt: startIso,
        CorrectionHistory: '[]'
      };
      appendRowSafe_(SHEET_NAMES.SESSIONS, newSession);

      var startEv = appendEvent_({
        dateObj: nowD,
        timeZone: tz,
        channel: channel,
        originalMessage: original,
        parsedEventType: EVENT_TYPES.START_SESSION,
        sessionId: newSession.SessionId,
        projectId: chosenProjectId,
        processingStatus: PROCESSING_STATUS.PROCESSED,
        externalId: externalId,
        metadata: baseMeta
      });

      var startLocal = getLocalParts_(nowD, tz);
      var needsProj = !chosenProjectId;
      var activeProjectsForPrompt = needsProj
        ? readTable_(SHEET_NAMES.PROJECTS)
            .filter(function (p) { return (p.Status || PROJECT_STATUS.ACTIVE) === PROJECT_STATUS.ACTIVE; })
            .slice(0, 8)
            .map(function (p) { return { projectId: p.ProjectId, name: p.Name }; })
        : [];
      var startReply = 'Work session started at ' + startLocal.shortTime + ' (' + startLocal.date + ')' +
        (chosenProjectName ? ' on project "' + chosenProjectName + '"' : '') +
        '.';
      if (needsProj) {
        startReply += activeProjectsForPrompt.length > 0
          ? ' Which project are you working on? Tap a button below or send /project Project Name.'
          : ' Which project are you working on? Send /project Project Name (or just log updates directly).';
      } else {
        startReply += ' Any plain message you send now logs into this session & project automatically.';
      }
      return {
        ok: true,
        event: startEv,
        session: newSession,
        needsProjectPrompt: needsProj,
        inlineProjects: activeProjectsForPrompt,
        reply: startReply
      };
    }

    // --- END SESSION ---
    if (parsed.type === EVENT_TYPES.END_SESSION) {
      if (!active) {
        var noOpenEv = appendEvent_({
          dateObj: nowD,
          timeZone: tz,
          channel: channel,
          originalMessage: original,
          parsedEventType: EVENT_TYPES.END_WITHOUT_OPEN_SESSION,
          sessionId: '',
          projectId: '',
          processingStatus: PROCESSING_STATUS.IGNORED,
          externalId: externalId,
          metadata: Object.assign({}, baseMeta, { reason: 'No open session to close' })
        });
        return {
          ok: true,
          ignored: true,
          event: noOpenEv,
          reply: 'There is no open work session to end right now. Your message was saved to the event log.'
        };
      }

      var endIso = nowD.toISOString();
      var durationSec = computeDurationSeconds_(active.StartTimestamp, endIso);
      var displayDur = formatDuration_(durationSec);
      var wasReview = active.Status === SESSION_STATUS.NEEDS_REVIEW;
      var closingNote = sanitizeText_(options.notes || parsed.note || '', APP_CONFIG.MAX_NOTE_LENGTH);
      var combinedNotes = active.Notes || '';
      if (closingNote) {
        combinedNotes = combinedNotes ? (combinedNotes + '\n' + closingNote) : closingNote;
      }

      updateRowById_(SHEET_NAMES.SESSIONS, 'SessionId', active.SessionId, {
        EndTimestamp: endIso,
        DurationSeconds: durationSec,
        DisplayDuration: displayDur,
        Status: SESSION_STATUS.CLOSED,
        Notes: combinedNotes,
        UpdatedAt: endIso
      });
      active.EndTimestamp = endIso;
      active.DurationSeconds = durationSec;
      active.DisplayDuration = displayDur;
      active.Status = SESSION_STATUS.CLOSED;
      active.Notes = combinedNotes;
      active.UpdatedAt = endIso;

      var endEv = appendEvent_({
        dateObj: nowD,
        timeZone: tz,
        channel: channel,
        originalMessage: original,
        parsedEventType: EVENT_TYPES.END_SESSION,
        sessionId: active.SessionId,
        projectId: active.ProjectId || '',
        processingStatus: PROCESSING_STATUS.PROCESSED,
        externalId: externalId,
        metadata: baseMeta
      });

      var endLocal = getLocalParts_(nowD, tz);
      var projLabel = active.ProjectId && projIdx.byId[active.ProjectId] ? projIdx.byId[active.ProjectId].Name : 'Unassigned';
      var reviewTip = wasReview
        ? ' Note: this session had been flagged NEEDS_REVIEW — please verify the end time in Sessions if you forgot to stop earlier.'
        : '';
      return {
        ok: true,
        event: endEv,
        session: active,
        reply: 'Work session ended at ' + endLocal.shortTime + '. Duration: ' + displayDur +
          ' (Project: ' + projLabel + ').' + reviewTip
      };
    }

    // --- SET PROJECT ---
    if (parsed.type === EVENT_TYPES.SET_PROJECT) {
      if (!parsed.projectName) {
        var curName = (active && active.ProjectId && projIdx.byId[active.ProjectId])
          ? projIdx.byId[active.ProjectId].Name
          : 'Unassigned';
        var showProjEv = appendEvent_({
          dateObj: nowD,
          timeZone: tz,
          channel: channel,
          originalMessage: original,
          parsedEventType: EVENT_TYPES.SET_PROJECT,
          sessionId: active ? active.SessionId : '',
          projectId: active ? (active.ProjectId || '') : '',
          processingStatus: PROCESSING_STATUS.IGNORED,
          externalId: externalId,
          metadata: Object.assign({}, baseMeta, { reason: 'No project name provided' })
        });
        return {
          ok: true,
          event: showProjEv,
          reply: 'Current project: ' + curName + '. Use "/project Project Name" or "Project: Name" to switch.'
        };
      }

      var pRes = findOrCreateProject_(parsed.projectName, '', nowD);
      var proj = pRes.project;
      if (active) {
        updateRowById_(SHEET_NAMES.SESSIONS, 'SessionId', active.SessionId, {
          ProjectId: proj.ProjectId,
          UpdatedAt: nowD.toISOString()
        });
        active.ProjectId = proj.ProjectId;
      }

      var setProjEv = appendEvent_({
        dateObj: nowD,
        timeZone: tz,
        channel: channel,
        originalMessage: original,
        parsedEventType: EVENT_TYPES.SET_PROJECT,
        sessionId: active ? active.SessionId : '',
        projectId: proj.ProjectId,
        processingStatus: PROCESSING_STATUS.PROCESSED,
        externalId: externalId,
        metadata: Object.assign({}, baseMeta, { projectCreated: pRes.created })
      });

      var msg = (pRes.created ? 'Created and selected' : 'Selected') + ' project "' + proj.Name + '".' +
        (active ? ' Active session updated; new activities will use this project.' : ' Start a session to track time under this project.');
      return {
        ok: true,
        event: setProjEv,
        project: proj,
        session: active,
        reply: msg
      };
    }

    // --- ACTIVITY UPDATE (default for everything else, including ambiguous text) ---
    var activityProjectId = options.projectId || (active ? (active.ProjectId || '') : '');
    var actEv = appendEvent_({
      dateObj: nowD,
      timeZone: tz,
      channel: channel,
      originalMessage: original,
      parsedEventType: EVENT_TYPES.ACTIVITY,
      sessionId: active ? active.SessionId : '',
      projectId: activityProjectId,
      processingStatus: PROCESSING_STATUS.PROCESSED,
      externalId: externalId,
      metadata: baseMeta
    });

    var actLocal = getLocalParts_(nowD, tz);
    var actProjName = activityProjectId && projIdx.byId[activityProjectId] ? projIdx.byId[activityProjectId].Name : '';
    var replyText = active
      ? 'Logged at ' + actLocal.shortTime + (actProjName ? ' [' + actProjName + ']' : '') + ' in session ' + active.SessionId + '.'
      : 'Logged at ' + actLocal.shortTime + ' (no active session — saved as unassigned activity).';

    return {
      ok: true,
      event: actEv,
      session: active,
      reply: replyText
    };
  });
}

/**
 * Corrects a session's timestamps, project, notes, or status while preserving
 * full audit trail in both Session.CorrectionHistory and append-only Events.
 */
function correctSessionInternal_(payload, actor, channel) {
  return withScriptLock_(function () {
    ensureSchema_();
    var nowD = nowDate_();
    var settings = getSettingsMap_();
    var tz = settings.TIMEZONE || APP_CONFIG.DEFAULT_TIMEZONE;
    var sessionId = String(payload.sessionId || '').trim();
    if (!sessionId) throw new Error('sessionId is required.');

    var reason = sanitizeText_(payload.reason || '', APP_CONFIG.MAX_REASON_LENGTH).trim();
    if (!reason) throw new Error('Please provide a short reason for this correction (for the audit trail).');

    var sessions = readTable_(SHEET_NAMES.SESSIONS);
    var target = null;
    for (var i = 0; i < sessions.length; i++) {
      if (String(sessions[i].SessionId) === sessionId) {
        target = sessions[i];
        break;
      }
    }
    if (!target) throw new Error('Session not found: ' + sessionId);

    var projects = readTable_(SHEET_NAMES.PROJECTS);
    var projIdx = getProjectsIndex_(projects);

    var newStartIso = target.StartTimestamp;
    if (payload.startIso) {
      var parsedS = new Date(payload.startIso);
      if (isNaN(parsedS.getTime())) throw new Error('Invalid start timestamp.');
      newStartIso = parsedS.toISOString();
    } else if (payload.startDate && payload.startTime) {
      newStartIso = parseLocalDateTimeToIso_(payload.startDate, payload.startTime, tz);
    }

    var newEndIso = target.EndTimestamp || '';
    var hasPartialEnd = Boolean(payload.endDate) !== Boolean(payload.endTime);
    if (!payload.endIso && hasPartialEnd) {
      throw new Error('Please enter both End Date and End Time, or leave both blank.');
    }
    if (payload.clearEnd === true) {
      newEndIso = '';
    } else if (payload.endIso) {
      var parsedE = new Date(payload.endIso);
      if (isNaN(parsedE.getTime())) throw new Error('Invalid end timestamp.');
      newEndIso = parsedE.toISOString();
    } else if (payload.endDate && payload.endTime) {
      newEndIso = parseLocalDateTimeToIso_(payload.endDate, payload.endTime, tz);
    }

    if (newEndIso && new Date(newEndIso).getTime() <= new Date(newStartIso).getTime()) {
      throw new Error('End time must be after start time.');
    }

    var newProjectId = payload.projectId !== undefined ? String(payload.projectId || '').trim() : (target.ProjectId || '');
    if (newProjectId && !projIdx.byId[newProjectId]) {
      throw new Error('Selected project does not exist.');
    }

    var newNotes = payload.notes !== undefined
      ? sanitizeText_(payload.notes, APP_CONFIG.MAX_NOTE_LENGTH)
      : (target.Notes || '');

    var newStatus = newEndIso ? SESSION_STATUS.CLOSED : (target.Status === SESSION_STATUS.CLOSED ? SESSION_STATUS.OPEN : target.Status);
    if (payload.status && [SESSION_STATUS.OPEN, SESSION_STATUS.CLOSED, SESSION_STATUS.NEEDS_REVIEW].indexOf(payload.status) !== -1) {
      if (payload.status === SESSION_STATUS.CLOSED && !newEndIso) {
        throw new Error('Cannot mark session CLOSED without an end timestamp.');
      }
      newStatus = payload.status;
    }

    // Prevent leaving two simultaneous open/review sessions
    if (newStatus === SESSION_STATUS.OPEN || newStatus === SESSION_STATUS.NEEDS_REVIEW) {
      for (var j = 0; j < sessions.length; j++) {
        var other = sessions[j];
        if (other.SessionId !== target.SessionId && (other.Status === SESSION_STATUS.OPEN || other.Status === SESSION_STATUS.NEEDS_REVIEW)) {
          throw new Error('Another session (' + other.SessionId + ') is already open. Close it before reopening this one.');
        }
      }
    }

    var newDurationSec = newEndIso ? computeDurationSeconds_(newStartIso, newEndIso) : 0;
    var newDisplayDur = newEndIso ? formatDuration_(newDurationSec) : '0s';

    var changes = {};
    if (newStartIso !== target.StartTimestamp) changes.StartTimestamp = { from: target.StartTimestamp, to: newStartIso };
    if (newEndIso !== (target.EndTimestamp || '')) changes.EndTimestamp = { from: target.EndTimestamp || '', to: newEndIso };
    if (newDurationSec !== (Number(target.DurationSeconds) || 0)) changes.DurationSeconds = { from: Number(target.DurationSeconds) || 0, to: newDurationSec };
    if (newStatus !== target.Status) changes.Status = { from: target.Status, to: newStatus };
    if (newProjectId !== (target.ProjectId || '')) changes.ProjectId = { from: target.ProjectId || '', to: newProjectId };
    if (newNotes !== (target.Notes || '')) changes.Notes = { from: target.Notes || '', to: newNotes };

    var history = safeJsonParse_(target.CorrectionHistory, []);
    if (!Array.isArray(history)) history = [];
    var entry = {
      at: nowD.toISOString(),
      by: actor || 'owner',
      channel: channel || 'web',
      reason: reason,
      changes: changes
    };
    history.push(entry);

    updateRowById_(SHEET_NAMES.SESSIONS, 'SessionId', target.SessionId, {
      StartTimestamp: newStartIso,
      EndTimestamp: newEndIso,
      DurationSeconds: newDurationSec,
      DisplayDuration: newDisplayDur,
      Status: newStatus,
      ProjectId: newProjectId,
      Notes: newNotes,
      UpdatedAt: nowD.toISOString(),
      CorrectionHistory: JSON.stringify(history)
    });

    appendEvent_({
      dateObj: nowD,
      timeZone: tz,
      channel: channel || 'web',
      originalMessage: 'Corrected session ' + target.SessionId + ': ' + reason,
      parsedEventType: EVENT_TYPES.CORRECTION,
      sessionId: target.SessionId,
      projectId: newProjectId,
      processingStatus: PROCESSING_STATUS.CORRECTED,
      metadata: {
        correctionType: 'SESSION_UPDATE',
        targetSessionId: target.SessionId,
        by: actor || 'owner',
        reason: reason,
        changes: changes
      }
    });

    return {
      SessionId: target.SessionId,
      StartTimestamp: newStartIso,
      EndTimestamp: newEndIso,
      DurationSeconds: newDurationSec,
      DisplayDuration: newDisplayDur,
      Status: newStatus,
      ProjectId: newProjectId,
      Notes: newNotes,
      UpdatedAt: nowD.toISOString(),
      CorrectionHistory: JSON.stringify(history)
    };
  });
}

/**
 * Adds a forgotten past session manually with full audit trail.
 */
function addManualSessionInternal_(payload, actor, channel) {
  return withScriptLock_(function () {
    ensureSchema_();
    var nowD = nowDate_();
    var settings = getSettingsMap_();
    var tz = settings.TIMEZONE || APP_CONFIG.DEFAULT_TIMEZONE;

    var reason = sanitizeText_(payload.reason || 'Added forgotten work session', APP_CONFIG.MAX_REASON_LENGTH).trim();
    var startIso = payload.startIso
      ? new Date(payload.startIso).toISOString()
      : parseLocalDateTimeToIso_(payload.startDate, payload.startTime, tz);
    var endIso = payload.endIso
      ? new Date(payload.endIso).toISOString()
      : parseLocalDateTimeToIso_(payload.endDate, payload.endTime, tz);

    if (new Date(endIso).getTime() <= new Date(startIso).getTime()) {
      throw new Error('End time must be after start time.');
    }

    var projects = readTable_(SHEET_NAMES.PROJECTS);
    var projIdx = getProjectsIndex_(projects);
    var projectId = String(payload.projectId || '').trim();
    if (projectId && !projIdx.byId[projectId]) {
      throw new Error('Selected project does not exist.');
    }

    var durationSec = computeDurationSeconds_(startIso, endIso);
    var displayDur = formatDuration_(durationSec);
    var notes = sanitizeText_(payload.notes || '', APP_CONFIG.MAX_NOTE_LENGTH);
    var ts = nowD.toISOString();
    var history = [{
      at: ts,
      by: actor || 'owner',
      channel: channel || 'web',
      reason: reason,
      changes: { createdManually: true }
    }];

    var newSession = {
      SessionId: generateId_('SES', nowD),
      StartTimestamp: startIso,
      EndTimestamp: endIso,
      DurationSeconds: durationSec,
      DisplayDuration: displayDur,
      Status: SESSION_STATUS.CLOSED,
      ProjectId: projectId,
      Notes: notes,
      CreatedAt: ts,
      UpdatedAt: ts,
      CorrectionHistory: JSON.stringify(history)
    };
    appendRowSafe_(SHEET_NAMES.SESSIONS, newSession);

    appendEvent_({
      dateObj: nowD,
      timeZone: tz,
      channel: channel || 'web',
      originalMessage: 'Added manual session ' + newSession.SessionId + ': ' + reason,
      parsedEventType: EVENT_TYPES.CORRECTION,
      sessionId: newSession.SessionId,
      projectId: projectId,
      processingStatus: PROCESSING_STATUS.CORRECTED,
      metadata: {
        correctionType: 'MANUAL_SESSION_CREATE',
        targetSessionId: newSession.SessionId,
        by: actor || 'owner',
        reason: reason,
        startTimestamp: startIso,
        endTimestamp: endIso
      }
    });

    return newSession;
  });
}

/**
 * Corrects project attribution on a specific Event WITHOUT modifying the
 * original append-only Event row.
 */
function correctEventProjectInternal_(payload, actor, channel) {
  return withScriptLock_(function () {
    ensureSchema_();
    var nowD = nowDate_();
    var settings = getSettingsMap_();
    var tz = settings.TIMEZONE || APP_CONFIG.DEFAULT_TIMEZONE;

    var eventId = String(payload.eventId || '').trim();
    if (!eventId) throw new Error('eventId is required.');
    var newProjectId = String(payload.projectId || '').trim();
    var reason = sanitizeText_(payload.reason || 'Updated project attribution', APP_CONFIG.MAX_REASON_LENGTH).trim();

    var events = readTable_(SHEET_NAMES.EVENTS);
    var target = null;
    for (var i = 0; i < events.length; i++) {
      if (String(events[i].EventId) === eventId) {
        target = events[i];
        break;
      }
    }
    if (!target) throw new Error('Event not found: ' + eventId);

    if (newProjectId) {
      var projects = readTable_(SHEET_NAMES.PROJECTS);
      var projIdx = getProjectsIndex_(projects);
      if (!projIdx.byId[newProjectId]) {
        throw new Error('Selected project does not exist.');
      }
    }

    var corrEv = appendEvent_({
      dateObj: nowD,
      timeZone: tz,
      channel: channel || 'web',
      originalMessage: 'Reassigned project for event ' + eventId + ': ' + reason,
      parsedEventType: EVENT_TYPES.CORRECTION,
      sessionId: target.SessionId || '',
      projectId: newProjectId,
      processingStatus: PROCESSING_STATUS.CORRECTED,
      metadata: {
        correctionType: 'EVENT_PROJECT',
        targetEventId: eventId,
        previousProjectId: target.ProjectId || '',
        newProjectId: newProjectId,
        by: actor || 'owner',
        reason: reason
      }
    });
    return corrEv;
  });
}

// ----------------------------------------------------------------------------
// 7. REPORTING & EXPORT ENGINE
// ----------------------------------------------------------------------------

function resolveReportRange_(params, nowD, tz) {
  var p = params || {};
  var type = String(p.type || 'daily').toLowerCase();
  var today = getLocalParts_(nowD, tz).date;

  if (type === 'daily') {
    var d = isValidDateStr_(p.date) ? p.date : today;
    return { type: 'daily', startDate: d, endDate: d, title: 'Daily Report — ' + d, projectIdFilter: '' };
  }
  if (type === 'weekly') {
    var anchor = isValidDateStr_(p.date) ? p.date : today;
    var wb = getWeekBoundsMondaySunday_(anchor);
    return {
      type: 'weekly',
      startDate: wb.startDate,
      endDate: wb.endDate,
      title: 'Weekly Report (Mon–Sun) — ' + wb.startDate + ' to ' + wb.endDate,
      projectIdFilter: ''
    };
  }
  if (type === 'monthly') {
    var mRef = p.month || (isValidDateStr_(p.date) ? p.date.slice(0, 7) : today.slice(0, 7));
    var mb = getMonthBounds_(mRef);
    return {
      type: 'monthly',
      startDate: mb.startDate,
      endDate: mb.endDate,
      title: 'Monthly Report — ' + mb.month,
      projectIdFilter: ''
    };
  }
  if (type === 'project') {
    var pStart = isValidDateStr_(p.startDate) ? p.startDate : addDaysToDateStr_(today, -29);
    var pEnd = isValidDateStr_(p.endDate) ? p.endDate : today;
    if (pEnd < pStart) throw new Error('End date must be on or after start date.');
    var pf = String(p.projectId || '').trim();
    return {
      type: 'project',
      startDate: pStart,
      endDate: pEnd,
      title: 'Project Report — ' + pStart + ' to ' + pEnd,
      projectIdFilter: pf
    };
  }
  if (type === 'custom') {
    var cStart = isValidDateStr_(p.startDate) ? p.startDate : addDaysToDateStr_(today, -6);
    var cEnd = isValidDateStr_(p.endDate) ? p.endDate : today;
    if (cEnd < cStart) throw new Error('End date must be on or after start date.');
    return {
      type: 'custom',
      startDate: cStart,
      endDate: cEnd,
      title: 'Custom Report — ' + cStart + ' to ' + cEnd,
      projectIdFilter: ''
    };
  }
  throw new Error('Unsupported report type: ' + type);
}

/**
 * Generates a factual, deterministic report containing ONLY logged data.
 * Explicitly separates Logged Facts from Calculated Observations.
 */
function buildReportData_(params, optNowDate, optSettings) {
  ensureSchema_();
  var nowD = optNowDate || nowDate_();
  var settings = optSettings || getSettingsMap_();
  var tz = settings.TIMEZONE || APP_CONFIG.DEFAULT_TIMEZONE;
  var range = resolveReportRange_(params, nowD, tz);

  var projects = readTable_(SHEET_NAMES.PROJECTS);
  var sessions = readTable_(SHEET_NAMES.SESSIONS);
  var events = readTable_(SHEET_NAMES.EVENTS);
  var projIdx = getProjectsIndex_(projects);
  var eventProjOverrides = buildEffectiveEventProjectMap_(events);

  if (range.type === 'project' && range.projectIdFilter && projIdx.byId[range.projectIdFilter]) {
    range.title = 'Project Report (' + projIdx.byId[range.projectIdFilter].Name + ') — ' + range.startDate + ' to ' + range.endDate;
  } else if (range.type === 'project' && range.projectIdFilter === '__UNASSIGNED__') {
    range.title = 'Project Report (Unassigned) — ' + range.startDate + ' to ' + range.endDate;
  }

  function inRange(dateStr) {
    return dateStr >= range.startDate && dateStr <= range.endDate;
  }

  function projectNameOf(projectId) {
    if (!projectId) return 'Unassigned';
    return projIdx.byId[projectId] ? projIdx.byId[projectId].Name : 'Unknown Project';
  }

  function matchesProjectFilter(projectId) {
    if (!range.projectIdFilter) return true;
    if (range.projectIdFilter === '__UNASSIGNED__') return !projectId;
    return String(projectId || '') === range.projectIdFilter;
  }

  // Group effective activity events by SessionId and track unassigned ones
  var activitiesBySession = {};
  var unassignedActivities = [];
  var warnings = [];
  var rangeEvents = [];

  events.forEach(function (ev) {
    var localDate = getLocalParts_(ev.Timestamp, tz).date;
    var override = eventProjOverrides[String(ev.EventId)];
    var effProjectId = override ? override.projectId : (ev.ProjectId || '');

    if (inRange(localDate)) {
      rangeEvents.push(ev);
      if (ev.ParsedEventType === EVENT_TYPES.END_WITHOUT_OPEN_SESSION) {
        warnings.push('End command without open session at ' + getLocalParts_(ev.Timestamp, tz).display + ': "' + ev.OriginalMessage + '"');
      } else if (ev.ParsedEventType === EVENT_TYPES.DUPLICATE_START_IGNORED) {
        warnings.push('Duplicate start ignored at ' + getLocalParts_(ev.Timestamp, tz).display + ' (session ' + ev.SessionId + ' was already open).');
      } else if (ev.ParsedEventType === EVENT_TYPES.SYSTEM_REVIEW_FLAG) {
        warnings.push('Session ' + ev.SessionId + ' was flagged NEEDS_REVIEW at ' + getLocalParts_(ev.Timestamp, tz).display + '.');
      }
    }

    if (ev.ParsedEventType !== EVENT_TYPES.ACTIVITY) return;

    var item = {
      eventId: ev.EventId,
      timestamp: formatIsoSafe_(ev.Timestamp),
      localDate: localDate,
      localTime: getLocalParts_(ev.Timestamp, tz).time,
      channel: ev.Channel,
      description: String(ev.OriginalMessage || ''),
      sessionId: ev.SessionId || '',
      projectId: effProjectId,
      projectName: projectNameOf(effProjectId),
      projectCorrected: Boolean(override)
    };

    if (ev.SessionId) {
      if (!activitiesBySession[ev.SessionId]) activitiesBySession[ev.SessionId] = [];
      activitiesBySession[ev.SessionId].push(item);
    } else if (inRange(localDate) && matchesProjectFilter(effProjectId)) {
      unassignedActivities.push(item);
    }
  });

  // Sort activities chronologically inside each session
  Object.keys(activitiesBySession).forEach(function (sid) {
    activitiesBySession[sid].sort(function (a, b) {
      return a.timestamp < b.timestamp ? -1 : (a.timestamp > b.timestamp ? 1 : 0);
    });
  });

  // Collect sessions starting within the report date range
  var reportSessions = [];
  var closedTotalSeconds = 0;
  var openElapsedSeconds = 0;
  var closedCount = 0;
  var openCount = 0;
  var needsReviewCount = 0;
  var projectAgg = {};

  function ensureProjAgg(pid) {
    var key = pid || '__UNASSIGNED__';
    if (!projectAgg[key]) {
      projectAgg[key] = {
        projectId: pid || '',
        projectName: projectNameOf(pid),
        closedSeconds: 0,
        openElapsedSeconds: 0,
        sessionCount: 0,
        activityCount: 0,
        activities: []
      };
    }
    return projectAgg[key];
  }

  sessions.forEach(function (s) {
    if (!s.StartTimestamp) return;
    var sStartLocal = getLocalParts_(s.StartTimestamp, tz);
    if (!inRange(sStartLocal.date)) return;
    if (!matchesProjectFilter(s.ProjectId)) return;

    var sEndLocal = s.EndTimestamp ? getLocalParts_(s.EndTimestamp, tz) : null;
    var sActs = (activitiesBySession[s.SessionId] || []).slice();
    var durSec = s.Status === SESSION_STATUS.CLOSED
      ? (Number(s.DurationSeconds) || computeDurationSeconds_(s.StartTimestamp, s.EndTimestamp))
      : 0;
    var elapsedSec = s.Status !== SESSION_STATUS.CLOSED
      ? computeDurationSeconds_(s.StartTimestamp, nowD.toISOString())
      : 0;

    if (s.Status === SESSION_STATUS.CLOSED) {
      closedTotalSeconds += durSec;
      closedCount += 1;
    } else {
      openElapsedSeconds += elapsedSec;
      openCount += 1;
      if (s.Status === SESSION_STATUS.NEEDS_REVIEW) {
        needsReviewCount += 1;
        warnings.push('Session ' + s.SessionId + ' (started ' + sStartLocal.display + ') is NEEDS_REVIEW and has not been finalized.');
      } else {
        warnings.push('Session ' + s.SessionId + ' (started ' + sStartLocal.display + ') is currently OPEN (elapsed ' + formatDuration_(elapsedSec) + ' not counted in closed total).');
      }
    }

    var corrHist = safeJsonParse_(s.CorrectionHistory, []);
    if (Array.isArray(corrHist) && corrHist.length > 0) {
      warnings.push('Session ' + s.SessionId + ' has ' + corrHist.length + ' manual correction record(s) in audit history.');
    }

    var pa = ensureProjAgg(s.ProjectId || '');
    pa.closedSeconds += durSec;
    pa.openElapsedSeconds += elapsedSec;
    pa.sessionCount += 1;
    pa.activityCount += sActs.length;
    sActs.forEach(function (a) { pa.activities.push(a.description); });

    reportSessions.push({
      sessionId: s.SessionId,
      startTimestamp: formatIsoSafe_(s.StartTimestamp),
      endTimestamp: formatIsoSafe_(s.EndTimestamp),
      startDateLocal: sStartLocal.date,
      startTimeLocal: sStartLocal.time,
      endDateLocal: sEndLocal ? sEndLocal.date : '',
      endTimeLocal: sEndLocal ? sEndLocal.time : '',
      windowDisplay: sStartLocal.date + ' ' + sStartLocal.shortTime + ' → ' + (sEndLocal ? (sEndLocal.date === sStartLocal.date ? sEndLocal.shortTime : sEndLocal.date + ' ' + sEndLocal.shortTime) : 'OPEN'),
      durationSeconds: durSec,
      displayDuration: s.Status === SESSION_STATUS.CLOSED ? formatDuration_(durSec) : ('OPEN (' + formatDuration_(elapsedSec) + ' elapsed)'),
      openElapsedSeconds: elapsedSec,
      status: s.Status,
      projectId: s.ProjectId || '',
      projectName: projectNameOf(s.ProjectId || ''),
      notes: s.Notes || '',
      correctionCount: Array.isArray(corrHist) ? corrHist.length : 0,
      activities: sActs
    });
  });

  // Add unassigned activities into project breakdown if they carry a project
  unassignedActivities.forEach(function (ua) {
    var pa = ensureProjAgg(ua.projectId || '');
    pa.activityCount += 1;
    pa.activities.push(ua.description);
  });

  reportSessions.sort(function (a, b) {
    return a.startTimestamp < b.startTimestamp ? -1 : (a.startTimestamp > b.startTimestamp ? 1 : 0);
  });
  unassignedActivities.sort(function (a, b) {
    return a.timestamp < b.timestamp ? -1 : (a.timestamp > b.timestamp ? 1 : 0);
  });

  var projectBreakdown = Object.keys(projectAgg).map(function (k) {
    var p = projectAgg[k];
    var pct = closedTotalSeconds > 0 ? Math.round((p.closedSeconds / closedTotalSeconds) * 1000) / 10 : 0;
    return {
      projectId: p.projectId,
      projectName: p.projectName,
      closedSeconds: p.closedSeconds,
      displayDuration: formatDuration_(p.closedSeconds),
      openElapsedSeconds: p.openElapsedSeconds,
      displayOpenElapsed: formatDuration_(p.openElapsedSeconds),
      percentOfClosed: pct,
      sessionCount: p.sessionCount,
      activityCount: p.activityCount
    };
  }).sort(function (a, b) {
    return b.closedSeconds - a.closedSeconds || b.activityCount - a.activityCount;
  });

  // Deterministic Observations (explicitly labeled, zero invented accomplishments)
  var observations = [];
  if (closedCount === 0 && openCount === 0) {
    observations.push('No work sessions started within the selected date range.');
  } else {
    if (closedCount > 0) {
      var avgSec = Math.round(closedTotalSeconds / closedCount);
      observations.push('Average completed session length: ' + formatDuration_(avgSec) + ' (calculated from ' + closedCount + ' closed session(s)).');
    }
    var topProj = projectBreakdown.filter(function (p) { return p.closedSeconds > 0; })[0];
    if (topProj) {
      observations.push('Largest share of completed time: "' + topProj.projectName + '" (' + topProj.displayDuration + ', ' + topProj.percentOfClosed + '%).');
    }
    if (unassignedActivities.length > 0) {
      observations.push(unassignedActivities.length + ' activity update(s) were logged outside any active session.');
    }
    if (needsReviewCount > 0) {
      observations.push(needsReviewCount + ' session(s) need manual timestamp review before finalizing total hours.');
    }
  }

  // Factual accomplishments list (exact logged descriptions only!)
  var loggedAccomplishments = [];
  reportSessions.forEach(function (s) {
    s.activities.forEach(function (a) {
      loggedAccomplishments.push({
        time: a.localDate + ' ' + a.localTime.slice(0, 5),
        projectName: a.projectName,
        text: a.description,
        sessionId: s.sessionId
      });
    });
  });
  unassignedActivities.forEach(function (a) {
    loggedAccomplishments.push({
      time: a.localDate + ' ' + a.localTime.slice(0, 5),
      projectName: a.projectName,
      text: a.description,
      sessionId: ''
    });
  });

  // Deduplicate identical warning lines
  var uniqueWarnings = [];
  var warnSeen = {};
  warnings.forEach(function (w) {
    if (!warnSeen[w]) {
      warnSeen[w] = true;
      uniqueWarnings.push(w);
    }
  });

  return {
    type: range.type,
    title: range.title,
    startDate: range.startDate,
    endDate: range.endDate,
    timezone: tz,
    generatedAt: nowD.toISOString(),
    generatedLocal: getLocalParts_(nowD, tz).display,
    totals: {
      closedSeconds: closedTotalSeconds,
      displayClosedDuration: formatDuration_(closedTotalSeconds),
      openElapsedSeconds: openElapsedSeconds,
      displayOpenElapsed: formatDuration_(openElapsedSeconds),
      totalSessions: reportSessions.length,
      closedSessions: closedCount,
      openSessions: openCount,
      needsReviewSessions: needsReviewCount,
      totalActivities: loggedAccomplishments.length,
      unassignedActivityCount: unassignedActivities.length
    },
    projectBreakdown: projectBreakdown,
    sessions: reportSessions,
    unassignedActivities: unassignedActivities,
    loggedAccomplishments: loggedAccomplishments,
    warnings: uniqueWarnings,
    observations: observations
  };
}

/**
 * Generates an AI-ready Markdown report optimized for pasting into ChatGPT,
 * Claude, Gemini, or any chatbot without inventing accomplishments.
 */
function buildMarkdownReport_(report) {
  var lines = [];
  lines.push('# ' + report.title);
  lines.push('');
  lines.push('> **AI Context Note:** Use ONLY the logged facts below. Do not invent tasks, metrics, or accomplishments that are not explicitly listed. Observations are deterministically calculated from timestamps.');
  lines.push('');
  lines.push('- **Date Range:** ' + report.startDate + ' to ' + report.endDate);
  lines.push('- **Timezone:** ' + report.timezone);
  lines.push('- **Generated:** ' + report.generatedLocal);
  lines.push('');
  lines.push('## Summary (Logged Facts)');
  lines.push('');
  lines.push('| Metric | Value |');
  lines.push('| --- | --- |');
  lines.push('| Total Completed Work Time | ' + report.totals.displayClosedDuration + ' (' + report.totals.closedSeconds + 's) |');
  lines.push('| Completed Sessions | ' + report.totals.closedSessions + ' |');
  lines.push('| Open / Needs Review Sessions | ' + report.totals.openSessions + (report.totals.openSessions > 0 ? ' (' + report.totals.displayOpenElapsed + ' elapsed, excluded from closed total)' : '') + ' |');
  lines.push('| Logged Activities | ' + report.totals.totalActivities + ' |');
  lines.push('| Unassigned Activities | ' + report.totals.unassignedActivityCount + ' |');
  lines.push('');

  lines.push('## Project Breakdown (Logged Facts)');
  lines.push('');
  if (report.projectBreakdown.length === 0) {
    lines.push('_No project data logged in this range._');
  } else {
    lines.push('| Project | Completed Time | Share | Sessions | Activities |');
    lines.push('| --- | --- | --- | --- | --- |');
    report.projectBreakdown.forEach(function (pb) {
      lines.push('| ' + escapeMarkdownText_(pb.projectName) + ' | ' + pb.displayDuration + ' | ' + pb.percentOfClosed + '% | ' + pb.sessionCount + ' | ' + pb.activityCount + ' |');
    });
  }
  lines.push('');

  lines.push('## Sessions & Activity Timeline (Logged Facts)');
  lines.push('');
  if (report.sessions.length === 0) {
    lines.push('_No sessions started in this date range._');
    lines.push('');
  } else {
    report.sessions.forEach(function (s, idx) {
      lines.push('### Session ' + (idx + 1) + ': ' + s.windowDisplay + ' (' + s.displayDuration + ')');
      lines.push('- **Session ID:** `' + s.sessionId + '`');
      lines.push('- **Status:** ' + s.status + (s.correctionCount > 0 ? ' (corrected ' + s.correctionCount + 'x)' : ''));
      lines.push('- **Project:** ' + escapeMarkdownText_(s.projectName));
      if (s.notes) {
        lines.push('- **Notes:** ' + escapeMarkdownText_(s.notes));
      }
      if (s.activities.length === 0) {
        lines.push('- **Activities:** _None logged during this session._');
      } else {
        lines.push('- **Activities:**');
        s.activities.forEach(function (a) {
          lines.push('  - `[' + a.localTime.slice(0, 5) + ']` (' + a.channel + ', ' + escapeMarkdownText_(a.projectName) + ') ' + escapeMarkdownText_(a.description));
        });
      }
      lines.push('');
    });
  }

  lines.push('## Unassigned Activities (Outside Any Session)');
  lines.push('');
  if (report.unassignedActivities.length === 0) {
    lines.push('_None._');
  } else {
    report.unassignedActivities.forEach(function (a) {
      lines.push('- `[' + a.localDate + ' ' + a.localTime.slice(0, 5) + ']` (' + a.channel + ', ' + escapeMarkdownText_(a.projectName) + ') ' + escapeMarkdownText_(a.description));
    });
  }
  lines.push('');

  lines.push('## Logged Accomplishments (Verbatim Entries)');
  lines.push('');
  if (report.loggedAccomplishments.length === 0) {
    lines.push('_No activity descriptions logged in this range._');
  } else {
    report.loggedAccomplishments.forEach(function (acc) {
      lines.push('- `[' + acc.time + ']` **' + escapeMarkdownText_(acc.projectName) + ':** ' + escapeMarkdownText_(acc.text));
    });
  }
  lines.push('');

  lines.push('## Data Quality Warnings');
  lines.push('');
  if (report.warnings.length === 0) {
    lines.push('_No data quality warnings detected._');
  } else {
    report.warnings.forEach(function (w) {
      lines.push('- ' + escapeMarkdownText_(w));
    });
  }
  lines.push('');

  lines.push('## Calculated Observations (Inferred From Timestamps Only)');
  lines.push('');
  report.observations.forEach(function (o) {
    lines.push('- ' + escapeMarkdownText_(o));
  });

  return lines.join('\n');
}

/**
 * Generates an RFC-4180 CSV export safe for Excel and Google Sheets.
 */
function buildCsvReport_(report) {
  var headers = [
    'RecordType',
    'Date',
    'StartTime',
    'EndTime',
    'SessionId',
    'Status',
    'Project',
    'DurationSeconds',
    'DisplayDuration',
    'Channel',
    'Description'
  ];
  var rows = [headers.map(escapeCsvCell_).join(',')];

  report.sessions.forEach(function (s) {
    rows.push([
      'SESSION',
      s.startDateLocal,
      s.startTimeLocal,
      s.endTimeLocal,
      s.sessionId,
      s.status,
      s.projectName,
      s.durationSeconds,
      s.displayDuration,
      '',
      s.notes || ''
    ].map(escapeCsvCell_).join(','));

    s.activities.forEach(function (a) {
      rows.push([
        'ACTIVITY',
        a.localDate,
        a.localTime,
        '',
        s.sessionId,
        s.status,
        a.projectName,
        '',
        '',
        a.channel,
        a.description
      ].map(escapeCsvCell_).join(','));
    });
  });

  report.unassignedActivities.forEach(function (a) {
    rows.push([
      'UNASSIGNED_ACTIVITY',
      a.localDate,
      a.localTime,
      '',
      '',
      'UNASSIGNED',
      a.projectName,
      '',
      '',
      a.channel,
      a.description
    ].map(escapeCsvCell_).join(','));
  });

  return rows.join('\n');
}

function buildJsonReport_(report) {
  return JSON.stringify(report, null, 2);
}

function buildTableCsv_(tableName) {
  var headers = SHEET_HEADERS[tableName];
  if (!headers) throw new Error('Invalid table name.');
  var rows = readTable_(tableName);
  var out = [headers.map(escapeCsvCell_).join(',')];
  rows.forEach(function (r) {
    out.push(headers.map(function (h) { return escapeCsvCell_(r[h]); }).join(','));
  });
  return out.join('\n');
}

function buildFullBackupJson_() {
  ensureSchema_();
  return JSON.stringify({
    app: APP_CONFIG.APP_NAME,
    schemaVersion: APP_CONFIG.SCHEMA_VERSION,
    exportedAt: nowIso_(),
    note: 'Contains non-secret database tabs only. Secrets in Script Properties are never exported.',
    tables: {
      Events: readTable_(SHEET_NAMES.EVENTS).map(stripInternalRow_),
      Sessions: readTable_(SHEET_NAMES.SESSIONS).map(stripInternalRow_),
      Projects: readTable_(SHEET_NAMES.PROJECTS).map(stripInternalRow_),
      Settings: readTable_(SHEET_NAMES.SETTINGS).map(stripInternalRow_)
    }
  }, null, 2);
}

function stripInternalRow_(row) {
  var copy = {};
  Object.keys(row).forEach(function (k) {
    if (k !== '_rowIndex') copy[k] = row[k];
  });
  return copy;
}

// ----------------------------------------------------------------------------
// 8. TELEGRAM BOT WEBHOOK (doPost)
// ----------------------------------------------------------------------------

function getAllowedTelegramUserIds_() {
  var raw = String(getProp_(PROP_KEYS.TELEGRAM_ALLOWED_USER_IDS) || '').trim();
  if (!raw) return [];
  return raw.split(/[\s,;]+/).map(function (id) {
    return id.trim();
  }).filter(function (id) {
    return /^\d+$/.test(id);
  });
}

function sendTelegramReply_(chatId, text, optReplyMarkup) {
  var token = getProp_(PROP_KEYS.TELEGRAM_BOT_TOKEN);
  if (!token || !chatId) return { ok: false, skipped: true };
  var url = 'https://api.telegram.org/bot' + token + '/sendMessage';
  var payload = {
    chat_id: String(chatId),
    text: String(text || '').slice(0, 4000)
  };
  if (optReplyMarkup) {
    payload.reply_markup = optReplyMarkup;
  }
  try {
    var resp = UrlFetchApp.fetch(url, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    });
    var code = resp.getResponseCode();
    if (code < 200 || code >= 300) {
      var errBody = safeJsonParse_(resp.getContentText(), {});
      console.error('Telegram sendMessage HTTP ' + code + ': ' + redactSecrets_(errBody.description || 'Unknown error'));
    }
    return { ok: code >= 200 && code < 300, statusCode: code };
  } catch (err) {
    console.error('Telegram send failed:', redactSecrets_(err.message));
    return { ok: false, error: redactSecrets_(err.message) };
  }
}

function answerTelegramCallback_(callbackQueryId, text) {
  var token = getProp_(PROP_KEYS.TELEGRAM_BOT_TOKEN);
  if (!token || !callbackQueryId) return;
  try {
    UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/answerCallbackQuery', {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({ callback_query_id: String(callbackQueryId), text: String(text || '').slice(0, 180) }),
      muteHttpExceptions: true
    });
  } catch (err) {
    console.error('Telegram answerCallbackQuery failed:', redactSecrets_(err.message));
  }
}

function buildProjectInlineKeyboard_(projectItems) {
  if (!projectItems || projectItems.length === 0) return null;
  var rows = [];
  for (var i = 0; i < projectItems.length; i += 2) {
    var row = [{ text: projectItems[i].name, callback_data: 'setproj:' + projectItems[i].projectId }];
    if (i + 1 < projectItems.length) {
      row.push({ text: projectItems[i + 1].name, callback_data: 'setproj:' + projectItems[i + 1].projectId });
    }
    rows.push(row);
  }
  rows.push([{ text: 'Keep Unassigned', callback_data: 'setproj:__UNASSIGNED__' }]);
  return { inline_keyboard: rows };
}

function textOkResponse_(body) {
  return ContentService.createTextOutput(body || 'OK').setMimeType(ContentService.MimeType.TEXT);
}

/**
 * Core Telegram webhook processor (separated so unit tests can invoke directly).
 */
function handleTelegramWebhook_(e) {
  // 1) Validate high-entropy secret passed as query parameter ?secret=...
  //    (Apps Script doPost does NOT expose HTTP headers like X-Telegram-Bot-Api-Secret-Token)
  var expectedSecret = getProp_(PROP_KEYS.TELEGRAM_WEBHOOK_SECRET);
  var providedSecret = (e && e.parameter && e.parameter.secret) ? String(e.parameter.secret) : '';
  if (!expectedSecret || expectedSecret.length < 16 || !constantTimeEquals_(providedSecret, expectedSecret)) {
    return { ok: false, status: 'REJECTED_SECRET', replySent: false };
  }

  // 2) Parse JSON update safely
  var rawBody = (e && e.postData && e.postData.contents) ? String(e.postData.contents) : '';
  var update = safeJsonParse_(rawBody, null);
  if (!update || typeof update !== 'object') {
    return { ok: false, status: 'INVALID_JSON', replySent: false };
  }

  var updateId = update.update_id !== undefined && update.update_id !== null ? String(update.update_id) : '';
  var allowedIds = getAllowedTelegramUserIds_();

  // 2B) Handle Telegram Inline Keyboard taps (e.g., choosing project after /workstart)
  if (update.callback_query && update.callback_query.from) {
    var cb = update.callback_query;
    var cbSenderId = String(cb.from.id || '');
    var cbChatId = cb.message && cb.message.chat && cb.message.chat.id !== undefined ? String(cb.message.chat.id) : '';
    if (allowedIds.length === 0 || allowedIds.indexOf(cbSenderId) === -1) {
      answerTelegramCallback_(cb.id, 'Unauthorized user.');
      return { ok: false, status: 'UNAUTHORIZED_USER', senderId: cbSenderId, replySent: false };
    }
    var cbCache = getCache_();
    var cbKey = updateId ? ('tg_upd_' + updateId) : '';
    if (cbKey && cbCache && cbCache.get(cbKey)) {
      answerTelegramCallback_(cb.id, 'Already updated.');
      return { ok: true, status: 'DUPLICATE_CACHED', replySent: false };
    }
    var cbData = String(cb.data || '');
    if (cbData.indexOf('setproj:') === 0) {
      var chosenPid = cbData.slice('setproj:'.length);
      if (chosenPid === '__UNASSIGNED__') {
        answerTelegramCallback_(cb.id, 'Keeping session unassigned.');
        if (cbKey && cbCache) { try { cbCache.put(cbKey, '1', 21600); } catch (e) {} }
        if (cbChatId) sendTelegramReply_(cbChatId, 'Okay — keeping this session unassigned. Send updates anytime.');
        return { ok: true, status: 'PROCESSED_CALLBACK', replySent: Boolean(cbChatId) };
      }
      var cbProjects = readTable_(SHEET_NAMES.PROJECTS);
      var cbProj = cbProjects.filter(function (p) { return String(p.ProjectId) === chosenPid; })[0];
      if (!cbProj) {
        answerTelegramCallback_(cb.id, 'Project not found.');
        return { ok: false, status: 'INVALID_CALLBACK_PROJECT', replySent: false };
      }
      var cbRes = processMessage_('/project ' + cbProj.Name, 'telegram', {
        externalId: updateId ? ('tg:' + updateId) : '',
        actor: 'tg:' + cbSenderId,
        meta: { telegramUpdateId: updateId, telegramUserId: cbSenderId, via: 'inline_keyboard' }
      });
      if (cbKey && cbCache) { try { cbCache.put(cbKey, '1', 21600); } catch (e) {} }
      answerTelegramCallback_(cb.id, 'Project: ' + cbProj.Name);
      if (cbChatId && cbRes.reply) sendTelegramReply_(cbChatId, cbRes.reply);
      return { ok: true, status: 'PROCESSED_CALLBACK', result: cbRes, replySent: Boolean(cbChatId && cbRes.reply) };
    }
    answerTelegramCallback_(cb.id, 'Unsupported action.');
    return { ok: true, status: 'IGNORED_CALLBACK', replySent: false };
  }

  var message = update.message || update.edited_message || null;
  if (!message || !message.from) {
    return { ok: true, status: 'IGNORED_NON_MESSAGE', replySent: false };
  }

  var senderId = String(message.from.id || '');
  var chatId = message.chat && message.chat.id !== undefined ? String(message.chat.id) : '';

  // 3) Enforce strict numeric Telegram user ID allowlist
  if (allowedIds.length === 0 || allowedIds.indexOf(senderId) === -1) {
    try {
      withScriptLock_(function () {
        ensureSchema_();
        var settings = getSettingsMap_();
        appendEvent_({
          dateObj: nowDate_(),
          timeZone: settings.TIMEZONE,
          channel: 'telegram',
          originalMessage: '[REDACTED — unauthorized Telegram sender]',
          parsedEventType: EVENT_TYPES.UNAUTHORIZED_TELEGRAM,
          sessionId: '',
          projectId: '',
          processingStatus: PROCESSING_STATUS.REJECTED,
          externalId: updateId ? ('tg:' + updateId) : '',
          metadata: { senderId: senderId, chatType: (message.chat && message.chat.type) || '' }
        });
      });
    } catch (err) {
      console.error('Audit log error for unauthorized TG user:', redactSecrets_(err.message));
    }
    // Never disclose logs or internal state to unauthorized users
    if (chatId) {
      sendTelegramReply_(chatId, 'Unauthorized user. This bot is private.');
    }
    return { ok: false, status: 'UNAUTHORIZED_USER', senderId: senderId, replySent: Boolean(chatId) };
  }

  // 4) Fast CacheService idempotency pre-check (permanent check happens in processMessage_)
  var cache = getCache_();
  var cacheKey = updateId ? ('tg_upd_' + updateId) : '';
  if (cacheKey && cache) {
    try {
      if (cache.get(cacheKey)) {
        return { ok: true, status: 'DUPLICATE_CACHED', replySent: false };
      }
    } catch (err) {}
  }

  // 5) Handle non-text Telegram messages gracefully
  if (typeof message.text !== 'string' || !message.text.trim()) {
    var nonTextReply = 'Only text messages are supported right now. Send /help to see available commands.';
    if (chatId) sendTelegramReply_(chatId, nonTextReply);
    return { ok: true, status: 'NON_TEXT_MESSAGE', replySent: Boolean(chatId) };
  }

  // 6) Process through the EXACT same backend pipeline as the web dashboard
  var result = processMessage_(message.text, 'telegram', {
    externalId: updateId ? ('tg:' + updateId) : '',
    actor: 'tg:' + senderId,
    meta: { telegramUpdateId: updateId, telegramUserId: senderId }
  });

  if (cacheKey && cache) {
    try { cache.put(cacheKey, '1', 21600); } catch (err) {}
  }

  if (result.duplicate) {
    return { ok: true, status: 'DUPLICATE_PERSISTED', replySent: false };
  }

  if (chatId && result.reply) {
    var kb = (result.needsProjectPrompt && result.inlineProjects && result.inlineProjects.length > 0)
      ? buildProjectInlineKeyboard_(result.inlineProjects)
      : null;
    sendTelegramReply_(chatId, result.reply, kb);
  }
  return { ok: true, status: 'PROCESSED', result: result, replySent: Boolean(chatId && result.reply) };
}

function doPost(e) {
  try {
    var outcome = handleTelegramWebhook_(e);
    console.log('Telegram webhook handled:', outcome && outcome.status ? outcome.status : 'UNKNOWN', 'replySent=' + Boolean(outcome && outcome.replySent));
  } catch (err) {
    console.error('doPost error:', redactSecrets_(err && err.message ? err.message : String(err)));
  }
  // IMPORTANT: Return nothing (undefined) instead of ContentService.createTextOutput()!
  // Returning ContentService causes Google Apps Script to respond with HTTP 302 Found
  // to script.googleusercontent.com, which Telegram webhooks reject (302 Found error).
  // Returning nothing lets Apps Script reply cleanly with HTTP 200 OK.
  return;
}

// ----------------------------------------------------------------------------
// 9. WEB APP SERVING & AUTHENTICATED DASHBOARD API
// ----------------------------------------------------------------------------

function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

function doGet() {
  var template = HtmlService.createTemplateFromFile('Index');
  template.appName = APP_CONFIG.APP_NAME;
  return template.evaluate()
    .setTitle(APP_CONFIG.APP_NAME)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

function buildDashboardStateData_() {
    ensureSchema_();
    var nowD = nowDate_();
    var settings = getSettingsMap_();
    var tz = settings.TIMEZONE || APP_CONFIG.DEFAULT_TIMEZONE;
    var today = getLocalParts_(nowD, tz).date;

    var projects = readTable_(SHEET_NAMES.PROJECTS);
    var sessions = readTable_(SHEET_NAMES.SESSIONS);
    // Re-read inside lock before flagging to prevent duplicate SYSTEM_REVIEW_FLAG events
    var anyOpen = sessions.some(function (s) { return s.Status === SESSION_STATUS.OPEN; });
    if (anyOpen) {
      withScriptLock_(function () {
        sessions = readTable_(SHEET_NAMES.SESSIONS);
        checkAndFlagStaleSessions_(nowD, settings, sessions);
      });
    }

    var events = readTable_(SHEET_NAMES.EVENTS);
    var eventOverrides = buildEffectiveEventProjectMap_(events);
    var projIdx = getProjectsIndex_(projects);
    var active = findActiveSession_(sessions);

    var completedTodayCount = 0;
    var completedTodaySeconds = 0;
    var openCount = 0;
    var needsReviewSessions = [];

    sessions.forEach(function (s) {
      if (s.Status === SESSION_STATUS.CLOSED && s.StartTimestamp) {
        if (getLocalParts_(s.StartTimestamp, tz).date === today) {
          completedTodayCount += 1;
          completedTodaySeconds += Number(s.DurationSeconds) || 0;
        }
      } else if (s.Status === SESSION_STATUS.OPEN) {
        openCount += 1;
      } else if (s.Status === SESSION_STATUS.NEEDS_REVIEW) {
        openCount += 1;
        var sLocal = getLocalParts_(s.StartTimestamp, tz);
        needsReviewSessions.push({
          sessionId: s.SessionId,
          startTimestamp: s.StartTimestamp,
          startDisplay: sLocal.display,
          projectId: s.ProjectId || '',
          projectName: (s.ProjectId && projIdx.byId[s.ProjectId]) ? projIdx.byId[s.ProjectId].Name : 'Unassigned',
          elapsedSeconds: computeDurationSeconds_(s.StartTimestamp, nowD.toISOString())
        });
      }
    });

    // Recent timeline events (latest 60, newest first — fast payload for phone & laptop)
    var timeline = events.slice().reverse().slice(0, 60).map(function (ev) {
      var local = getLocalParts_(ev.Timestamp, tz);
      var ov = eventOverrides[String(ev.EventId)];
      var effPid = ov ? ov.projectId : (ev.ProjectId || '');
      return {
        eventId: ev.EventId,
        timestamp: formatIsoSafe_(ev.Timestamp),
        localDate: local.date,
        localTime: local.time,
        channel: ev.Channel,
        originalMessage: String(ev.OriginalMessage || ''),
        parsedEventType: ev.ParsedEventType,
        sessionId: ev.SessionId || '',
        projectId: effPid,
        projectName: effPid && projIdx.byId[effPid] ? projIdx.byId[effPid].Name : '',
        processingStatus: ev.ProcessingStatus,
        projectCorrected: Boolean(ov)
      };
    });

    var activeDto = null;
    if (active) {
      var actStartLocal = getLocalParts_(active.StartTimestamp, tz);
      activeDto = {
        sessionId: active.SessionId,
        startTimestamp: formatIsoSafe_(active.StartTimestamp),
        startDateLocal: actStartLocal.date,
        startTimeLocal: actStartLocal.time,
        startDisplay: actStartLocal.display,
        elapsedSeconds: computeDurationSeconds_(active.StartTimestamp, nowD.toISOString()),
        status: active.Status,
        projectId: active.ProjectId || '',
        projectName: (active.ProjectId && projIdx.byId[active.ProjectId]) ? projIdx.byId[active.ProjectId].Name : 'Unassigned',
        notes: active.Notes || ''
      };
    }

    // Project stats (all-time completed hours + activity count)
    var projHours = {};
    var projActs = {};
    sessions.forEach(function (s) {
      if (s.Status === SESSION_STATUS.CLOSED && s.ProjectId) {
        projHours[s.ProjectId] = (projHours[s.ProjectId] || 0) + (Number(s.DurationSeconds) || 0);
      }
    });
    events.forEach(function (ev) {
      if (ev.ParsedEventType !== EVENT_TYPES.ACTIVITY) return;
      var ov = eventOverrides[String(ev.EventId)];
      var effPid = ov ? ov.projectId : (ev.ProjectId || '');
      if (effPid) projActs[effPid] = (projActs[effPid] || 0) + 1;
    });

    var projectDtos = projects.map(function (p) {
      var secs = projHours[p.ProjectId] || 0;
      return {
        projectId: p.ProjectId,
        name: p.Name,
        description: p.Description || '',
        status: p.Status || PROJECT_STATUS.ACTIVE,
        totalSeconds: secs,
        displayDuration: formatDuration_(secs),
        activityCount: projActs[p.ProjectId] || 0,
        createdAt: formatIsoSafe_(p.CreatedAt),
        updatedAt: formatIsoSafe_(p.UpdatedAt)
      };
    }).sort(function (a, b) {
      if (a.status !== b.status) return a.status === PROJECT_STATUS.ACTIVE ? -1 : 1;
      return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1;
    });

    return {
      ok: true,
      serverNow: nowD.toISOString(),
      todayLocal: today,
      timezone: tz,
      settings: settings,
      todayStats: {
        totalSeconds: completedTodaySeconds,
        displayTotal: formatDuration_(completedTodaySeconds),
        completedSessions: completedTodayCount,
        openSessions: openCount
      },
      activeSession: activeDto,
      needsReviewSessions: needsReviewSessions,
      projects: projectDtos,
      timeline: timeline
    };
}

function getDashboardState(authToken) {
  try {
    requireAuth_(authToken);
    return buildDashboardStateData_();
  } catch (err) {
    return handleApiError_(err);
  }
}

function submitMessage(authToken, messageText) {
  try {
    requireAuth_(authToken);
    var res = processMessage_(messageText, 'web', { actor: 'web:owner' });
    if (res && res.ok) res.dashboard = buildDashboardStateData_();
    return res;
  } catch (err) {
    return handleApiError_(err);
  }
}

function startSession(authToken, projectId, newProjectName) {
  try {
    requireAuth_(authToken);
    var cleanNewName = normalizeProjectDisplayName_(newProjectName || '');
    var cmd = cleanNewName ? ('/workstart ' + cleanNewName) : '/workstart';
    var res = processMessage_(cmd, 'web', {
      actor: 'web:owner',
      projectId: (!cleanNewName && projectId) ? String(projectId).trim() : ''
    });
    if (res && res.ok) res.dashboard = buildDashboardStateData_();
    return res;
  } catch (err) {
    return handleApiError_(err);
  }
}

function endSession(authToken, notes) {
  try {
    requireAuth_(authToken);
    var res = processMessage_('/end', 'web', {
      actor: 'web:owner',
      notes: sanitizeText_(notes || '', APP_CONFIG.MAX_NOTE_LENGTH)
    });
    if (res && res.ok) res.dashboard = buildDashboardStateData_();
    return res;
  } catch (err) {
    return handleApiError_(err);
  }
}

function getSessionsList(authToken, options) {
  try {
    requireAuth_(authToken);
    ensureSchema_();
    var settings = getSettingsMap_();
    var tz = settings.TIMEZONE || APP_CONFIG.DEFAULT_TIMEZONE;
    var nowD = nowDate_();
    var opts = options || {};
    var statusFilter = String(opts.status || 'ALL').toUpperCase();
    var limit = Math.min(200, Math.max(10, parseInt(opts.limit, 10) || 100));

    var projects = readTable_(SHEET_NAMES.PROJECTS);
    var projIdx = getProjectsIndex_(projects);
    var sessions = readTable_(SHEET_NAMES.SESSIONS).slice().sort(function (a, b) {
      return String(a.StartTimestamp) < String(b.StartTimestamp) ? 1 : -1;
    });

    if (statusFilter !== 'ALL') {
      sessions = sessions.filter(function (s) { return s.Status === statusFilter; });
    }

    var list = sessions.slice(0, limit).map(function (s) {
      var st = getLocalParts_(s.StartTimestamp, tz);
      var en = s.EndTimestamp ? getLocalParts_(s.EndTimestamp, tz) : null;
      var elapsed = s.Status !== SESSION_STATUS.CLOSED
        ? computeDurationSeconds_(s.StartTimestamp, nowD.toISOString())
        : Number(s.DurationSeconds) || 0;
      var corr = safeJsonParse_(s.CorrectionHistory, []);
      return {
        sessionId: s.SessionId,
        startTimestamp: formatIsoSafe_(s.StartTimestamp),
        endTimestamp: formatIsoSafe_(s.EndTimestamp),
        startDateLocal: st.date,
        startTimeLocal: st.shortTime,
        endDateLocal: en ? en.date : '',
        endTimeLocal: en ? en.shortTime : '',
        durationSeconds: elapsed,
        displayDuration: s.Status === SESSION_STATUS.CLOSED ? formatDuration_(s.DurationSeconds) : ('OPEN (' + formatDuration_(elapsed) + ')'),
        status: s.Status,
        projectId: s.ProjectId || '',
        projectName: (s.ProjectId && projIdx.byId[s.ProjectId]) ? projIdx.byId[s.ProjectId].Name : 'Unassigned',
        notes: s.Notes || '',
        corrections: Array.isArray(corr) ? corr : []
      };
    });

    return { ok: true, timezone: tz, sessions: list };
  } catch (err) {
    return handleApiError_(err);
  }
}

function saveSessionCorrection(authToken, payload) {
  try {
    requireAuth_(authToken);
    var updated = correctSessionInternal_(payload || {}, 'web:owner', 'web');
    return { ok: true, session: updated, dashboard: buildDashboardStateData_() };
  } catch (err) {
    return handleApiError_(err);
  }
}

function addManualSession(authToken, payload) {
  try {
    requireAuth_(authToken);
    var created = addManualSessionInternal_(payload || {}, 'web:owner', 'web');
    return { ok: true, session: created, dashboard: buildDashboardStateData_() };
  } catch (err) {
    return handleApiError_(err);
  }
}

function updateActivityProject(authToken, payload) {
  try {
    requireAuth_(authToken);
    var ev = correctEventProjectInternal_(payload || {}, 'web:owner', 'web');
    return { ok: true, event: ev, dashboard: buildDashboardStateData_() };
  } catch (err) {
    return handleApiError_(err);
  }
}

function createProject(authToken, payload) {
  try {
    requireAuth_(authToken);
    var result = withScriptLock_(function () {
      ensureSchema_();
      var p = payload || {};
      var res = findOrCreateProject_(p.name, p.description || '', nowDate_());
      if (!res.created) {
        return {
          ok: false,
          code: 'DUPLICATE_PROJECT',
          error: 'A project named "' + res.project.Name + '" already exists (case/whitespace insensitive).'
        };
      }
      return { ok: true, project: res.project };
    });
    if (result && result.ok) result.dashboard = buildDashboardStateData_();
    return result;
  } catch (err) {
    return handleApiError_(err);
  }
}

function renameProject(authToken, payload) {
  try {
    requireAuth_(authToken);
    var result = withScriptLock_(function () {
      ensureSchema_();
      var p = payload || {};
      var projectId = String(p.projectId || '').trim();
      var newName = normalizeProjectDisplayName_(p.name);
      if (!projectId) throw new Error('projectId is required.');
      if (!newName) throw new Error('New project name cannot be empty.');
      if (newName.length > APP_CONFIG.MAX_PROJECT_NAME_LENGTH) {
        throw new Error('Project name must be ' + APP_CONFIG.MAX_PROJECT_NAME_LENGTH + ' characters or fewer.');
      }

      var newKey = normalizeProjectKey_(newName);
      var projects = readTable_(SHEET_NAMES.PROJECTS);
      var target = null;
      for (var i = 0; i < projects.length; i++) {
        if (String(projects[i].ProjectId) === projectId) {
          target = projects[i];
        } else if (String(projects[i].NormalizedName || normalizeProjectKey_(projects[i].Name)) === newKey) {
          return {
            ok: false,
            code: 'DUPLICATE_PROJECT',
            error: 'Another project already uses the name "' + projects[i].Name + '".'
          };
        }
      }
      if (!target) throw new Error('Project not found.');

      var desc = p.description !== undefined ? sanitizeText_(p.description, APP_CONFIG.MAX_NOTE_LENGTH) : (target.Description || '');
      var ts = nowIso_();
      updateRowById_(SHEET_NAMES.PROJECTS, 'ProjectId', projectId, {
        Name: newName,
        NormalizedName: newKey,
        Description: desc,
        UpdatedAt: ts
      });
      return {
        ok: true,
        project: { ProjectId: projectId, Name: newName, NormalizedName: newKey, Description: desc, Status: target.Status, UpdatedAt: ts }
      };
    });
    if (result && result.ok) result.dashboard = buildDashboardStateData_();
    return result;
  } catch (err) {
    return handleApiError_(err);
  }
}

function setProjectStatus(authToken, payload) {
  try {
    requireAuth_(authToken);
    var result = withScriptLock_(function () {
      ensureSchema_();
      var p = payload || {};
      var projectId = String(p.projectId || '').trim();
      var status = String(p.status || '').toUpperCase();
      if (status !== PROJECT_STATUS.ACTIVE && status !== PROJECT_STATUS.ARCHIVED) {
        throw new Error('Invalid project status.');
      }
      var ok = updateRowById_(SHEET_NAMES.PROJECTS, 'ProjectId', projectId, {
        Status: status,
        UpdatedAt: nowIso_()
      });
      if (!ok) throw new Error('Project not found.');
      return { ok: true };
    });
    if (result && result.ok) result.dashboard = buildDashboardStateData_();
    return result;
  } catch (err) {
    return handleApiError_(err);
  }
}

function getReport(authToken, params) {
  try {
    requireAuth_(authToken);
    var report = buildReportData_(params || {});
    return {
      ok: true,
      report: report,
      markdown: buildMarkdownReport_(report),
      csv: buildCsvReport_(report),
      json: buildJsonReport_(report)
    };
  } catch (err) {
    return handleApiError_(err);
  }
}

function getSettings(authToken) {
  try {
    requireAuth_(authToken);
    ensureSchema_();
    var settings = getSettingsMap_();
    return {
      ok: true,
      settings: settings,
      diagnostics: getNonSecretDiagnostics_()
    };
  } catch (err) {
    return handleApiError_(err);
  }
}

function saveSettings(authToken, payload) {
  try {
    requireAuth_(authToken);
    return withScriptLock_(function () {
      ensureSchema_();
      var p = payload || {};
      if (p.TIMEZONE !== undefined) {
        var tz = String(p.TIMEZONE).trim();
        if (!isValidTimeZone_(tz)) {
          throw new Error('Invalid IANA timezone: ' + tz + ' (example: Asia/Kolkata, UTC, America/New_York).');
        }
        upsertSetting_('TIMEZONE', tz, 'IANA timezone used for dates, reports, and overnight detection');
      }
      if (p.LONG_SESSION_THRESHOLD_HOURS !== undefined) {
        var hrs = parseFloat(p.LONG_SESSION_THRESHOLD_HOURS);
        if (isNaN(hrs) || hrs < 1 || hrs > 168) {
          throw new Error('Long session threshold must be between 1 and 168 hours.');
        }
        upsertSetting_('LONG_SESSION_THRESHOLD_HOURS', String(hrs), 'Open sessions lasting at least this many hours are flagged NEEDS_REVIEW');
      }
      if (p.OVERNIGHT_REVIEW_ENABLED !== undefined) {
        upsertSetting_('OVERNIGHT_REVIEW_ENABLED', p.OVERNIGHT_REVIEW_ENABLED ? 'true' : 'false', 'Flag open sessions that started on a previous calendar date');
      }
      if (p.DEFAULT_PROJECT_ID !== undefined) {
        var pid = String(p.DEFAULT_PROJECT_ID || '').trim();
        if (pid) {
          var projects = readTable_(SHEET_NAMES.PROJECTS);
          var exists = projects.some(function (pr) { return String(pr.ProjectId) === pid; });
          if (!exists) throw new Error('Selected default project does not exist.');
        }
        upsertSetting_('DEFAULT_PROJECT_ID', pid, 'Optional ProjectId applied when starting a session without picking a project');
      }
      if (p.APP_NAME !== undefined) {
        var name = sanitizeText_(p.APP_NAME, 60).trim() || APP_CONFIG.APP_NAME;
        upsertSetting_('APP_NAME', name, 'Display title shown in the dashboard and reports');
      }
      return { ok: true, settings: getSettingsMap_() };
    });
  } catch (err) {
    return handleApiError_(err);
  }
}

function exportBackup(authToken, kind) {
  try {
    requireAuth_(authToken);
    ensureSchema_();
    var k = String(kind || 'json').toLowerCase();
    var stamp = formatDateInTz_(nowDate_(), getSettingsMap_().TIMEZONE, 'yyyy-MM-dd');
    if (k === 'json') {
      return { ok: true, filename: 'personal-work-logger-backup-' + stamp + '.json', mimeType: 'application/json', content: buildFullBackupJson_() };
    }
    if (k === 'events_csv') {
      return { ok: true, filename: 'events-' + stamp + '.csv', mimeType: 'text/csv', content: buildTableCsv_(SHEET_NAMES.EVENTS) };
    }
    if (k === 'sessions_csv') {
      return { ok: true, filename: 'sessions-' + stamp + '.csv', mimeType: 'text/csv', content: buildTableCsv_(SHEET_NAMES.SESSIONS) };
    }
    if (k === 'projects_csv') {
      return { ok: true, filename: 'projects-' + stamp + '.csv', mimeType: 'text/csv', content: buildTableCsv_(SHEET_NAMES.PROJECTS) };
    }
    throw new Error('Unknown export kind: ' + k);
  } catch (err) {
    return handleApiError_(err);
  }
}

/**
 * Returns boolean configuration status ONLY — NEVER reveals any secret values!
 */
function getNonSecretDiagnostics_() {
  var allowed = getAllowedTelegramUserIds_();
  return {
    spreadsheetConfigured: Boolean(getProp_(PROP_KEYS.SPREADSHEET_ID)),
    passphraseConfigured: Boolean(getProp_(PROP_KEYS.APP_PASSPHRASE_HASH)),
    telegramTokenConfigured: Boolean(getProp_(PROP_KEYS.TELEGRAM_BOT_TOKEN)),
    telegramWebhookSecretConfigured: Boolean(getProp_(PROP_KEYS.TELEGRAM_WEBHOOK_SECRET)),
    telegramAllowlistCount: allowed.length,
    webAppUrlConfigured: Boolean(getProp_(PROP_KEYS.WEB_APP_URL)),
    sessionTtlMinutes: Math.round(getSessionTtlMs_() / 60000)
  };
}

function getDiagnostics(authToken) {
  try {
    requireAuth_(authToken);
    return { ok: true, diagnostics: getNonSecretDiagnostics_() };
  } catch (err) {
    return handleApiError_(err);
  }
}

// ----------------------------------------------------------------------------
// 10. BEGINNER-FRIENDLY ONE-TIME SETUP HELPERS (Run from Apps Script Editor)
// ----------------------------------------------------------------------------

/**
 * Step 1: Ensures the database Google Sheet and all 4 tabs exist.
 * If SPREADSHEET_ID is not yet set in Script Properties, creates a brand-new
 * private Google Sheet inside your Drive and saves its ID automatically.
 */
function setupDatabase() {
  invalidateSchemaCache_();
  var existingId = getProp_(PROP_KEYS.SPREADSHEET_ID);
  if (!existingId) {
    var ss = SpreadsheetApp.create('Personal Work Logger DB');
    setProp_(PROP_KEYS.SPREADSHEET_ID, ss.getId());
    Logger.log('Created private Google Sheet: ' + ss.getName());
    Logger.log('Sheet URL (keep private): ' + ss.getUrl());
  }
  ensureSchema_();
  Logger.log('Database setup complete. Tabs verified: Events, Sessions, Projects, Settings.');
}

/**
 * Step 2: Sets or rotates your dashboard passphrase safely.
 * Before running: add a temporary Script Property named INITIAL_PASSPHRASE.
 * This function hashes it with salt + iterations, saves APP_PASSPHRASE_HASH,
 * and IMMEDIATELY deletes INITIAL_PASSPHRASE so no plaintext remains.
 */
function setAppPassphrase() {
  var raw = getProp_(PROP_KEYS.INITIAL_PASSPHRASE);
  if (!raw || raw.length < APP_CONFIG.MIN_PASSPHRASE_LENGTH) {
    throw new Error(
      'Please add a Script Property named INITIAL_PASSPHRASE with at least ' +
      APP_CONFIG.MIN_PASSPHRASE_LENGTH + ' characters, then run setAppPassphrase() again.'
    );
  }
  var hashed = hashPassphrase_(raw);
  setProp_(PROP_KEYS.APP_PASSPHRASE_HASH, hashed);
  deleteProp_(PROP_KEYS.INITIAL_PASSPHRASE);
  // Invalidate existing dashboard sessions whenever passphrase changes
  var state = getAuthState_();
  state.sessions = [];
  saveAuthState_(state);
  Logger.log('Passphrase hash saved and INITIAL_PASSPHRASE deleted. Existing dashboard sessions revoked.');
}

/**
 * Step 3: Generates a strong random 64-character webhook secret and saves it
 * into TELEGRAM_WEBHOOK_SECRET (never printed into logs).
 */
function generateWebhookSecret() {
  var secret = generateHighEntropyToken_();
  setProp_(PROP_KEYS.TELEGRAM_WEBHOOK_SECRET, secret);
  Logger.log('High-entropy TELEGRAM_WEBHOOK_SECRET generated and saved in Script Properties.');
}

/**
 * Step 4: Registers your Telegram webhook automatically using Script Properties:
 *   WEB_APP_URL, TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET
 */
function registerTelegramWebhook() {
  var webAppUrl = String(getProp_(PROP_KEYS.WEB_APP_URL) || '').trim();
  var token = String(getProp_(PROP_KEYS.TELEGRAM_BOT_TOKEN) || '').trim();
  var secret = String(getProp_(PROP_KEYS.TELEGRAM_WEBHOOK_SECRET) || '').trim();

  if (!webAppUrl || !/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/i.test(webAppUrl)) {
    throw new Error('Set WEB_APP_URL in Script Properties to your deployed https://script.google.com/macros/s/.../exec URL.');
  }
  if (!token) {
    throw new Error('Set TELEGRAM_BOT_TOKEN in Script Properties first.');
  }
  if (!secret || secret.length < 16) {
    throw new Error('Run generateWebhookSecret() first to create TELEGRAM_WEBHOOK_SECRET.');
  }

  var webhookUrl = webAppUrl + '?secret=' + encodeURIComponent(secret);
  var apiUrl = 'https://api.telegram.org/bot' + token + '/setWebhook';
  var resp = UrlFetchApp.fetch(apiUrl, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({
      url: webhookUrl,
      allowed_updates: ['message', 'edited_message'],
      drop_pending_updates: false
    }),
    muteHttpExceptions: true
  });
  var body = safeJsonParse_(resp.getContentText(), {});
  Logger.log('Telegram setWebhook HTTP ' + resp.getResponseCode() + ' | ok=' + body.ok + ' | description=' + redactSecrets_(body.description || ''));
}

/**
 * Optional diagnostic: checks webhook health without printing secret URL.
 */
function checkTelegramWebhook() {
  var token = String(getProp_(PROP_KEYS.TELEGRAM_BOT_TOKEN) || '').trim();
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN is not set.');
  var resp = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/getWebhookInfo', { muteHttpExceptions: true });
  var body = safeJsonParse_(resp.getContentText(), {});
  var result = body.result || {};
  Logger.log('Webhook registered: ' + Boolean(result.url));
  Logger.log('Pending updates: ' + (result.pending_update_count || 0));
  Logger.log('Last error message: ' + redactSecrets_(result.last_error_message || 'None'));
}

/**
 * Optional cleanup: removes the Telegram webhook if you ever pause/disconnect it.
 */
function removeTelegramWebhook() {
  var token = String(getProp_(PROP_KEYS.TELEGRAM_BOT_TOKEN) || '').trim();
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN is not set.');
  var resp = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/deleteWebhook', { muteHttpExceptions: true });
  var body = safeJsonParse_(resp.getContentText(), {});
  Logger.log('deleteWebhook ok=' + body.ok);
}

/**
 * Scheduled trigger entry point: checks and flags overnight/long open sessions.
 */
function flagStaleSessions() {
  withScriptLock_(function () {
    ensureSchema_();
    var settings = getSettingsMap_();
    var flagged = checkAndFlagStaleSessions_(nowDate_(), settings);
    Logger.log('Stale session check complete. Flagged: ' + flagged.length);
  });
}

/**
 * Installs a single daily time-driven trigger (around 09:00 local time) to
 * catch forgotten open sessions automatically.
 */
function installDailyReviewTrigger() {
  var existing = ScriptApp.getProjectTriggers();
  existing.forEach(function (t) {
    if (t.getHandlerFunction() === 'flagStaleSessions') {
      ScriptApp.deleteTrigger(t);
    }
  });
  ScriptApp.newTrigger('flagStaleSessions')
    .timeBased()
    .everyDays(1)
    .atHour(9)
    .create();
  Logger.log('Daily stale-session review trigger installed.');
}

// ----------------------------------------------------------------------------
// 11. BUILT-IN REPEATABLE SELF-TESTS (Safe — Uses In-Memory Adapter Only)
// ----------------------------------------------------------------------------

function runSelfTests() {
  var prevAdapter = _TEST_ADAPTER_;
  var results = [];
  function assert_(name, cond, detail) {
    results.push({ name: name, passed: Boolean(cond), detail: cond ? 'OK' : (detail || 'Assertion failed') });
  }

  try {
    var mockNow = new Date('2026-12-30T03:30:00.000Z'); // 2026-12-30 09:00:00 IST
    var cacheMem = {};
    _TEST_ADAPTER_ = {
      skipLock: true,
      now: function () { return mockNow.getTime(); },
      props: {
        SPREADSHEET_ID: 'TEST_SHEET',
        TELEGRAM_WEBHOOK_SECRET: 'test-webhook-secret-1234567890abcdef',
        TELEGRAM_ALLOWED_USER_IDS: '999888777',
        APP_PASSPHRASE_HASH: hashPassphrase_('CorrectHorseBattery99!')
      },
      cache: {
        get: function (k) { return Object.prototype.hasOwnProperty.call(cacheMem, k) ? cacheMem[k] : null; },
        put: function (k, v) { cacheMem[k] = String(v); },
        remove: function (k) { delete cacheMem[k]; }
      },
      store: { Events: [], Sessions: [], Projects: [], Settings: [] }
    };
    ensureSchema_();

    // 1. Start session
    var r1 = processMessage_('Starting work', 'web', {});
    assert_('1. Start session (NL phrase)', r1.ok && r1.session && r1.session.Status === 'OPEN');

    // 2. Multiple activity updates + ambiguous text stays ACTIVITY
    mockNow = new Date('2026-12-30T04:00:00.000Z');
    var r2a = processMessage_('Reviewed API documentation and requirements', 'web', {});
    mockNow = new Date('2026-12-30T04:30:00.000Z');
    var r2b = processMessage_('Almost done for today with drafting schema', 'telegram', { externalId: 'tg:100' });
    assert_('2. Activity updates & ambiguous text', r2a.event.ParsedEventType === 'ACTIVITY' && r2b.event.ParsedEventType === 'ACTIVITY');

    // 5. Prevent duplicate starts
    var rDup = processMessage_('/workstart', 'telegram', { externalId: 'tg:101' });
    assert_('5. Prevent duplicate start', rDup.ignored && rDup.event.ParsedEventType === 'DUPLICATE_START_IGNORED');

    // 7. Assign project (case/whitespace dedup)
    var rProj1 = processMessage_('Project:   Client   Portal  ', 'web', {});
    var rProj2 = processMessage_('/project client portal', 'telegram', { externalId: 'tg:102' });
    assert_('7. Project assignment & deduplication', rProj1.project.ProjectId === rProj2.project.ProjectId && _TEST_ADAPTER_.store.Projects.length === 1);

    mockNow = new Date('2026-12-30T05:00:00.000Z');
    processMessage_('Implemented login validation', 'web', {});

    // 3 & 4. End session & exact duration calculation (03:30Z -> 05:30:15Z = 7215s)
    mockNow = new Date('2026-12-30T05:30:15.000Z');
    var rEnd = processMessage_('Done for today', 'web', {});
    assert_('3. End session', rEnd.ok && rEnd.session.Status === 'CLOSED');
    assert_('4. Exact duration calculation (7215s)', rEnd.session.DurationSeconds === 7215 && rEnd.session.DisplayDuration === '2h 00m 15s', 'Got ' + rEnd.session.DurationSeconds);

    // 6. End without open session
    var rEndNoOpen = processMessage_('End session', 'web', {});
    assert_('6. End without open session', rEndNoOpen.ignored && rEndNoOpen.event.ParsedEventType === 'END_WITHOUT_OPEN_SESSION');

    // Telegram /start must NOT start a session
    var rTgStart = processMessage_('/start', 'telegram', { externalId: 'tg:103' });
    assert_('Telegram /start shows help only', rTgStart.event.ParsedEventType === 'TELEGRAM_START_HELP' && !findActiveSession_(readTable_(SHEET_NAMES.SESSIONS)));

    // 8. Forgotten overnight session marked NEEDS_REVIEW (never silently closed)
    mockNow = new Date('2026-12-30T16:30:00.000Z'); // 2026-12-30 22:00 IST
    var rNight = processMessage_('/workstart', 'web', {});
    mockNow = new Date('2026-12-31T03:30:00.000Z'); // 2026-12-31 09:00 IST
    var flagged = checkAndFlagStaleSessions_(mockNow, getSettingsMap_());
    var nightRow = readTable_(SHEET_NAMES.SESSIONS).filter(function (s) { return s.SessionId === rNight.session.SessionId; })[0];
    assert_('8. Overnight session flagged NEEDS_REVIEW', flagged.length === 1 && nightRow.Status === 'NEEDS_REVIEW' && !nightRow.EndTimestamp);

    // 9. Correct timestamps with audit trail
    var corrected = correctSessionInternal_({
      sessionId: nightRow.SessionId,
      endDate: '2026-12-30',
      endTime: '23:30',
      reason: 'Forgot to press end before sleeping'
    }, 'web:owner', 'web');
    assert_('9. Correct timestamps & audit trail', corrected.Status === 'CLOSED' && corrected.DurationSeconds === 5400 && JSON.parse(corrected.CorrectionHistory).length === 1);

    // 10 & 11. Reports & exports
    var daily = buildReportData_({ type: 'daily', date: '2026-12-30' }, mockNow);
    var weekly = buildReportData_({ type: 'weekly', date: '2026-12-30' }, mockNow);
    var monthly = buildReportData_({ type: 'monthly', month: '2026-12' }, mockNow);
    var projRep = buildReportData_({ type: 'project', startDate: '2026-12-01', endDate: '2026-12-31', projectId: rProj1.project.ProjectId }, mockNow);
    assert_('10. Daily/Weekly/Monthly/Project reports', daily.totals.closedSeconds === 12615 && weekly.startDate === '2026-12-28' && weekly.endDate === '2027-01-03' && monthly.totals.closedSessions === 2 && projRep.totals.closedSessions === 1);

    var md = buildMarkdownReport_(daily);
    var csv = buildCsvReport_(daily);
    var js = buildJsonReport_(daily);
    assert_('11. Markdown/CSV/JSON exports', md.indexOf('Logged Facts') !== -1 && csv.indexOf('SESSION') !== -1 && JSON.parse(js).totals.closedSeconds === 12615);

    // 12 & 13. Telegram idempotency & unauthorized user rejection
    var tgPayload = {
      parameter: { secret: 'test-webhook-secret-1234567890abcdef' },
      postData: { contents: JSON.stringify({ update_id: 555, message: { from: { id: 999888777 }, chat: { id: 999888777 }, text: 'Testing idempotency' } }) }
    };
    var tg1 = handleTelegramWebhook_(tgPayload);
    var tg2 = handleTelegramWebhook_(tgPayload);
    assert_('12. Telegram update_id idempotency', tg1.status === 'PROCESSED' && (tg2.status === 'DUPLICATE_CACHED' || tg2.status === 'DUPLICATE_PERSISTED'));

    var tgUnauth = handleTelegramWebhook_({
      parameter: { secret: 'test-webhook-secret-1234567890abcdef' },
      postData: { contents: JSON.stringify({ update_id: 556, message: { from: { id: 111222333 }, chat: { id: 111222333 }, text: '/status' } }) }
    });
    assert_('13. Reject unauthorized Telegram user', tgUnauth.status === 'UNAUTHORIZED_USER');

    // 14. Reject unauthorized dashboard requests
    var unauthDash = getDashboardState('fake-invalid-token-1234567890');
    assert_('14. Reject unauthorized dashboard request', unauthDash.ok === false && unauthDash.code === 'UNAUTHORIZED');

    // 15. Escape HTML & CSV formula injection
    var escaped = escapeHtml_('<img src=x onerror=alert(1)>');
    var safeCsv = escapeCsvCell_('=CMD|"/C calc"!A0');
    assert_('15. Escape malicious HTML & CSV formula', escaped.indexOf('<img') === -1 && safeCsv.indexOf("'=CMD") !== -1, 'safeCsv=' + safeCsv);

    // 16. Timezone boundary check (2026-12-30 19:00 UTC = 2026-12-31 00:30 IST)
    var istParts = getLocalParts_('2026-12-30T19:00:00.000Z', 'Asia/Kolkata');
    assert_('16. Timezone boundary (UTC -> IST next day)', istParts.date === '2026-12-31' && istParts.shortTime === '00:30');
  } finally {
    _TEST_ADAPTER_ = prevAdapter;
  }

  var passed = results.filter(function (r) { return r.passed; }).length;
  Logger.log('Self-Tests: ' + passed + '/' + results.length + ' passed.');
  results.forEach(function (r) {
    Logger.log((r.passed ? '[PASS] ' : '[FAIL] ') + r.name + (r.passed ? '' : ' — ' + r.detail));
  });
  return { total: results.length, passed: passed, failed: results.length - passed, results: results };
}
