#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const [runtimeMajor, runtimeMinor] = process.versions.node.split('.').map(Number);
if (runtimeMajor < 22 || (runtimeMajor === 22 && runtimeMinor < 5)) {
  console.error(
    `ERROR: boss-job-apply requires Node.js >= 22.5.0 (current: ${process.version}) ` +
      'for built-in node:sqlite and WebSocket support. Please upgrade Node.js.'
  );
  process.exit(1);
}

const {
  CONFIRMED_BATCH_PATH,
  DB_PATH,
  INTRO_LOG_PATH,
  INTRO_MESSAGES_PATH,
  LAST_BATCH_PATH,
  PREFERENCES_PATH,
  PROFILE_PATH,
  SKILL_ROOT,
  STATE_DIR,
  TEMPLATES_DIR,
  getDailyStatus,
  getKnownAppliedCompanies,
  getKnownExcludedIds,
  getStatusSummary,
  loadPreferences,
  localDateString,
  migrateLegacyState,
  nowIso,
  openStore,
  readJsonSafe,
  recordRun,
  resolveCityCode,
  saveDailyStatus,
  syncCompatibilityFiles,
  upsertJob,
  validatePreferences,
  validateProfile,
  writeJson
} = await import('./lib/store.mjs');
const {
  assertBrowser,
  backoffDelayMs,
  connectBrowserSession,
  discoverBrowserBinary,
  jitterSleep,
  launchBrowser,
  listTargets
} = await import('./lib/cdp.mjs');
const {
  classifyConversationMessage,
  clickApplyButton,
  clickCardAndReadDetail,
  detectPageBlock,
  evaluateCard,
  evaluateJd,
  fetchFriendList,
  hasSentIntroMessage,
  isRejectionMessage,
  scrapeSearchCards,
  scrollSearchList,
  selectConversationInChat,
  sendChatMessage
} = await import('./lib/boss.mjs');

function parseArgs(argv) {
  const command = argv[0] || 'status';
  const opts = {};
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      opts[key] = true;
    } else {
      opts[key] = next;
      i++;
    }
  }
  return { command, opts };
}

function pad(str, len) {
  const s = String(str ?? '');
  return s.length >= len ? s : s + ' '.repeat(len - s.length);
}

async function cmdLaunch(opts) {
  const prefs = loadPreferences();
  const port = Number(opts.port || 9333);
  const browser = String(opts.browser || prefs.browser || 'auto');
  const profileDir = opts.profile ? path.resolve(opts.profile) : path.join(STATE_DIR, 'browser-profile');
  const url = String(opts.url || 'https://www.zhipin.com');
  const res = await launchBrowser({ port, browser, profileDir, url });
  console.log(JSON.stringify({ ok: true, port, browserPreference: browser, ...res }, null, 2));
}

async function cmdInit(opts) {
  const validPresets = ['intern', 'campus', 'experienced'];
  const usage =
    'Usage: node scripts/boss_cli.mjs init --preset <intern|campus|experienced> --city <城市> ' +
    '--queries "关键词1,关键词2" [--city-code <BOSS城市码>] [--force]';
  const preset = String(opts.preset || '').toLowerCase();
  if (!preset) {
    throw new Error(`Missing --preset. ${usage}`);
  }
  if (!validPresets.includes(preset)) {
    throw new Error(`Invalid preset "${preset}". Use one of: ${validPresets.join(', ')}`);
  }
  const city = String(opts.city || '').trim();
  if (!city) {
    throw new Error(`Missing --city. ${usage}`);
  }
  const queryList = String(opts.queries || '')
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter(Boolean);
  if (queryList.length === 0) {
    throw new Error(`Missing --queries; list at least one target search query. ${usage}`);
  }

  const force = Boolean(opts.force);
  const tplPrefsPath = path.join(TEMPLATES_DIR, `preferences.${preset}.json`);
  const tplProfilePath = path.join(TEMPLATES_DIR, 'profile.example.json');
  const tplPrefs = readJsonSafe(tplPrefsPath);
  const tplProfile = readJsonSafe(tplProfilePath);
  if (!tplPrefs || !tplProfile) {
    throw new Error(`Missing template files under ${TEMPLATES_DIR}`);
  }

  tplPrefs.city = city;
  const explicitCityCode = String(opts['city-code'] || '').trim();
  if (explicitCityCode && !/^\d{6,12}$/.test(explicitCityCode)) {
    throw new Error(`Invalid --city-code "${explicitCityCode}"; expected a 6-12 digit BOSS city code.`);
  }
  tplPrefs.city_code = resolveCityCode(city, explicitCityCode);
  tplPrefs.queries = queryList;
  tplPrefs.target_role_families = queryList;
  tplPrefs.positive_title_keywords = [];

  const created = [];
  if (force || !fs.existsSync(PREFERENCES_PATH)) {
    writeJson(PREFERENCES_PATH, tplPrefs);
    created.push(PREFERENCES_PATH);
  }
  if (force || !fs.existsSync(PROFILE_PATH)) {
    writeJson(PROFILE_PATH, tplProfile);
    created.push(PROFILE_PATH);
  }

  const db = openStore();
  try {
    syncCompatibilityFiles(db);
  } finally {
    db.close();
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        preset,
        job_type: tplPrefs.job_type,
        city,
        city_code: tplPrefs.city_code,
        queries: tplPrefs.queries,
        stateDir: STATE_DIR,
        written: created,
        profile_placeholder: created.includes(PROFILE_PATH),
        note:
          created.length === 0
            ? 'Files already exist; pass --force to overwrite.'
            : 'Review state/preferences.json and state/profile.json before applying.',
        required_next_steps: [
          'Upload your resume (PDF/Word/Markdown/text); the agent extracts it and writes sanitized evidence into state/profile.json (no phone/email/ID/password).',
          'Optionally refine positive_title_keywords, negative_title_keywords, and negative_jd_keywords in state/preferences.json for your target roles.',
          'Run node scripts/boss_cli.mjs doctor --offline to validate the configuration.'
        ]
      },
      null,
      2
    )
  );
}

async function cmdLintRepo() {
  const skipDirs = new Set(['state', 'node_modules', '.git']);
  const findings = [];
  const rules = [
    { name: 'windows_user_path', regex: /[A-Za-z]:\\Users\\[^\\\s"'`]+/g },
    { name: 'macos_user_path', regex: /\/Users\/[^/\s"'`]+/g },
    { name: 'mobile_phone', regex: /(?<!\d)1[3-9]\d{9}(?!\d)/g },
    { name: 'id_card', regex: /(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g },
    { name: 'email_address', regex: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g }
  ];

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skipDirs.has(entry.name)) continue;
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.(md|mjs|js|ps1|sh|json|txt)$/i.test(entry.name)) {
        if (full.endsWith(path.join('scripts', 'boss_cli.mjs'))) continue;
        const content = fs.readFileSync(full, 'utf8');
        const rel = path.relative(SKILL_ROOT, full);
        for (const rule of rules) {
          const matches = content.match(rule.regex);
          if (matches) {
            findings.push({ file: rel, rule: rule.name, samples: [...new Set(matches)].slice(0, 3) });
          }
        }
      }
    }
  }

  walk(SKILL_ROOT);
  const ok = findings.length === 0;
  console.log(JSON.stringify({ ok, scannedRoot: SKILL_ROOT, findings }, null, 2));
  if (!ok) process.exitCode = 1;
}

async function cmdMigrate() {
  const db = openStore();
  try {
    const res = migrateLegacyState(db);
    syncCompatibilityFiles(db);
    console.log(JSON.stringify({ ok: true, db: DB_PATH, ...res }, null, 2));
  } finally {
    db.close();
  }
}

async function cmdStatus() {
  const db = openStore();
  try {
    migrateLegacyState(db);
    syncCompatibilityFiles(db);
    const summary = getStatusSummary(db);
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    db.close();
  }
}

async function cmdDoctor(opts) {
  const port = Number(opts.port || 9333);
  const offline = Boolean(opts.offline);
  const checks = [];

  const nodeMajor = Number(process.versions.node.split('.')[0]);
  const nodeMinor = Number(process.versions.node.split('.')[1]);
  checks.push({
    name: 'node_version',
    ok: nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 5),
    detail: process.version
  });

  const prefsExists = fs.existsSync(PREFERENCES_PATH);
  const prefs = loadPreferences();
  const prefsValidation = prefsExists ? validatePreferences(prefs) : { valid: false, errors: ['state/preferences.json missing (run "node scripts/boss_cli.mjs init")'], warnings: [] };
  checks.push({
    name: 'preferences_json',
    ok: prefsExists && prefsValidation.valid,
    detail: prefsExists
      ? prefsValidation.valid
        ? `browser=${prefs.browser}, city=${prefs.city}(${prefs.city_code}), job_type=${prefs.job_type}, queries=${prefs.queries.length}, safe_limit=${prefs.safe_daily_limit}/${prefs.daily_limit}`
        : `invalid: ${prefsValidation.errors.join('; ')}`
      : prefsValidation.errors[0],
    warnings: prefsValidation.warnings
  });

  const profileExists = fs.existsSync(PROFILE_PATH);
  const profile = readJsonSafe(PROFILE_PATH, null);
  const profileValidation = profileExists ? validateProfile(profile) : { valid: false, errors: ['state/profile.json missing (run "node scripts/boss_cli.mjs init")'], warnings: [] };
  checks.push({
    name: 'profile_json',
    ok: profileExists && profileValidation.valid,
    detail: profileExists
      ? profileValidation.valid
        ? `present (evidence=${Array.isArray(profile?.evidence) ? profile.evidence.length : 0})`
        : `invalid: ${profileValidation.errors.join('; ')}`
      : profileValidation.errors[0],
    warnings: profileValidation.warnings
  });

  const bin = discoverBrowserBinary(prefs.browser || 'auto');
  checks.push({
    name: 'browser_binary',
    ok: Boolean(bin),
    detail: bin ? `${bin.kind}: ${bin.path}` : `No Chrome/Edge binary found (preference=${prefs.browser})`
  });

  const db = openStore();
  try {
    const migrated = migrateLegacyState(db);
    syncCompatibilityFiles(db);
    const summary = getStatusSummary(db);
    checks.push({
      name: 'sqlite_store',
      ok: true,
      detail: `db=${path.basename(DB_PATH)}, verified_total=${summary.daily.skill_tracked_confirmed}, today=${summary.daily.account_total}/${summary.daily.safe_limit}, limit_reached=${summary.daily.limit_reached}, newly_imported=${migrated.importedApplied + migrated.importedSkipped}`
    });
  } finally {
    db.close();
  }

  if (!offline) {
    try {
      const ver = await assertBrowser(port, opts.browser || prefs.browser || 'auto');
      const targets = await listTargets(port);
      const pages = targets.filter((t) => t.type === 'page');
      const bossTabs = pages.filter((t) => String(t.url || '').includes('zhipin.com'));
      checks.push({
        name: 'browser_cdp',
        ok: true,
        detail: `${ver.Browser} on port ${port}, pages=${pages.length}, boss_tabs=${bossTabs.length}`
      });
    } catch (err) {
      checks.push({
        name: 'browser_cdp',
        ok: false,
        detail: err.message
      });
    }
  }

  const allOk = checks.every((c) => c.ok);
  console.log(JSON.stringify({ ok: allOk, checks }, null, 2));
  if (!allOk) process.exitCode = 1;
}

async function cmdApply(opts) {
  const startedAt = nowIso();
  const port = Number(opts.port || 9333);
  const tab = String(opts.tab || '');
  const dryRun = Boolean(opts['dry-run']);
  const outputFile = opts.output ? path.resolve(opts.output) : LAST_BATCH_PATH;
  const prefs = loadPreferences();
  const browserPref = String(opts.browser || prefs.browser || 'auto');
  const requestedLimit = Number(opts.limit || 0);
  const batchLimit = requestedLimit > 0 ? requestedLimit : Number(prefs.batch_size || 20);
  const today = localDateString();

  const prefsCheck = validatePreferences(prefs);
  if (!prefsCheck.valid) {
    throw new Error(`Invalid preferences.json: ${prefsCheck.errors.join('; ')}`);
  }

  const db = openStore();
  let session = null;

  try {
    migrateLegacyState(db);
    const daily = getDailyStatus(db, today);
    const safeLimit = Number(prefs.safe_daily_limit || Math.max(1, Number(prefs.daily_limit || 150) - 5));
    const effectiveCount = Math.max(
      daily.account_total,
      daily.skill_confirmed + Number(daily.today_unverified_applied || 0)
    );

    if (!dryRun) {
      if (daily.limit_reached || effectiveCount >= safeLimit) {
        const reason = daily.limit_reached
          ? `DAILY_LIMIT_REACHED (${daily.note || `${effectiveCount}/${daily.daily_limit}`})`
          : `SAFE_DAILY_LIMIT_REACHED (${effectiveCount}/${safeLimit}, hard=${daily.daily_limit})`;
        console.log(`STOPPED: ${reason}`);
        recordRun(db, 'apply', startedAt, reason, { selected: 0, clicked: 0, dryRun });
        syncCompatibilityFiles(db, today);
        return;
      }
    }

    const remainingBudget = dryRun ? batchLimit : Math.max(0, safeLimit - effectiveCount);
    const effectiveLimit = Math.min(batchLimit, remainingBudget);

    const conn = await connectBrowserSession(port, tab, { browser: browserPref });
    session = conn.session;

    const knownExcludedIds = getKnownExcludedIds(db);
    const knownCompanies = getKnownAppliedCompanies(db);
    const seenKeys = new Set();
    const batchResults = [];
    const perQuery = Number(prefs.roles_per_query || 2);
    const maxScrolls = Number(prefs.max_scrolls_per_query || 3);
    const breakerThreshold = Number(prefs.circuit_breaker_threshold || 5);
    const cooldownEvery = Number(prefs.cooldown_every || 6);
    const filterStats = {
      cardsSeen: 0,
      cardFiltered: {},
      jdSkipped: 0,
      alreadyContacted: 0
    };

    let consecutiveFailures = 0;
    let clickedCount = 0;
    let stopReason = 'COMPLETED';

    for (const query of prefs.queries) {
      if (batchResults.length >= effectiveLimit) break;
      if (stopReason !== 'COMPLETED') break;

      const url = `https://www.zhipin.com/web/geek/job?query=${encodeURIComponent(query)}&city=${encodeURIComponent(prefs.city_code)}`;
      await session.navigate(url, 2200);

      const pageBlock = await detectPageBlock(session);
      if (pageBlock.blocked) {
        stopReason = `${pageBlock.code}:${pageBlock.detail}`;
        if (pageBlock.code === 'DAILY_LIMIT') {
          daily.limit_reached = true;
          daily.note = `Detected ${pageBlock.detail} during search`;
          saveDailyStatus(db, daily);
        }
        break;
      }

      let querySelected = 0;
      const triedInQuery = new Set();

      for (let scroll = 0; scroll <= maxScrolls; scroll++) {
        if (batchResults.length >= effectiveLimit || querySelected >= perQuery) break;
        if (stopReason !== 'COMPLETED') break;

        const cards = await scrapeSearchCards(session);
        for (const card of cards) {
          if (batchResults.length >= effectiveLimit || querySelected >= perQuery) break;
          if (stopReason !== 'COMPLETED') break;

          filterStats.cardsSeen++;
          const evalRes = evaluateCard(card, prefs, knownExcludedIds, seenKeys, knownCompanies);
          if (!evalRes.ok) {
            const bucket = String(evalRes.reason || 'unknown').split(':')[0];
            filterStats.cardFiltered[bucket] = (filterStats.cardFiltered[bucket] || 0) + 1;
            continue;
          }
          if (triedInQuery.has(evalRes.jobId)) continue;
          triedInQuery.add(evalRes.jobId);

          const detail = await clickCardAndReadDetail(session, evalRes.jobId, evalRes.title);
          const postClickBlock = await detectPageBlock(session);
          if (postClickBlock.blocked) {
            stopReason = `${postClickBlock.code}:${postClickBlock.detail}`;
            if (postClickBlock.code === 'DAILY_LIMIT') {
              daily.limit_reached = true;
              daily.note = `Detected ${postClickBlock.detail} on job detail`;
              saveDailyStatus(db, daily);
            }
            break;
          }

          if (detail.status !== 'OK') {
            consecutiveFailures++;
            if (consecutiveFailures >= breakerThreshold) {
              stopReason = `CIRCUIT_BREAKER:${consecutiveFailures}_consecutive_failures`;
              break;
            }
            const waitMs = backoffDelayMs(consecutiveFailures);
            await jitterSleep(waitMs, waitMs + 500);
            continue;
          }

          if (detail.buttonText.includes('继续沟通')) {
            upsertJob(db, {
              job_id: evalRes.jobId,
              company: evalRes.company,
              title: evalRes.title,
              query,
              href: evalRes.href,
              salary: detail.salary || card.salary || '',
              recruiter: detail.recruiter || '',
              recruiter_title: detail.recruiterTitle || '',
              card_text: evalRes.text,
              jd_text: detail.jdText || '',
              status: 'verified'
            });
            knownExcludedIds.add(evalRes.jobId);
            knownCompanies.add(evalRes.company.toLowerCase());
            filterStats.alreadyContacted++;
            console.log(`ALREADY_CONTACTED\t${evalRes.company}\t${evalRes.title}`);
            continue;
          }

          const jdCheck = evaluateJd(detail.jdText, prefs, evalRes.text);
          if (!jdCheck.ok) {
            upsertJob(db, {
              job_id: evalRes.jobId,
              company: evalRes.company,
              title: evalRes.title,
              query,
              href: evalRes.href,
              salary: detail.salary || card.salary || '',
              recruiter: detail.recruiter || '',
              recruiter_title: detail.recruiterTitle || '',
              card_text: evalRes.text,
              jd_text: detail.jdText || '',
              status: 'skipped',
              skip_reason: jdCheck.reason
            });
            knownExcludedIds.add(evalRes.jobId);
            filterStats.jdSkipped++;
            console.log(`SKIPPED_JD\t${evalRes.company}\t${evalRes.title}\t${jdCheck.reason}`);
            continue;
          }

          consecutiveFailures = 0;

          const record = {
            Query: query,
            Company: evalRes.company,
            Title: evalRes.title,
            Href: evalRes.href,
            Fragment: evalRes.jobId,
            Salary: detail.salary || card.salary || '',
            Recruiter: detail.recruiter || '',
            RecruiterTitle: detail.recruiterTitle || '',
            Flags: jdCheck.flags,
            Text: evalRes.text.replace(/\r?\n/g, ' | '),
            JdText: detail.jdText || ''
          };

          if (dryRun) {
            seenKeys.add(evalRes.key);
            knownExcludedIds.add(evalRes.jobId);
            knownCompanies.add(evalRes.company.toLowerCase());
            upsertJob(db, {
              job_id: evalRes.jobId,
              company: evalRes.company,
              title: evalRes.title,
              query,
              href: evalRes.href,
              salary: record.Salary,
              recruiter: record.Recruiter,
              recruiter_title: record.RecruiterTitle,
              card_text: record.Text,
              jd_text: record.JdText,
              flags: record.Flags,
              status: 'discovered'
            });
            batchResults.push({ ...record, ActionStatus: 'DRY_RUN' });
            querySelected++;
            console.log(`SELECTED\t${record.Company}\t${record.Title}\t${record.Recruiter}\t${record.Flags.join(',')}`);
            await jitterSleep(800, 1500);
            continue;
          }

          const applyRes = await clickApplyButton(session);
          const afterApplyBlock = await detectPageBlock(session);
          if (afterApplyBlock.blocked) {
            stopReason = `${afterApplyBlock.code}:${afterApplyBlock.detail}`;
            if (afterApplyBlock.code === 'DAILY_LIMIT') {
              daily.limit_reached = true;
              daily.note = `Detected ${afterApplyBlock.detail} after apply click`;
              saveDailyStatus(db, daily);
            }
            break;
          }

          if (applyRes.status === 'CLICKED') {
            seenKeys.add(evalRes.key);
            knownExcludedIds.add(evalRes.jobId);
            knownCompanies.add(evalRes.company.toLowerCase());
            clickedCount++;
            querySelected++;
            upsertJob(db, {
              job_id: evalRes.jobId,
              company: evalRes.company,
              title: evalRes.title,
              query,
              href: evalRes.href,
              salary: record.Salary,
              recruiter: record.Recruiter,
              recruiter_title: record.RecruiterTitle,
              card_text: record.Text,
              jd_text: record.JdText,
              flags: record.Flags,
              status: 'applied'
            });
            batchResults.push({
              ...record,
              ActionStatus: applyRes.confirmedHint ? 'CLICKED_CONFIRMED_HINT' : 'CLICKED_UNCONFIRMED'
            });
            console.log(`${record.Company}\t${record.Title}\t${applyRes.status}\t${applyRes.confirmedHint}`);

            if (cooldownEvery > 0 && clickedCount % cooldownEvery === 0 && batchResults.length < effectiveLimit) {
              await jitterSleep(prefs.cooldown_min_ms, prefs.cooldown_max_ms);
            } else {
              await jitterSleep(prefs.delay_min_ms, prefs.delay_max_ms);
            }
          } else if (applyRes.status === 'ALREADY_CONTACTED') {
            seenKeys.add(evalRes.key);
            knownExcludedIds.add(evalRes.jobId);
            knownCompanies.add(evalRes.company.toLowerCase());
            filterStats.alreadyContacted++;
            upsertJob(db, {
              job_id: evalRes.jobId,
              company: evalRes.company,
              title: evalRes.title,
              query,
              href: evalRes.href,
              salary: record.Salary,
              recruiter: record.Recruiter,
              recruiter_title: record.RecruiterTitle,
              card_text: record.Text,
              jd_text: record.JdText,
              flags: record.Flags,
              status: 'verified'
            });
            console.log(`ALREADY_CONTACTED\t${record.Company}\t${record.Title}`);
          } else {
            consecutiveFailures++;
            console.log(`${record.Company}\t${record.Title}\t${applyRes.status}`);
            if (consecutiveFailures >= breakerThreshold) {
              stopReason = `CIRCUIT_BREAKER:${consecutiveFailures}_consecutive_failures`;
              break;
            }
            const waitMs = backoffDelayMs(consecutiveFailures);
            await jitterSleep(waitMs, waitMs + 500);
          }
        }

        if (batchResults.length < effectiveLimit && querySelected < perQuery && scroll < maxScrolls && stopReason === 'COMPLETED') {
          const scrolled = await scrollSearchList(session);
          if (scrolled.after <= scrolled.before) break;
        }
      }
    }

    writeJson(outputFile, batchResults);
    recordRun(db, 'apply', startedAt, stopReason, {
      dryRun,
      selected: batchResults.length,
      clicked: clickedCount,
      filterStats,
      outputFile
    });
    syncCompatibilityFiles(db, today);

    console.log(`FilterStats=${JSON.stringify(filterStats)}`);
    console.log(`Selected=${batchResults.length} Clicked=${clickedCount} DryRun=${dryRun} StopReason=${stopReason}`);
  } finally {
    if (session) await session.close();
    db.close();
  }
}

async function cmdVerify(opts) {
  const startedAt = nowIso();
  const port = Number(opts.port || 9333);
  const tab = String(opts.tab || '');
  const batchFile = opts.batch ? path.resolve(opts.batch) : LAST_BATCH_PATH;
  const scrollPasses = Number(opts['scroll-passes'] || 2);
  const prefs = loadPreferences();
  const browserPref = String(opts.browser || prefs.browser || 'auto');
  const today = localDateString();

  const batchRaw = readJsonSafe(batchFile, []);
  const batch = Array.isArray(batchRaw) ? batchRaw : [batchRaw].filter(Boolean);
  if (batch.length === 0) {
    console.log(`Confirmed=0 New=0 Missing=0 (empty batch file: ${batchFile})`);
    return;
  }

  const db = openStore();
  let session = null;

  try {
    migrateLegacyState(db);
    const conn = await connectBrowserSession(port, tab, { browser: browserPref });
    session = conn.session;

    const { blocked, block, friends } = await fetchFriendList(session, { scrollPasses });
    if (blocked) {
      const reason = `${block.code}:${block.detail}`;
      console.log(`STOPPED: ${reason}`);
      recordRun(db, 'verify', startedAt, reason, { batchCount: batch.length, confirmed: 0 });
      return;
    }

    const friendByJobId = new Map();
    for (const f of friends) {
      if (f.encryptJobId) friendByJobId.set(String(f.encryptJobId), f);
    }

    let foundCount = 0;
    let newCount = 0;
    let missingCount = 0;
    const confirmedBatch = [];

    for (const target of batch) {
      const jobId = String(target.Fragment || target.job_id || '').trim();
      if (!jobId) continue;
      const existingRow = db.prepare('SELECT * FROM jobs WHERE job_id = ?').get(jobId);
      const match = friendByJobId.get(jobId);

      if (match) {
        foundCount++;
        const alreadyVerified = existingRow && ['verified', 'intro_queued', 'intro_sent'].includes(existingRow.status);
        if (!alreadyVerified) newCount++;

        const nextStatus = existingRow && ['intro_queued', 'intro_sent'].includes(existingRow.status)
          ? existingRow.status
          : 'verified';
        const recruiterName = match.name || target.Recruiter || existingRow?.recruiter || '';

        upsertJob(db, {
          job_id: jobId,
          company: target.Company || match.brandName || existingRow?.company || '',
          title: target.Title || existingRow?.title || '',
          query: target.Query || existingRow?.query || '',
          href: target.Href || existingRow?.href || '',
          salary: target.Salary || existingRow?.salary || '',
          recruiter: recruiterName,
          recruiter_title: target.RecruiterTitle || existingRow?.recruiter_title || '',
          card_text: target.Text || existingRow?.card_text || '',
          jd_text: target.JdText || existingRow?.jd_text || '',
          flags: target.Flags || [],
          status: nextStatus
        });

        confirmedBatch.push({
          Company: target.Company || match.brandName || existingRow?.company || '',
          Recruiter: recruiterName,
          Title: target.Title || existingRow?.title || '',
          Fragment: jobId,
          Salary: target.Salary || existingRow?.salary || '',
          Flags: target.Flags || [],
          JdText: target.JdText || existingRow?.jd_text || '',
          IntroStatus: nextStatus
        });
        console.log(`FOUND\t${target.Company}\t${target.Title}\t${recruiterName}`);
      } else {
        missingCount++;
        const retries = Number(existingRow?.retry_count || 0) + 1;
        const nextStatus = retries >= 2 ? 'skipped' : existingRow?.status || 'applied';
        upsertJob(db, {
          job_id: jobId,
          company: target.Company || existingRow?.company || '',
          title: target.Title || existingRow?.title || '',
          status: nextStatus,
          skip_reason: retries >= 2 ? 'missing_after_verify_retry' : '',
          retry_count: retries
        });
        console.log(`MISSING\t${target.Company}\t${target.Title}\tretries=${retries}${retries >= 2 ? ' (auto-skipped)' : ''}`);
      }
    }

    const daily = getDailyStatus(db, today);
    daily.skill_confirmed += newCount;
    daily.account_total = Math.max(daily.account_total, daily.skill_confirmed);
    if (daily.account_total >= daily.daily_limit) {
      daily.limit_reached = true;
    }
    saveDailyStatus(db, daily);
    writeJson(CONFIRMED_BATCH_PATH, confirmedBatch);
    recordRun(db, 'verify', startedAt, 'COMPLETED', {
      batchCount: batch.length,
      found: foundCount,
      newConfirmed: newCount,
      missing: missingCount,
      friendsCaptured: friends.length
    });
    syncCompatibilityFiles(db, today);

    const updatedDaily = getDailyStatus(db, today);
    console.log(`Confirmed=${foundCount} New=${newCount} Missing=${missingCount} Total=${updatedDaily.skill_tracked_confirmed}`);
  } finally {
    if (session) await session.close();
    db.close();
  }
}

async function cmdSendIntros(opts) {
  const startedAt = nowIso();
  const port = Number(opts.port || 9333);
  const tab = String(opts.tab || '');
  const dryRun = Boolean(opts['dry-run']);
  const pendingOnly = Boolean(opts['pending-only']);
  const includePending = Boolean(opts['include-pending']);
  const explicitMessages = Boolean(opts.messages);
  const messagesFile = explicitMessages ? path.resolve(opts.messages) : INTRO_MESSAGES_PATH;
  const prefs = loadPreferences();
  const browserPref = String(opts.browser || prefs.browser || 'auto');
  const maxIntroRetries = Math.max(1, Number(prefs.max_intro_retries || 3));

  const incoming = pendingOnly
    ? []
    : (() => {
        const raw = readJsonSafe(messagesFile, []);
        return Array.isArray(raw) ? raw : [raw].filter(Boolean);
      })();

  const db = openStore();
  let session = null;

  try {
    migrateLegacyState(db);

    const targetIds = [];
    for (const item of incoming) {
      const jobId = String(item.Fragment || item.job_id || '').trim();
      const company = String(item.Company || '').trim();
      const recruiter = String(item.Recruiter || '').trim();
      const title = String(item.Title || '').trim();
      const message = String(item.Message || '').trim();

      if (!company || !message) continue;
      const effectiveId = jobId || `manual:${company}|${recruiter}|${title}`;
      const existing = db.prepare('SELECT * FROM jobs WHERE job_id = ?').get(effectiveId);

      if (existing && existing.status === 'intro_sent') {
        console.log(`SKIP_ALREADY_SENT\t${company}\t${title}`);
        continue;
      }

      upsertJob(db, {
        job_id: effectiveId,
        company,
        title,
        recruiter,
        status: 'intro_queued',
        intro_message: message,
        retry_count: Number(existing?.retry_count || 0)
      });
      targetIds.push(effectiveId);
    }

    let queueRows;
    if (explicitMessages && !includePending && targetIds.length > 0) {
      queueRows = targetIds.map((id) => db.prepare('SELECT * FROM jobs WHERE job_id = ?').get(id)).filter(Boolean);
    } else {
      queueRows = db
        .prepare("SELECT * FROM jobs WHERE status = 'intro_queued' AND intro_message != '' ORDER BY updated_at ASC")
        .all();
    }

    if (queueRows.length === 0) {
      console.log('No queued intro messages to send.');
      syncCompatibilityFiles(db);
      return;
    }

    const conn = await connectBrowserSession(port, tab, { browser: browserPref });
    session = conn.session;
    await session.setFocusEmulation(true);

    await session.navigate('https://www.zhipin.com/web/geek/chat', 2600);
    const block = await detectPageBlock(session);
    if (block.blocked) {
      const reason = `${block.code}:${block.detail}`;
      console.log(`STOPPED: ${reason}`);
      recordRun(db, 'send-intros', startedAt, reason, { queued: queueRows.length, sent: 0 });
      syncCompatibilityFiles(db);
      return;
    }

    const log = [];
    let sentCount = 0;
    let consecutiveFailures = 0;
    const breakerThreshold = Number(prefs.circuit_breaker_threshold || 5);
    let stopReason = 'COMPLETED';

    for (const row of queueRows) {
      const vis = await session.evaluate('document.visibilityState');
      if (vis !== 'visible') {
        log.push({ Company: row.company, Title: row.title, Fragment: row.job_id, Status: 'CHAT_HIDDEN' });
        upsertJob(db, {
          ...row,
          status: 'intro_queued',
          intro_error: 'CHAT_HIDDEN',
          retry_count: Number(row.retry_count || 0)
        });
        stopReason = 'CHAT_HIDDEN';
        break;
      }

      const sel = await selectConversationInChat(session, {
        company: row.company,
        recruiter: row.recruiter,
        title: row.title
      });

      if (!sel.opened) {
        consecutiveFailures++;
        const nextRetries = Number(row.retry_count || 0) + 1;
        const nextStatus = nextRetries >= maxIntroRetries ? 'intro_failed' : 'intro_queued';
        log.push({
          Company: row.company,
          Title: row.title,
          Fragment: row.job_id,
          Status: nextStatus === 'intro_failed' ? `${sel.reason}(FAILED)` : sel.reason
        });
        upsertJob(db, {
          ...row,
          status: nextStatus,
          intro_error: sel.reason,
          retry_count: nextRetries
        });
        if (consecutiveFailures >= breakerThreshold) {
          stopReason = `CIRCUIT_BREAKER:${consecutiveFailures}_consecutive_failures`;
          break;
        }
        continue;
      }

      const alreadySent = await hasSentIntroMessage(session, row.intro_message);
      if (alreadySent) {
        consecutiveFailures = 0;
        log.push({ Company: row.company, Title: row.title, Fragment: row.job_id, Status: 'SKIP_ALREADY_IN_CHAT' });
        if (!dryRun) {
          upsertJob(db, {
            ...row,
            status: 'intro_sent',
            intro_error: '',
            intro_sent_at: row.intro_sent_at || nowIso()
          });
        }
        continue;
      }

      if (dryRun) {
        log.push({ Company: row.company, Title: row.title, Fragment: row.job_id, Status: 'READY' });
        consecutiveFailures = 0;
        continue;
      }

      const sendRes = await sendChatMessage(session, row.intro_message);
      if (sendRes.sent) {
        sentCount++;
        consecutiveFailures = 0;
        log.push({ Company: row.company, Title: row.title, Fragment: row.job_id, Status: 'SENT' });
        upsertJob(db, {
          ...row,
          status: 'intro_sent',
          intro_error: '',
          intro_sent_at: nowIso()
        });
        await jitterSleep(prefs.delay_min_ms, prefs.delay_max_ms);
      } else {
        consecutiveFailures++;
        const nextRetries = Number(row.retry_count || 0) + 1;
        const nextStatus = nextRetries >= maxIntroRetries ? 'intro_failed' : 'intro_queued';
        log.push({
          Company: row.company,
          Title: row.title,
          Fragment: row.job_id,
          Status: nextStatus === 'intro_failed' ? `${sendRes.status}(FAILED)` : sendRes.status
        });
        upsertJob(db, {
          ...row,
          status: nextStatus,
          intro_error: sendRes.status,
          retry_count: nextRetries
        });
        if (consecutiveFailures >= breakerThreshold) {
          stopReason = `CIRCUIT_BREAKER:${consecutiveFailures}_consecutive_failures`;
          break;
        }
      }
    }

    writeJson(INTRO_LOG_PATH, log);
    recordRun(db, 'send-intros', startedAt, stopReason, {
      dryRun,
      attempted: log.length,
      sent: sentCount
    });
    syncCompatibilityFiles(db);

    for (const entry of log) {
      console.log(`${pad(entry.Status, 26)} ${entry.Company}\t${entry.Title}`);
    }
    console.log(`Sent=${sentCount} Attempted=${log.length} DryRun=${dryRun} StopReason=${stopReason}`);
  } finally {
    if (session) {
      await session.setFocusEmulation(false);
      await session.close();
    }
    db.close();
  }
}

async function cmdSyncRejections(opts) {
  const startedAt = nowIso();
  const port = Number(opts.port || 9333);
  const tab = String(opts.tab || '');
  const scrollPasses = Number(opts['scroll-passes'] || 3);
  const prefs = loadPreferences();
  const browserPref = String(opts.browser || prefs.browser || 'auto');

  const db = openStore();
  let session = null;
  try {
    migrateLegacyState(db);
    const conn = await connectBrowserSession(port, tab, { browser: browserPref });
    session = conn.session;

    const { blocked, block, friends } = await fetchFriendList(session, { scrollPasses });
    if (blocked) {
      console.log(`STOPPED: ${block.code}:${block.detail}`);
      return;
    }

    const rejected = [];
    for (const f of friends) {
      const lastMsg = String(f.lastMsg || '');
      const jobId = String(f.encryptJobId || '').trim();
      if (!jobId) continue;
      if (isRejectionMessage(lastMsg)) {
        const existing = db.prepare('SELECT * FROM jobs WHERE job_id = ?').get(jobId);
        upsertJob(db, {
          job_id: jobId,
          company: f.brandName || existing?.company || '',
          title: existing?.title || '',
          recruiter: f.name || existing?.recruiter || '',
          status: 'rejected',
          skip_reason: `hr_rejected:${lastMsg.slice(0, 40)}`
        });
        rejected.push({ company: f.brandName || '', recruiter: f.name || '', jobId, lastMsg });
      }
    }

    recordRun(db, 'sync-rejections', startedAt, 'COMPLETED', {
      scanned: friends.length,
      rejectedCount: rejected.length
    });
    syncCompatibilityFiles(db);
    console.log(JSON.stringify({ scanned: friends.length, rejectedCount: rejected.length, rejected }, null, 2));
  } finally {
    if (session) await session.close();
    db.close();
  }
}

async function cmdInbox(opts) {
  const startedAt = nowIso();
  const port = Number(opts.port || 9333);
  const tab = String(opts.tab || '');
  const scrollPasses = Number(opts['scroll-passes'] || 3);
  const syncRejections = Boolean(opts['sync-rejections']);
  const prefs = loadPreferences();
  const browserPref = String(opts.browser || prefs.browser || 'auto');

  const db = openStore();
  let session = null;
  try {
    migrateLegacyState(db);
    const conn = await connectBrowserSession(port, tab, { browser: browserPref });
    session = conn.session;

    const { blocked, block, friends } = await fetchFriendList(session, { scrollPasses });
    if (blocked) {
      console.log(`STOPPED: ${block.code}:${block.detail}`);
      recordRun(db, 'inbox', startedAt, `${block.code}:${block.detail}`, { scanned: 0 });
      return;
    }

    const interviewInvites = [];
    const resumeRequests = [];
    const rejected = [];

    for (const f of friends) {
      const lastMsg = String(f.lastMsg || '').trim();
      const jobId = String(f.encryptJobId || '').trim();
      const kind = classifyConversationMessage(lastMsg);
      const entry = {
        company: f.brandName || '',
        recruiter: f.name || '',
        jobId,
        unreadCount: Number(f.unreadMsgCount || 0),
        lastMsg
      };
      if (kind === 'interview_invite') {
        interviewInvites.push(entry);
      } else if (kind === 'resume_request') {
        resumeRequests.push(entry);
      } else if (kind === 'rejected') {
        rejected.push(entry);
        if (syncRejections && jobId) {
          const existing = db.prepare('SELECT * FROM jobs WHERE job_id = ?').get(jobId);
          upsertJob(db, {
            job_id: jobId,
            company: f.brandName || existing?.company || '',
            title: existing?.title || '',
            recruiter: f.name || existing?.recruiter || '',
            status: 'rejected',
            skip_reason: `hr_rejected:${lastMsg.slice(0, 40)}`
          });
        }
      }
    }

    recordRun(db, 'inbox', startedAt, 'COMPLETED', {
      scanned: friends.length,
      interviewInvites: interviewInvites.length,
      resumeRequests: resumeRequests.length,
      rejected: rejected.length,
      syncRejections
    });
    if (syncRejections) syncCompatibilityFiles(db);

    console.log(
      JSON.stringify(
        {
          scanned: friends.length,
          interviewInvites,
          resumeRequests,
          rejectedCount: rejected.length,
          syncedRejections: syncRejections
        },
        null,
        2
      )
    );
  } finally {
    if (session) await session.close();
    db.close();
  }
}

function csvCell(value) {
  const s = String(value ?? '');
  if (/[",\r\n]/.test(s)) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

async function cmdExport(opts) {
  const format = String(opts.format || 'csv').toLowerCase();
  if (!['csv', 'json'].includes(format)) {
    throw new Error(`Unsupported export format "${format}". Use csv or json.`);
  }
  const statusFilter = String(opts.status || '').trim();
  const defaultExt = format === 'json' ? 'json' : 'csv';
  const outputFile = opts.output
    ? path.resolve(opts.output)
    : path.join(STATE_DIR, `jobs-export.${defaultExt}`);

  const db = openStore();
  try {
    migrateLegacyState(db);
    const rows = statusFilter
      ? db.prepare('SELECT * FROM jobs WHERE status = ? ORDER BY updated_at DESC').all(statusFilter)
      : db.prepare('SELECT * FROM jobs ORDER BY updated_at DESC').all();

    fs.mkdirSync(path.dirname(outputFile), { recursive: true });
    if (format === 'json') {
      writeJson(outputFile, rows);
    } else {
      const headers = [
        'job_id',
        'status',
        'company',
        'title',
        'salary',
        'recruiter',
        'query',
        'skip_reason',
        'intro_sent_at',
        'intro_message',
        'href',
        'created_at',
        'updated_at'
      ];
      const lines = [headers.join(',')];
      for (const r of rows) {
        lines.push(headers.map((h) => csvCell(r[h])).join(','));
      }
      fs.writeFileSync(outputFile, '\uFEFF' + lines.join('\n') + '\n', 'utf8');
    }
    console.log(JSON.stringify({ ok: true, format, count: rows.length, outputFile }, null, 2));
  } finally {
    db.close();
  }
}

function cmdHelp() {
  console.log(
    [
      'BOSS直聘 (boss-job-apply) CLI',
      '',
      'Usage: node scripts/boss_cli.mjs <command> [options]',
      '',
      'Commands:',
      '  launch [--port 9333] [--browser auto|edge|chrome] [--profile <dir>]',
      '  init --preset <intern|campus|experienced> --city <城市> --queries "<词1,词2>" [--city-code <code>] [--force]',
      '  doctor [--port 9333] [--offline]',
      '  status',
      '  apply [--limit 20] [--dry-run] [--port 9333] [--tab <id>] [--output <file>]',
      '  verify [--batch state/last-batch.json] [--scroll-passes 2] [--port 9333]',
      '  send-intros [--messages state/intro-messages.json] [--pending-only] [--include-pending] [--dry-run]',
      '  inbox [--scroll-passes 3] [--sync-rejections]',
      '  sync-rejections [--scroll-passes 3]',
      '  export [--format csv|json] [--status <status>] [--output <file>]',
      '  migrate',
      '  lint-repo',
      '  help'
    ].join('\n')
  );
}

async function main() {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.includes('--help') || rawArgs.includes('-h') || rawArgs[0] === 'help') {
    cmdHelp();
    return;
  }
  const { command, opts } = parseArgs(rawArgs);
  switch (command) {
    case 'launch':
      await cmdLaunch(opts);
      break;
    case 'init':
      await cmdInit(opts);
      break;
    case 'lint-repo':
      await cmdLintRepo();
      break;
    case 'migrate':
      await cmdMigrate();
      break;
    case 'status':
      await cmdStatus();
      break;
    case 'doctor':
      await cmdDoctor(opts);
      break;
    case 'apply':
      await cmdApply(opts);
      break;
    case 'verify':
      await cmdVerify(opts);
      break;
    case 'send-intros':
      await cmdSendIntros(opts);
      break;
    case 'inbox':
      await cmdInbox(opts);
      break;
    case 'sync-rejections':
      await cmdSyncRejections(opts);
      break;
    case 'export':
      await cmdExport(opts);
      break;
    default:
      console.error('Unknown command. Valid: launch, init, doctor, status, migrate, apply, verify, send-intros, inbox, sync-rejections, export, lint-repo, help');
      process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`ERROR: ${err.message}`);
  process.exit(1);
});
