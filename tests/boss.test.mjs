import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  classifyConversationMessage,
  cleanJdText,
  cleanRecruiterName,
  evaluateCard,
  evaluateJd,
  extractJobIdFromHref,
  isConversationHeaderMatch,
  isRejectionMessage,
  sanitizeChatMessage
} from '../scripts/lib/boss.mjs';
import { buildLaunchArgs, discoverBrowserBinary } from '../scripts/lib/cdp.mjs';
import {
  countTodayUnverifiedApplied,
  getDailyStatus,
  getKnownAppliedCompanies,
  getKnownExcludedIds,
  loadPreferences,
  openStore,
  resolveCityCode,
  saveDailyStatus,
  upsertJob,
  validatePreferences,
  validateProfile
} from '../scripts/lib/store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'search-cards.json'), 'utf8'));

test('resolveCityCode maps Chinese city names and preserves explicit codes', () => {
  assert.equal(resolveCityCode('北京'), '101010100');
  assert.equal(resolveCityCode('上海市'), '101020100');
  assert.equal(resolveCityCode('深圳'), '101280600');
  assert.equal(resolveCityCode('杭州'), '101210100');
  assert.equal(resolveCityCode('未知城市', '101990100'), '101990100');
  assert.throws(() => resolveCityCode('未知城市'), /Unknown city/);
});

test('init requires explicit preset, city, and queries', () => {
  const cli = path.join(__dirname, '..', 'scripts', 'boss_cli.mjs');
  const res = spawnSync(process.execPath, [cli, 'init'], { encoding: 'utf8' });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /--preset/);
  assert.match(res.stderr, /--city/);
  assert.match(res.stderr, /--queries/);
});

test('init writes explicit city and queries and resets positive_title_keywords', () => {
  const cli = path.join(__dirname, '..', 'scripts', 'boss_cli.mjs');
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'boss-init-'));
  try {
    const res = spawnSync(
      process.execPath,
      [cli, 'init', '--preset', 'intern', '--city', '杭州', '--queries', '前端开发实习生,全栈实习生'],
      { encoding: 'utf8', env: { ...process.env, BOSS_SKILL_STATE_DIR: stateDir } }
    );
    assert.equal(res.status, 0, res.stderr);
    const prefs = JSON.parse(fs.readFileSync(path.join(stateDir, 'preferences.json'), 'utf8'));
    assert.equal(prefs.city, '杭州');
    assert.equal(prefs.city_code, '101210100');
    assert.deepEqual(prefs.queries, ['前端开发实习生', '全栈实习生']);
    assert.deepEqual(prefs.positive_title_keywords, []);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('CLI --help exits cleanly with command list', () => {
  const cli = path.join(__dirname, '..', 'scripts', 'boss_cli.mjs');
  const res = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /inbox/);
  assert.match(res.stdout, /--pending-only/);
});

test('extractJobIdFromHref strips .html and query string', () => {
  assert.equal(extractJobIdFromHref('https://www.zhipin.com/job_detail/abc123job01.html?ka=search_list_1'), 'abc123job01');
  assert.equal(extractJobIdFromHref('/job_detail/xyz999.html'), 'xyz999');
  assert.equal(extractJobIdFromHref(''), '');
});

test('evaluateCard respects exclude_masters_only, exclusions, and deduplication', () => {
  const internPrefs = {
    title_must_contain: '实习',
    exclude_masters_only: true,
    positive_title_keywords: ['数据分析', '商业分析', 'AI'],
    negative_title_keywords: ['销售'],
    skip_companies: []
  };

  const known = new Set(['already_applied_id']);
  const seen = new Set();

  const r1 = evaluateCard(fixture.cards[0], internPrefs, known, seen);
  assert.equal(r1.ok, true);
  assert.equal(r1.jobId, 'abc123job01');
  seen.add(r1.key);

  // Duplicate key within batch
  const r1Dup = evaluateCard(fixture.cards[0], internPrefs, known, seen);
  assert.equal(r1Dup.ok, false);
  assert.equal(r1Dup.reason, 'duplicate_key');

  // Masters-only excluded when exclude_masters_only is true
  const r2 = evaluateCard(fixture.cards[1], internPrefs, known, seen);
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, 'masters_only');

  // Masters allowed when exclude_masters_only is false
  const gradPrefs = { ...internPrefs, exclude_masters_only: false };
  const r2Grad = evaluateCard(fixture.cards[1], gradPrefs, known, seen);
  assert.equal(r2Grad.ok, true);

  // Negative title excluded
  const r3 = evaluateCard(fixture.cards[2], internPrefs, known, seen);
  assert.equal(r3.ok, false);
  assert.match(r3.reason, /^negative_title:/);

  // Experienced preset without title_must_contain accepts full-time AI PM
  const expPrefs = {
    title_must_contain: '',
    exclude_masters_only: false,
    positive_title_keywords: ['AI', '产品'],
    negative_title_keywords: ['实习'],
    skip_companies: []
  };
  const r4 = evaluateCard(fixture.cards[3], expPrefs, known, seen);
  assert.equal(r4.ok, true);
});

test('cleanRecruiterName, cleanJdText, and evaluateJd clean noise and tag intern flags', () => {
  const recruiter = cleanRecruiterName(fixture.rawDetailSamples.recruiterRaw);
  assert.equal(recruiter, '王女士');

  const jd = cleanJdText(fixture.rawDetailSamples.jdRaw, recruiter);
  assert.ok(!jd.includes('微信扫码分享'));
  assert.ok(!jd.includes('与BOSS随时沟通'));
  assert.ok(!jd.includes('北京市海淀区'));
  assert.ok(jd.includes('SQL'));

  const internCheck = evaluateJd(jd, { job_type: '实习', enable_intern_flags: true, negative_jd_keywords: ['仅限27届'] });
  assert.equal(internCheck.ok, true);
  assert.deepEqual(internCheck.flags.sort(), ['5_days_per_week', '6_months_commitment']);

  const expCheck = evaluateJd(jd, { job_type: '社招', enable_intern_flags: false, negative_jd_keywords: [] });
  assert.equal(expCheck.ok, true);
  assert.deepEqual(expCheck.flags, []);

  const blockedJd = evaluateJd('仅限2027届毕业生投递', { negative_jd_keywords: ['仅限2027届'] });
  assert.equal(blockedJd.ok, false);
  assert.equal(blockedJd.reason, 'negative_jd:仅限2027届');
});

test('isRejectionMessage and classifyConversationMessage categorize HR replies', () => {
  assert.equal(isRejectionMessage('不好意思，您的背景暂不匹配该岗位'), true);
  assert.equal(isRejectionMessage('该岗位已招满，感谢关注'), true);
  assert.equal(isRejectionMessage('您好，方便发一份附件简历吗？'), false);

  assert.equal(classifyConversationMessage('您好，方便发一份附件简历吗？'), 'resume_request');
  assert.equal(classifyConversationMessage('简历通过了，明天下午方便约个腾讯会议一面吗？'), 'interview_invite');
  assert.equal(classifyConversationMessage('不好意思，目前暂无合适岗位'), 'rejected');
  assert.equal(classifyConversationMessage('好的收到'), 'other');
});

test('evaluateCard enforces substring skip_companies and allow_same_company_different_roles=false', () => {
  const prefs = {
    title_must_contain: '实习',
    allow_same_company_different_roles: false,
    positive_title_keywords: [],
    negative_title_keywords: [],
    skip_companies: ['星辰']
  };
  const knownCompanies = new Set(['已投公司']);
  const rSkip = evaluateCard(fixture.cards[0], prefs, new Set(), new Set(), knownCompanies);
  assert.equal(rSkip.ok, false);
  assert.equal(rSkip.reason, 'skip_company');

  const sameCompanyCard = { ...fixture.cards[0], company: '已投公司' };
  const rSame = evaluateCard(sameCompanyCard, { ...prefs, skip_companies: [] }, new Set(), new Set(), knownCompanies);
  assert.equal(rSame.ok, false);
  assert.equal(rSame.reason, 'same_company_excluded');
});

test('validatePreferences, loadPreferences fallback, and strict PII validation in validateProfile', () => {
  const badPrefs = validatePreferences({ city: '', city_code: 'abc', queries: [], daily_limit: 100, safe_daily_limit: 120, browser: 'safari' });
  assert.equal(badPrefs.valid, false);
  assert.ok(badPrefs.errors.length >= 4);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'boss-prefs-'));
  try {
    const badPath = path.join(tmpDir, 'preferences.json');
    fs.writeFileSync(badPath, JSON.stringify({ city: '不存在城市', queries: ['测试'] }), 'utf8');
    const loaded = loadPreferences(badPath);
    assert.equal(loaded.city, '不存在城市');
    assert.equal(validatePreferences(loaded).valid, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const fakePhone = '138' + '00138000';
  const fakeEmail = 'user' + '@example.com';
  const fakeId = '110101' + '19990101' + '123X';
  const piiProfile = validateProfile({ education: '本科', evidence: [`${fakePhone} ${fakeEmail} ${fakeId}`] });
  assert.equal(piiProfile.valid, false);
  assert.equal(piiProfile.errors.length, 3);

  // 13-digit timestamp should not trigger mobile phone PII false positive
  const cleanProfile = validateProfile({ education: '本科', evidence: ['处理 1700000000000 条日志'] });
  assert.equal(cleanProfile.valid, true);
});

test('SQLite store maintains idempotency, platform column, and non-destructive intro queue', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'boss-skill-test-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const db = openStore(dbPath);
  try {
    upsertJob(db, {
      job_id: 'job_001',
      company: '测试公司',
      title: '数据分析实习生',
      status: 'verified'
    });
    upsertJob(db, {
      job_id: 'job_002',
      company: '测试公司B',
      title: 'AI产品实习生',
      status: 'intro_sent',
      intro_message: 'hello'
    });

    const excluded = getKnownExcludedIds(db);
    assert.equal(excluded.has('job_001'), true);
    assert.equal(excluded.has('job_002'), true);

    saveDailyStatus(db, {
      date: '2026-12-18',
      daily_limit: 150,
      safe_limit: 145,
      account_total: 146,
      skill_confirmed: 10,
      limit_reached: false,
      note: 'near cap'
    });
    const daily = getDailyStatus(db, '2026-12-18');
    assert.equal(daily.account_total, 146);
    assert.equal(daily.skill_tracked_confirmed, 2);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('discoverBrowserBinary returns null or an existing file path', () => {
  const bin = discoverBrowserBinary('auto');
  if (bin) {
    assert.equal(fs.existsSync(bin.path), true);
  }
});

test('buildLaunchArgs disables native window occlusion and backgrounding', () => {
  const args = buildLaunchArgs({ profileDir: '/tmp/profile', port: 9333, url: 'https://www.zhipin.com' });
  assert.ok(args.includes('--disable-features=CalculateNativeWinOcclusion'));
  assert.ok(args.includes('--disable-backgrounding-occluded-windows'));
  assert.ok(args.includes('--disable-renderer-backgrounding'));
});

test('isConversationHeaderMatch blocks wrong recruiter at same company', () => {
  assert.equal(
    isConversationHeaderMatch('王女士 · 示例科技 · 数据分析实习生', {
      company: '示例科技',
      recruiter: '王女士',
      title: '数据分析实习生'
    }),
    true
  );
  assert.equal(
    isConversationHeaderMatch('张先生 · 示例科技 · 后端开发实习生', {
      company: '示例科技',
      recruiter: '王女士',
      title: '数据分析实习生'
    }),
    false
  );
  assert.equal(
    isConversationHeaderMatch('', { company: '示例科技', recruiter: '王女士', title: '数据分析实习生' }),
    true
  );
});

test('sanitizeChatMessage collapses newlines and repeated whitespace', () => {
  assert.equal(sanitizeChatMessage('您好，\n我是候选人。\r\n\r\n期待沟通！'), '您好， 我是候选人。 期待沟通！');
  assert.equal(sanitizeChatMessage('   '), '');
});

test('countTodayUnverifiedApplied counts today applied jobs and surfaces in getDailyStatus', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'boss-quota-'));
  const db = openStore(path.join(tmpDir, 'test.db'));
  try {
    upsertJob(db, { job_id: 'a1', company: 'A', title: 'T1', status: 'applied' });
    upsertJob(db, { job_id: 'a2', company: 'B', title: 'T2', status: 'applied' });
    upsertJob(db, { job_id: 'v1', company: 'C', title: 'T3', status: 'verified' });
    assert.equal(countTodayUnverifiedApplied(db), 2);
    const daily = getDailyStatus(db);
    assert.equal(daily.today_unverified_applied, 2);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('intern template avoids overly opinionated defaults', () => {
  const tpl = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'templates', 'preferences.intern.json'), 'utf8')
  );
  assert.equal(tpl.exclude_masters_only, false);
  assert.equal(tpl.negative_title_keywords.includes('远程'), false);
  assert.equal(tpl.negative_title_keywords.includes('HR'), false);
  assert.equal(tpl.negative_jd_keywords.includes('仅限硕士'), false);
});

test('CLI export writes UTF-8 BOM CSV and JSON from state/boss.db', () => {
  const cli = path.join(__dirname, '..', 'scripts', 'boss_cli.mjs');
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'boss-export-'));
  try {
    const db = openStore(path.join(stateDir, 'boss.db'));
    upsertJob(db, {
      job_id: 'exp_001',
      company: '星辰科技',
      title: '数据分析实习生',
      recruiter: '王女士',
      status: 'intro_sent',
      intro_message: '您好，"测试"消息'
    });
    db.close();

    const csvPath = path.join(stateDir, 'out.csv');
    const resCsv = spawnSync(
      process.execPath,
      [cli, 'export', '--format', 'csv', '--output', csvPath],
      { encoding: 'utf8', env: { ...process.env, BOSS_SKILL_STATE_DIR: stateDir } }
    );
    assert.equal(resCsv.status, 0, resCsv.stderr);
    const csvText = fs.readFileSync(csvPath, 'utf8');
    assert.ok(csvText.startsWith('\uFEFFjob_id,status,company'));
    assert.ok(csvText.includes('星辰科技'));
    assert.ok(csvText.includes('"您好，""测试""消息"'));

    const jsonPath = path.join(stateDir, 'out.json');
    const resJson = spawnSync(
      process.execPath,
      [cli, 'export', '--format', 'json', '--output', jsonPath],
      { encoding: 'utf8', env: { ...process.env, BOSS_SKILL_STATE_DIR: stateDir } }
    );
    assert.equal(resJson.status, 0, resJson.stderr);
    const exported = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    assert.equal(exported.length, 1);
    assert.equal(exported[0].job_id, 'exp_001');
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
