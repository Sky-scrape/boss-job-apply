---
name: boss-job-apply
description: Run and continue BOSS直聘 (zhipin.com) job-search and application workflows in the user's real Chromium browser (Edge or Chrome): filter roles, batch apply safely, verify delivered conversations via API, send tailored JD-specific intros, track daily limits in SQLite, and resume without duplicate job IDs. Use whenever the user mentions BOSS直聘, boss, 投简历, 海投, 招聘沟通, 继续投递, or asks to automate or audit BOSS applications.
---

# BOSS直聘批量投递 (boss-job-apply)

## Scope

Use this skill to:

- Initialize and manage user job-search preferences and sanitized resume evidence in `state/`.
- Launch or connect to a logged-in Chromium browser (Edge or Chrome) via CDP.
- Search jobs on BOSS直聘, inspect full JDs, filter out hard mismatches, and apply in controlled batches.
- Verify which applications actually reached the BOSS conversation list (`getGeekFriendList`).
- Generate and send short JD-specific follow-up introductions with delivery ACK checks.
- Track full job lifecycle (`discovered -> applied -> verified -> intro_queued -> intro_sent`, plus `skipped` / `rejected`) in `state/boss.db` so repeated runs never duplicate job IDs.
- Stop immediately on user request, daily safe limit, captcha/risk control, or repeated failures.

## First-Run Onboarding

When `state/preferences.json` or `state/profile.json` is missing:

1. Ask the user to **upload their resume file** first (PDF, Word `.docx`, Markdown, or plain text). Do not ask the user to type a summary. If the file is a scanned/image PDF with no text layer, ask the user to paste the resume text instead.
2. Read the uploaded resume and extract the evidence needed for `state/profile.json`:
   - Education (degree/major, school), graduation year (or years of experience), core skills, certifications/languages, and 2–5 quantifiable project/work highlights.
   - Strip all PII before writing anything to `state/`: never store phone numbers, email, ID numbers, or home address, and never copy the raw resume (which may contain PII) into `state/` — keep only the sanitized `state/profile.json`.
   - The same skills and quantified evidence feed the tailored HR introductions later (`references/hr-intro.md`), so capture concrete, measurable highlights rather than generic descriptions.
3. After extraction, ask the user only for the specific gaps — at minimum: target city, job type (`实习` / `校招` / `社招`), target roles, and any dealbreakers (e.g. excluded industries, degree limits, companies). Don't re-ask what the resume already answers.
4. Bootstrap the state directory with an explicit preset, city, and target queries:

   ```bash
   node scripts/boss_cli.mjs init --preset intern --city "<目标城市>" --queries "<岗位关键词1>,<岗位关键词2>"
   ```

   - `--preset`, `--city`, and `--queries` are all required; `init` never falls back to a default city or example search terms, and resets `positive_title_keywords` to `[]` so non-template job families are never silently filtered out.
   - Presets available under `templates/`: `intern`, `campus`, `experienced`.
   - For cities not in the built-in mapping, pass `--city-code <BOSS城市码>` explicitly; unknown city names fail with the supported list instead of silently defaulting.
5. Write the sanitized resume evidence into `state/profile.json` (replacing the placeholder) and tailor `state/preferences.json` (`positive_title_keywords`, `negative_title_keywords`, `negative_jd_keywords`, `skip_companies`, `allow_same_company_different_roles`; set `exclude_masters_only: true` and degree exclusions only if the candidate is an undergraduate).
6. Run `node scripts/boss_cli.mjs doctor --offline` to validate configuration schemas (PII in `profile.json` such as phone/email/ID number fails validation).

## Guardrails

- Never ask for the user's password, SMS verification code, or QR login credentials. The user completes login and verification in the visible browser window.
- Never bypass captchas, sliders, risk controls, or platform limits.
- Never steal focus or make the browser topmost with OS-level APIs or commands (`SetForegroundWindow`, `SwitchToThisWindow`, `SetWindowPos` with `HWND_TOPMOST`, `ShowWindow`, `AppActivate`, `xdotool windowactivate`, `osascript activate`, etc.). If `send-intros` returns `CHAT_HIDDEN`, stop and ask the user to bring the controlled browser window to the foreground.
- Prefer `preferences.browser` (`auto`, `edge`, or `chrome`). Before any BOSS action, verify `/json/version` matches the configured browser preference.
- Do not claim an application succeeded solely because a button was clicked. Always verify via the BOSS conversation list API.
- Before sending any intro, inspect the opened conversation's existing self-sent messages. If the same normalized message already exists, mark it `intro_sent` and skip with `SKIP_ALREADY_IN_CHAT`; never send a duplicate.
- Count confirmed deliveries, not raw clicks. Respect `safe_daily_limit` (default `145` before BOSS's observed `150` daily cap) and stop immediately when `limit_reached` or any risk/captcha screen appears.
- Keep batches to 15–20 jobs (`batch_size`), then verify and send tailored intros before starting the next batch.
- Keep `state/preferences.json` as the single source of truth for search queries, positive/negative keywords, JD exclusion rules, and company blacklists. When the user changes preferences in chat, update `state/preferences.json` first before running scripts.
- Do not store phone numbers, email addresses, passwords, cookies, or tokens in `state/` or chat output.

## Workflow

1. Run `node scripts/boss_cli.mjs status` (and `doctor --offline` if unsure about config) to inspect today's quota and tracked state in `state/boss.db`.
2. Ensure the controlled browser is running on port `9333`:
   - Run `node scripts/boss_cli.mjs launch` (auto-detects Edge/Chrome on Windows, macOS, and Linux, or attaches if port `9333` is already open).
   - If the BOSS session is logged out, navigate to BOSS in the visible window and ask the user to log in.
3. Optional: read the user's online BOSS resume (`https://www.zhipin.com/web/geek/resume`) only to refresh `state/profile.json` (strip all contact PII).
4. Run `node scripts/boss_cli.mjs apply --limit 10 --dry-run` when the user wants to preview candidates first, or omit `--dry-run` to apply in a single pass.
   - Single-pass pipeline: navigates once per query, auto-scrolls when needed, opens `.job-detail-box` to capture full JD + recruiter name, filters against `negative_jd_keywords`, and tags intern commitments (`5_days_per_week`, `6_months_commitment`) when `job_type` is `实习`.
   - Results are written to `state/last-batch.json` and persisted to `state/boss.db`.
5. Run `node scripts/boss_cli.mjs verify --batch state/last-batch.json`.
   - Captures `getGeekFriendList` across scroll passes, updates `state/boss.db` (`verified`) and `state/applied-job-ids.txt`, auto-skips jobs missing after repeated verification, and exports `state/confirmed-batch.json` with full `JdText` and `Recruiter`.
6. Read `state/confirmed-batch.json` and `state/profile.json`, generate a tailored 80–140 Chinese-character intro per job following `references/hr-intro.md`, write to `state/intro-messages.json`, and run `node scripts/boss_cli.mjs send-intros --messages state/intro-messages.json` (or omit `--messages` / pass `--pending-only` to drain historical `intro_queued` items).
   - Before typing each intro, the CLI checks the opened conversation's sent-message history for the same normalized text and skips it with `SKIP_ALREADY_IN_CHAT` if already present.
   - Keep the controlled browser **unminimized** with BOSS as its active tab during `verify`, `send-intros`, `inbox`, and `sync-rejections` (windows launched via `launch` disable native window occlusion and enable CDP focus emulation during `send-intros`, so the browser can stay behind other windows while you work; only minimizing the window or switching away from the BOSS tab triggers `CHAT_HIDDEN`). Unsent items remain safely queued in `state/boss.db` and `state/pending-intros.json` up to `max_intro_retries` (default `3`, after which persistent failures move to `intro_failed`; `CHAT_HIDDEN` does not consume retries).
   - If `CHAT_HIDDEN` is returned, do not auto-focus, bring-to-front, or topmost the window. Stop and ask the user to make the controlled browser window visible, then resume from the queue.
7. Optionally run `node scripts/boss_cli.mjs inbox --sync-rejections` (or `sync-rejections`) to surface HR interview invites / resume requests and mark explicit HR declines as `rejected`.
8. Report clearly to the user:
   - Newly confirmed delivered jobs and any soft commitment flags (`5_days_per_week`, `6_months_commitment`).
   - Tailored intros `SENT` vs. `pending` (`intro_queued`) vs. `intro_failed`.
   - Missed/skipped/rejected jobs, filtering funnel stats (`FilterStats`), and reason.
   - Today's quota usage (`account_total` / `safe_limit` / `daily_limit`) and total confirmed count tracked by the skill.
   - Any stop condition hit (`DAILY_LIMIT_REACHED`, `CAPTCHA_OR_RISK`, `CIRCUIT_BREAKER`, `CHAT_HIDDEN`).

## CLI Commands

Primary cross-platform CLI (requires Node.js >= 22.5, zero third-party npm dependencies). Run commands from the skill root directory (or invoke `boss-job-apply` if linked globally via `npm link`):

```bash
node scripts/boss_cli.mjs help
node scripts/boss_cli.mjs launch [--port 9333] [--browser auto|edge|chrome]
node scripts/boss_cli.mjs init --preset <intern|campus|experienced> --city <城市> --queries "<关键词1,关键词2>" [--city-code <BOSS城市码>] [--force]
node scripts/boss_cli.mjs doctor [--port 9333] [--offline]
node scripts/boss_cli.mjs status
node scripts/boss_cli.mjs apply [--limit 20] [--dry-run] [--port 9333] [--tab <id>]
node scripts/boss_cli.mjs verify [--batch state/last-batch.json] [--scroll-passes 2]
node scripts/boss_cli.mjs send-intros [--messages state/intro-messages.json] [--pending-only] [--include-pending] [--dry-run]
node scripts/boss_cli.mjs inbox [--scroll-passes 3] [--sync-rejections]
node scripts/boss_cli.mjs sync-rejections [--scroll-passes 3]
node scripts/boss_cli.mjs export [--format csv|json] [--output state/jobs-export.csv]
node scripts/boss_cli.mjs lint-repo
```

Windows PowerShell wrappers remain available under `scripts/` (`doctor.ps1`, `apply_dynamic.ps1`, `verify_delivered.ps1`, `send_intro_messages.ps1`).

## State & Data Layout

All user-specific runtime data lives inside `state/` (ignored by `.gitignore`; override location via `BOSS_SKILL_STATE_DIR`):

- `state/boss.db`: SQLite single source of truth (`jobs`, `daily_stats`, `runs` tables).
- `state/preferences.json`: search queries, city, browser preference, keyword rules, JD exclusions, throttling, and safe daily limits.
- `state/profile.json`: non-PII candidate resume highlights used for tailored intros.
- `state/last-batch.json` & `state/confirmed-batch.json`: latest batch and verified deliveries with full JD & recruiter info.
- `state/intro-messages.json`, `state/pending-intros.json`, `state/intro-send-log.json`: intro queue and send logs.
- `state/applied-job-ids.txt`, `state/skip-job-ids.txt`, `state/daily-status.json`: compatibility exports synced automatically from `state/boss.db`.

## References

- `references/boss-workflow.md`: CDP browser launch, BOSS URLs, DOM selectors, conversation API verification, and failure troubleshooting.
- `references/job-matching.md`: preset matching guidelines, exclusion strategies, and soft commitment flags.
- `references/hr-intro.md`: structure, rules, and templates for 80–140 Chinese-character job-specific introductions.
