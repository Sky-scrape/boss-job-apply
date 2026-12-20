# Job Matching Rules

The operational source of truth is `state/preferences.json` (paired with `state/profile.json`). Use `templates/preferences.<preset>.json` as starting points for `intern`, `campus`, or `experienced` searches.

## Candidate profile (`state/profile.json`)

Keep a sanitized, non-PII summary in `state/profile.json`:
- `name`: display name (or surname + title if preferred).
- `education`: school, degree, major, graduation year (or years of experience).
- `availability`: start date / notice period / weekly days available.
- `certifications_and_languages`: relevant credentials or language levels.
- `skills`: categorized technical and domain skills.
- `evidence`: 2–5 quantifiable project, internship, or work bullets.

Never store phone numbers, email addresses, ID numbers, passwords, or cookies in `state/profile.json`.

## Filtering stages

### 1. Card-level filtering (`evaluateCard`)

Runs on search result cards (`li.job-card-box`) before opening the detail pane:
- Excludes job IDs already recorded as `applied`, `verified`, `intro_queued`, `intro_sent`, `intro_failed`, `skipped`, or `rejected` in `state/boss.db`.
- Deduplicates `company|title` within the same batch.
- When `allow_same_company_different_roles` is `false`, excludes companies already contacted or applied to in `state/boss.db` or earlier in the current batch.
- Skips companies matching `skip_companies` (case-insensitive substring match).
- Requires `title_must_contain` when non-empty (e.g. `"实习"` for internships; leave empty for full-time roles).
- Rejects titles matching `negative_title_keywords`.
- Requires at least one match in `positive_title_keywords` (when non-empty).
- Optionally skips cards mentioning `硕士` without `本科` only when `exclude_masters_only` is `true`.

### 2. JD-level filtering & soft flags (`evaluateJd`)

Runs after clicking a card and reading `.job-detail-box`:
- Skips the job (`status = 'skipped'`) if `jdText` contains any entry in `negative_jd_keywords` (e.g., wrong graduation cohort, strict degree mismatch, unpaid/training-fee red flags).
- When `job_type` is `"实习"` and `enable_intern_flags` is `true`, tags commitment notices in `Flags` (`6_months_commitment`, `5_days_per_week`) so the user can review workload expectations without silently dropping good roles.

## City resolution

`state/preferences.json` accepts Chinese city names (`北京`, `上海`, `广州`, `深圳`, `杭州`, `成都`, `南京`, `苏州`, `武汉`, `西安`, etc.). If `city_code` is omitted, `resolveCityCode` automatically maps the city name to BOSS's numeric code.

## Daily limit & batching

- Recommended batch size: `15–20` (`batch_size`).
- `roles_per_query`: default `2` to spread applications across multiple target queries.
- Same company with different suitable roles is allowed (`allow_same_company_different_roles: true`); exact `job_id` duplicates are always blocked by SQLite primary key.
- Observed BOSS daily cap is `150`; `safe_daily_limit` defaults to `145` as an early-stop buffer.
