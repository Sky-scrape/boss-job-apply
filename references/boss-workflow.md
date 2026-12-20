# BOSS Workflow Notes

## Browser setup (Cross-platform CDP)

This skill connects to a visible Chromium-based browser (Microsoft Edge or Google Chrome) over the Chrome DevTools Protocol (default port `9333`) using Node's built-in `WebSocket` and `fetch`.

Recommended: launch or attach using the built-in launcher, which locates Edge/Chrome automatically on Windows, macOS, and Linux and creates an isolated user-data directory under `state/browser-profile`:

```bash
node scripts/boss_cli.mjs launch --port 9333 --browser auto
```

Overrides:
- Set `BOSS_BROWSER_PATH` to point to a custom Edge/Chrome/Chromium executable.
- Set `preferences.browser` (`auto`, `edge`, or `chrome`) to enforce a specific browser.
- Set `BOSS_SKILL_STATE_DIR` to store `boss.db`, `preferences.json`, `profile.json`, and browser profiles outside the skill folder.

The user completes login and any verification in the visible window. Never request passwords, SMS codes, or bypass verification.

## Useful URLs

- Home: `https://www.zhipin.com`
- Login: `https://www.zhipin.com/web/user/?ka=header-login`
- Resume: `https://www.zhipin.com/web/geek/resume`
- Job search: `https://www.zhipin.com/web/geek/job?query=<urlencoded>&city=<city_code>`
- Conversation list: `https://www.zhipin.com/web/geek/chat`

## Search result & detail DOM

- Search cards: `li.job-card-box` (title link `a.job-name` or `a[href*="/job_detail/"]`, company link `a[href*="/gongsi/"]`).
- Detail pane: `.job-detail-box`.
- JD body: `.job-detail-box .job-detail-body .desc` (sanitized by `cleanJdText`).
- Recruiter info: `.job-detail-box .job-boss-info .name` (sanitized by `cleanRecruiterName`).
- Greeting button: `.job-detail-box .op-btn-chat` (shows `立即沟通` before applying or `继续沟通` if already contacted).

Clicking `.op-btn-chat` may display `已向BOSS发送消息`, but only the conversation-list API is treated as delivery proof.

## Conversation-list verification

Loading `/web/geek/chat` triggers:

```text
POST /wapi/zprelation/friend/getGeekFriendList.json
```

`scripts/boss_cli.mjs verify` enables CDP `Network` capture, loads `/web/geek/chat`, scrolls the conversation list (`--scroll-passes`), parses `responseBody.zpData.result`, and matches `target.Fragment` against `encryptJobId`.

Key fields returned per conversation:
- `brandName` (company)
- `name` (recruiter)
- `encryptJobId` (matches the `.html`-stripped job detail URL fragment)
- `lastMsg` (used by `sync-rejections` to detect explicit HR declines)
- `jobId`

## Safety mechanisms & failure modes

- **Daily limit & safe watermark**: `apply` stops before touching the browser when `limit_reached` is true or today's count reaches `safe_daily_limit` (default `145` vs. `150` observed cap).
- **Rate-limit / captcha detection**: `detectPageBlock` checks URLs and visible text for sliders, captchas, login redirects, and daily-limit modals; any hit halts the run immediately.
- **Circuit breaker & exponential backoff**: transient click/detail failures back off exponentially (`6s -> 12s -> 24s...` with jitter) and abort if `circuit_breaker_threshold` consecutive failures occur.
- **Chat page hidden (`CHAT_HIDDEN`)**: BOSS redirects `/web/geek/chat` if the page becomes hidden (e.g., window minimized or switched to another tab in the controlled browser). Browsers started via `launch` pass `--disable-features=CalculateNativeWinOcclusion`, `--disable-backgrounding-occluded-windows`, and `--disable-renderer-backgrounding`, and `send-intros` enables CDP `Emulation.setFocusEmulationEnabled`, so the controlled browser can stay **behind other windows** while you work as long as it is **not minimized** and BOSS remains its active tab. `fetchFriendList` (`verify`, `inbox`, `sync-rejections`) and `send-intros` still check `document.visibilityState === 'visible'` and stop immediately with `CHAT_HIDDEN` without consuming intro retry counts or misclassifying jobs as `MISSING`. Never use OS-level focus-stealing or topmost APIs/commands to fix this condition; stop and ask the user to restore the controlled browser window.
- **Repeated `MISSING` in `verify`**: after 2 `verify` passes without appearing in `getGeekFriendList`, the job is marked `skipped` (`missing_after_verify_retry`) to avoid endless retries.
- **Intro retry cap (`max_intro_retries`)**: persistent non-environmental intro failures (e.g. `CONVERSATION_NOT_FOUND`, `CONVERSATION_MISMATCH`, `ACK_FAILED`) move from `intro_queued` to `intro_failed` after `max_intro_retries` attempts (default `3`), keeping `pending-intros.json` clean.
