import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SKILL_ROOT = path.resolve(__dirname, '..', '..');
export const TEMPLATES_DIR = path.join(SKILL_ROOT, 'templates');
export const STATE_DIR = process.env.BOSS_SKILL_STATE_DIR
  ? path.resolve(process.env.BOSS_SKILL_STATE_DIR)
  : path.join(SKILL_ROOT, 'state');

export const DB_PATH = path.join(STATE_DIR, 'boss.db');
export const PREFERENCES_PATH = path.join(STATE_DIR, 'preferences.json');
export const PROFILE_PATH = path.join(STATE_DIR, 'profile.json');
export const APPLIED_TXT_PATH = path.join(STATE_DIR, 'applied-job-ids.txt');
export const SKIP_TXT_PATH = path.join(STATE_DIR, 'skip-job-ids.txt');
export const DAILY_STATUS_PATH = path.join(STATE_DIR, 'daily-status.json');
export const LAST_BATCH_PATH = path.join(STATE_DIR, 'last-batch.json');
export const CONFIRMED_BATCH_PATH = path.join(STATE_DIR, 'confirmed-batch.json');
export const INTRO_MESSAGES_PATH = path.join(STATE_DIR, 'intro-messages.json');
export const PENDING_INTROS_PATH = path.join(STATE_DIR, 'pending-intros.json');
export const INTRO_LOG_PATH = path.join(STATE_DIR, 'intro-send-log.json');

export const CITY_CODES = {
  '全国': '100010000',
  '北京': '101010100',
  '上海': '101020100',
  '天津': '101030100',
  '重庆': '101040100',
  '广州': '101280100',
  '深圳': '101280600',
  '杭州': '101210100',
  '成都': '101270100',
  '南京': '101190100',
  '苏州': '101190400',
  '武汉': '101200100',
  '西安': '101110100',
  '长沙': '101250100',
  '厦门': '101230200',
  '合肥': '101220100',
  '郑州': '101180100',
  '青岛': '101120200',
  '大连': '101070200',
  '沈阳': '101070100',
  '宁波': '101210400',
  '无锡': '101190200',
  '珠海': '101280700',
  '佛山': '101280800',
  '东莞': '101281600',
  '福州': '101230100',
  '济南': '101120100'
};

export function resolveCityCode(city, explicitCode = '') {
  if (explicitCode && /^\d{6,12}$/.test(String(explicitCode).trim())) {
    return String(explicitCode).trim();
  }
  const clean = String(city || '').replace(/市$/, '').trim();
  if (!clean) return '';
  const code = CITY_CODES[clean];
  if (!code) {
    throw new Error(
      `Unknown city "${city}". Supported cities: ${Object.keys(CITY_CODES).join(', ')}. ` +
        'For other cities, pass an explicit BOSS city code with --city-code.'
    );
  }
  return code;
}

export function localDateString(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function nowIso() {
  return new Date().toISOString();
}

export function readJsonSafe(filePath, fallback = null) {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').trim();
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

export function readLines(filePath) {
  if (!fs.existsSync(filePath)) return [];
  return fs
    .readFileSync(filePath, 'utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith('#'));
}

export function loadPreferences(prefsPath = PREFERENCES_PATH) {
  const defaults = {
    browser: 'auto',
    city: '',
    city_code: '',
    job_type: '实习',
    title_must_contain: '',
    exclude_masters_only: false,
    enable_intern_flags: true,
    daily_limit: 150,
    safe_daily_limit: 145,
    batch_size: 20,
    roles_per_query: 2,
    max_scrolls_per_query: 3,
    delay_min_ms: 2500,
    delay_max_ms: 5500,
    cooldown_every: 6,
    cooldown_min_ms: 12000,
    cooldown_max_ms: 22000,
    circuit_breaker_threshold: 5,
    max_intro_retries: 3,
    allow_same_company_different_roles: true,
    send_tailored_intro: true,
    target_role_families: [],
    queries: [],
    positive_title_keywords: [],
    negative_title_keywords: [],
    negative_jd_keywords: ['无薪', '培训费', '押金', '保证金'],
    skip_companies: []
  };
  const loaded = readJsonSafe(prefsPath, {});
  const merged = { ...defaults, ...(loaded || {}) };
  try {
    merged.city_code = resolveCityCode(merged.city, merged.city_code);
  } catch {
    merged.city_code = String(merged.city_code || '').trim();
  }
  return merged;
}

export function validatePreferences(prefs) {
  const errors = [];
  const warnings = [];
  if (!prefs || typeof prefs !== 'object') {
    return { valid: false, errors: ['preferences.json is missing or invalid JSON'], warnings };
  }
  if (!String(prefs.city || '').trim()) {
    errors.push('city must be a non-empty string; run init with --city <城市>');
  }
  if (!/^\d{6,12}$/.test(String(prefs.city_code || ''))) {
    errors.push(`city_code "${prefs.city_code}" is invalid; set a valid BOSS city_code or supported Chinese city name`);
  }
  if (!Array.isArray(prefs.queries) || prefs.queries.length === 0) {
    errors.push('queries must be a non-empty array of search terms');
  }
  const daily = Number(prefs.daily_limit);
  const safe = Number(prefs.safe_daily_limit);
  if (!Number.isFinite(daily) || daily <= 0) {
    errors.push('daily_limit must be a positive number');
  }
  if (!Number.isFinite(safe) || safe <= 0 || safe > daily) {
    errors.push('safe_daily_limit must be between 1 and daily_limit');
  }
  const batch = Number(prefs.batch_size);
  if (!Number.isFinite(batch) || batch <= 0 || batch > 50) {
    warnings.push('batch_size is recommended to be between 1 and 50 (15-20 optimal)');
  }
  if (!['auto', 'edge', 'chrome'].includes(String(prefs.browser || 'auto').toLowerCase())) {
    errors.push('browser must be one of: auto, edge, chrome');
  }
  return { valid: errors.length === 0, errors, warnings };
}

export function validateProfile(profile) {
  const errors = [];
  const warnings = [];
  if (!profile || typeof profile !== 'object') {
    return { valid: false, errors: ['profile.json is missing or invalid JSON'], warnings };
  }
  if (!String(profile.education || '').trim()) {
    errors.push('education should describe degree/major or background');
  }
  if (!Array.isArray(profile.evidence) || profile.evidence.length === 0) {
    warnings.push('evidence array is empty; tailored HR intros work best with 2-5 concrete achievements');
  }
  const raw = JSON.stringify(profile);
  if (/(?<!\d)1[3-9]\d{9}(?!\d)/.test(raw)) {
    errors.push('profile.json appears to contain a mobile phone number; remove all PII before saving');
  }
  if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(raw)) {
    errors.push('profile.json appears to contain an email address; remove all PII before saving');
  }
  if (/(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/.test(raw)) {
    errors.push('profile.json appears to contain an ID card number; remove all PII before saving');
  }
  return { valid: errors.length === 0, errors, warnings };
}

export function openStore(dbPath = DB_PATH) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      job_id TEXT PRIMARY KEY,
      platform TEXT NOT NULL DEFAULT 'boss',
      company TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      query TEXT NOT NULL DEFAULT '',
      href TEXT NOT NULL DEFAULT '',
      salary TEXT NOT NULL DEFAULT '',
      recruiter TEXT NOT NULL DEFAULT '',
      recruiter_title TEXT NOT NULL DEFAULT '',
      card_text TEXT NOT NULL DEFAULT '',
      jd_text TEXT NOT NULL DEFAULT '',
      flags_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'discovered',
      skip_reason TEXT NOT NULL DEFAULT '',
      retry_count INTEGER NOT NULL DEFAULT 0,
      intro_message TEXT NOT NULL DEFAULT '',
      intro_error TEXT NOT NULL DEFAULT '',
      intro_sent_at TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
    CREATE INDEX IF NOT EXISTS idx_jobs_company ON jobs(company);

    CREATE TABLE IF NOT EXISTS daily_stats (
      date TEXT PRIMARY KEY,
      daily_limit INTEGER NOT NULL DEFAULT 150,
      safe_limit INTEGER NOT NULL DEFAULT 145,
      account_total INTEGER NOT NULL DEFAULT 0,
      skill_confirmed INTEGER NOT NULL DEFAULT 0,
      limit_reached INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT NOT NULL,
      stop_reason TEXT NOT NULL DEFAULT '',
      summary_json TEXT NOT NULL DEFAULT '{}'
    );
  `);

  const cols = db.prepare('PRAGMA table_info(jobs)').all();
  if (!cols.some((c) => c.name === 'platform')) {
    db.exec("ALTER TABLE jobs ADD COLUMN platform TEXT NOT NULL DEFAULT 'boss';");
  }
  return db;
}

export function migrateLegacyState(db) {
  const now = nowIso();
  const prefs = loadPreferences();
  let importedApplied = 0;
  let importedSkipped = 0;
  let importedPending = 0;

  const insertJob = db.prepare(`
    INSERT OR IGNORE INTO jobs (
      job_id, platform, company, title, status, skip_reason, created_at, updated_at
    ) VALUES (?, 'boss', '', '', ?, ?, ?, ?)
  `);

  for (const id of readLines(APPLIED_TXT_PATH)) {
    const res = insertJob.run(id, 'verified', '', now, now);
    if (res.changes > 0) importedApplied++;
  }

  for (const id of readLines(SKIP_TXT_PATH)) {
    const res = insertJob.run(id, 'skipped', 'legacy_skip_list', now, now);
    if (res.changes > 0) importedSkipped++;
  }

  const pending = readJsonSafe(PENDING_INTROS_PATH, []);
  if (Array.isArray(pending)) {
    const upsertPending = db.prepare(`
      INSERT INTO jobs (
        job_id, platform, company, title, recruiter, status, intro_message, created_at, updated_at
      ) VALUES (?, 'boss', ?, ?, ?, 'intro_queued', ?, ?, ?)
      ON CONFLICT(job_id) DO UPDATE SET
        company = CASE WHEN excluded.company != '' THEN excluded.company ELSE jobs.company END,
        title = CASE WHEN excluded.title != '' THEN excluded.title ELSE jobs.title END,
        recruiter = CASE WHEN excluded.recruiter != '' THEN excluded.recruiter ELSE jobs.recruiter END,
        intro_message = CASE WHEN excluded.intro_message != '' THEN excluded.intro_message ELSE jobs.intro_message END,
        status = CASE WHEN jobs.status = 'intro_sent' THEN 'intro_sent' ELSE 'intro_queued' END,
        updated_at = excluded.updated_at
    `);
    for (const item of pending) {
      const jobId = String(item?.Fragment || item?.job_id || '').trim();
      if (!jobId) continue;
      const res = upsertPending.run(
        jobId,
        String(item.Company || ''),
        String(item.Title || ''),
        String(item.Recruiter || ''),
        String(item.Message || ''),
        now,
        now
      );
      if (res.changes > 0) importedPending++;
    }
  }

  const legacyDaily = readJsonSafe(DAILY_STATUS_PATH, null);
  if (legacyDaily && legacyDaily.date) {
    const existing = db.prepare('SELECT date FROM daily_stats WHERE date = ?').get(legacyDaily.date);
    if (!existing) {
      db.prepare(`
        INSERT INTO daily_stats (
          date, daily_limit, safe_limit, account_total, skill_confirmed, limit_reached, note, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        String(legacyDaily.date),
        Number(legacyDaily.daily_limit || prefs.daily_limit || 150),
        Number(legacyDaily.safe_limit || prefs.safe_daily_limit || 145),
        Number(legacyDaily.account_total || 0),
        Number(legacyDaily.skill_tracked_confirmed || 0),
        legacyDaily.limit_reached ? 1 : 0,
        String(legacyDaily.note || ''),
        now
      );
    }
  }

  return { importedApplied, importedSkipped, importedPending };
}

export function countTodayUnverifiedApplied(db, date = localDateString()) {
  const parts = String(date || '').split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return 0;
  const start = new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0);
  const end = new Date(parts[0], parts[1] - 1, parts[2] + 1, 0, 0, 0, 0);
  const row = db
    .prepare("SELECT COUNT(*) AS cnt FROM jobs WHERE status = 'applied' AND created_at >= ? AND created_at < ?")
    .get(start.toISOString(), end.toISOString());
  return Number(row?.cnt || 0);
}

export function getDailyStatus(db, date = localDateString()) {
  const prefs = loadPreferences();
  const row = db.prepare('SELECT * FROM daily_stats WHERE date = ?').get(date);
  const totalConfirmed = db
    .prepare("SELECT COUNT(*) AS cnt FROM jobs WHERE status IN ('verified', 'intro_queued', 'intro_sent', 'intro_failed')")
    .get().cnt;
  const unverifiedApplied = countTodayUnverifiedApplied(db, date);

  if (row) {
    return {
      date: row.date,
      daily_limit: row.daily_limit,
      safe_limit: row.safe_limit,
      account_total: row.account_total,
      skill_confirmed: row.skill_confirmed,
      today_unverified_applied: unverifiedApplied,
      skill_tracked_confirmed: totalConfirmed,
      limit_reached: Boolean(row.limit_reached),
      note: row.note || '',
      updated_at: row.updated_at
    };
  }

  const fresh = {
    date,
    daily_limit: Number(prefs.daily_limit || 150),
    safe_limit: Number(prefs.safe_daily_limit || 145),
    account_total: 0,
    skill_confirmed: 0,
    today_unverified_applied: unverifiedApplied,
    skill_tracked_confirmed: totalConfirmed,
    limit_reached: false,
    note: '',
    updated_at: nowIso()
  };
  saveDailyStatus(db, fresh);
  return fresh;
}

export function saveDailyStatus(db, status) {
  const now = nowIso();
  db.prepare(`
    INSERT INTO daily_stats (
      date, daily_limit, safe_limit, account_total, skill_confirmed, limit_reached, note, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(date) DO UPDATE SET
      daily_limit = excluded.daily_limit,
      safe_limit = excluded.safe_limit,
      account_total = excluded.account_total,
      skill_confirmed = excluded.skill_confirmed,
      limit_reached = excluded.limit_reached,
      note = excluded.note,
      updated_at = excluded.updated_at
  `).run(
    status.date,
    Number(status.daily_limit || 150),
    Number(status.safe_limit || 145),
    Number(status.account_total || 0),
    Number(status.skill_confirmed || 0),
    status.limit_reached ? 1 : 0,
    String(status.note || ''),
    now
  );
}

export function getKnownExcludedIds(db) {
  const rows = db
    .prepare("SELECT job_id FROM jobs WHERE status IN ('applied', 'verified', 'intro_queued', 'intro_sent', 'intro_failed', 'skipped', 'rejected')")
    .all();
  return new Set(rows.map((r) => r.job_id));
}

export function getKnownAppliedCompanies(db) {
  const rows = db
    .prepare("SELECT DISTINCT company FROM jobs WHERE company != '' AND status IN ('applied', 'verified', 'intro_queued', 'intro_sent', 'intro_failed', 'rejected')")
    .all();
  return new Set(rows.map((r) => String(r.company || '').trim().toLowerCase()).filter(Boolean));
}

export function upsertJob(db, job) {
  const now = nowIso();
  const flagsJson = JSON.stringify(job.flags || []);
  db.prepare(`
    INSERT INTO jobs (
      job_id, platform, company, title, query, href, salary, recruiter, recruiter_title,
      card_text, jd_text, flags_json, status, skip_reason, retry_count,
      intro_message, intro_error, intro_sent_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(job_id) DO UPDATE SET
      platform = COALESCE(NULLIF(excluded.platform, ''), jobs.platform),
      company = CASE WHEN excluded.company != '' THEN excluded.company ELSE jobs.company END,
      title = CASE WHEN excluded.title != '' THEN excluded.title ELSE jobs.title END,
      query = CASE WHEN excluded.query != '' THEN excluded.query ELSE jobs.query END,
      href = CASE WHEN excluded.href != '' THEN excluded.href ELSE jobs.href END,
      salary = CASE WHEN excluded.salary != '' THEN excluded.salary ELSE jobs.salary END,
      recruiter = CASE WHEN excluded.recruiter != '' THEN excluded.recruiter ELSE jobs.recruiter END,
      recruiter_title = CASE WHEN excluded.recruiter_title != '' THEN excluded.recruiter_title ELSE jobs.recruiter_title END,
      card_text = CASE WHEN excluded.card_text != '' THEN excluded.card_text ELSE jobs.card_text END,
      jd_text = CASE WHEN excluded.jd_text != '' THEN excluded.jd_text ELSE jobs.jd_text END,
      flags_json = CASE WHEN excluded.flags_json != '[]' THEN excluded.flags_json ELSE jobs.flags_json END,
      status = excluded.status,
      skip_reason = CASE WHEN excluded.skip_reason != '' THEN excluded.skip_reason ELSE jobs.skip_reason END,
      retry_count = excluded.retry_count,
      intro_message = CASE WHEN excluded.intro_message != '' THEN excluded.intro_message ELSE jobs.intro_message END,
      intro_error = excluded.intro_error,
      intro_sent_at = CASE WHEN excluded.intro_sent_at != '' THEN excluded.intro_sent_at ELSE jobs.intro_sent_at END,
      updated_at = excluded.updated_at
  `).run(
    job.job_id,
    job.platform || 'boss',
    job.company || '',
    job.title || '',
    job.query || '',
    job.href || '',
    job.salary || '',
    job.recruiter || '',
    job.recruiter_title || '',
    job.card_text || '',
    job.jd_text || '',
    flagsJson,
    job.status || 'discovered',
    job.skip_reason || '',
    Number(job.retry_count || 0),
    job.intro_message || '',
    job.intro_error || '',
    job.intro_sent_at || '',
    now,
    now
  );
}

export function recordRun(db, action, startedAt, stopReason, summary) {
  db.prepare(`
    INSERT INTO runs (action, started_at, finished_at, stop_reason, summary_json)
    VALUES (?, ?, ?, ?, ?)
  `).run(action, startedAt, nowIso(), stopReason || '', JSON.stringify(summary || {}));
}

export function syncCompatibilityFiles(db, date = localDateString()) {
  const verifiedIds = db
    .prepare("SELECT job_id FROM jobs WHERE status IN ('verified', 'intro_queued', 'intro_sent', 'intro_failed') ORDER BY created_at ASC")
    .all()
    .map((r) => r.job_id);
  fs.writeFileSync(APPLIED_TXT_PATH, verifiedIds.join('\n') + (verifiedIds.length ? '\n' : ''), 'utf8');

  const skippedIds = db
    .prepare("SELECT job_id FROM jobs WHERE status IN ('skipped', 'rejected') ORDER BY created_at ASC")
    .all()
    .map((r) => r.job_id);
  fs.writeFileSync(SKIP_TXT_PATH, skippedIds.join('\n') + (skippedIds.length ? '\n' : ''), 'utf8');

  const daily = getDailyStatus(db, date);
  writeJson(DAILY_STATUS_PATH, {
    date: daily.date,
    daily_limit: daily.daily_limit,
    safe_limit: daily.safe_limit,
    account_total: daily.account_total,
    limit_reached: daily.limit_reached,
    skill_tracked_confirmed: daily.skill_tracked_confirmed,
    today_skill_confirmed: daily.skill_confirmed,
    note: daily.note
  });

  const pendingRows = db
    .prepare("SELECT job_id, company, title, recruiter, intro_message, intro_error, retry_count FROM jobs WHERE status = 'intro_queued' ORDER BY updated_at ASC")
    .all();
  const pendingExport = pendingRows.map((r) => ({
    Company: r.company,
    Recruiter: r.recruiter,
    Title: r.title,
    Fragment: r.job_id,
    Message: r.intro_message,
    RetryCount: r.retry_count,
    LastError: r.intro_error
  }));
  writeJson(PENDING_INTROS_PATH, pendingExport);
}

export function getStatusSummary(db, date = localDateString()) {
  const counts = {};
  const rows = db.prepare('SELECT status, COUNT(*) AS cnt FROM jobs GROUP BY status').all();
  for (const r of rows) counts[r.status] = r.cnt;
  const daily = getDailyStatus(db, date);
  const recentRuns = db
    .prepare('SELECT id, action, started_at, finished_at, stop_reason, summary_json FROM runs ORDER BY id DESC LIMIT 5')
    .all()
    .map((r) => ({
      ...r,
      summary: (() => {
        try {
          return JSON.parse(r.summary_json);
        } catch {
          return {};
        }
      })()
    }));
  return { date, daily, counts, recentRuns };
}
