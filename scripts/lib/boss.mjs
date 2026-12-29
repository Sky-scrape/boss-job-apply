import { sleep } from './cdp.mjs';

export function extractJobIdFromHref(href) {
  if (!href) return '';
  try {
    const u = new URL(String(href), 'https://www.zhipin.com');
    const last = u.pathname.split('/').filter(Boolean).pop() || '';
    return last.replace(/\.html$/i, '').trim();
  } catch {
    const m = String(href).match(/\/job_detail\/([^/?#.]+)/i);
    return m ? m[1].trim() : '';
  }
}

export async function detectPageBlock(session) {
  const info = await session.evaluate(`(() => {
    const url = String(location.href || '');
    const text = String(document.body ? document.body.innerText : '').slice(0, 6000);
    return { url, text };
  })()`);

  const url = String(info?.url || '');
  const text = String(info?.text || '');

  if (/verify-slider|safe\/verify|captcha/i.test(url) || /安全验证|滑动验证|人机验证|点击完成验证|账号存在异常|操作过于频繁|访问异常/.test(text)) {
    return { blocked: true, code: 'CAPTCHA_OR_RISK', detail: url || 'risk_control_text' };
  }

  if (/\/web\/user\//i.test(url) || (/扫码登录/.test(text) && /登录\/注册/.test(text))) {
    return { blocked: true, code: 'LOGIN_REQUIRED', detail: url || 'login_page' };
  }

  if (/今日沟通数已达上限|今天沟通次数已达上限|今日沟通已达上限|沟通次数已用完|已达今日上限/.test(text)) {
    return { blocked: true, code: 'DAILY_LIMIT', detail: 'boss_daily_limit_modal' };
  }

  return { blocked: false, code: '', detail: '' };
}

export async function scrapeSearchCards(session) {
  const cards = await session.evaluate(`(() => {
    return [...document.querySelectorAll('li.job-card-box')].map(li => {
      const links = [...li.querySelectorAll('a')];
      const titleEl = li.querySelector('a.job-name, a[href*="/job_detail/"]') || links[0];
      const companyEl = links.find(a => (a.href || '').includes('/gongsi/')) || li.querySelector('.company-name a, .company-name, .boss-name') || links[1];
      const salaryEl = li.querySelector('.job-salary, .salary');
      return {
        title: titleEl ? titleEl.innerText.trim() : '',
        company: companyEl ? companyEl.innerText.trim() : '',
        href: titleEl ? titleEl.href : '',
        salary: salaryEl ? salaryEl.innerText.trim() : '',
        text: li.innerText.trim()
      };
    });
  })()`);
  return Array.isArray(cards) ? cards : [];
}

export async function scrollSearchList(session) {
  const before = await session.evaluate(`document.querySelectorAll('li.job-card-box').length`);
  await session.evaluate(`(() => {
    window.scrollBy(0, Math.max(window.innerHeight * 0.9, 800));
    const containers = document.querySelectorAll('.search-job-result, .job-list-container, .rec-job-list');
    for (const el of containers) {
      if (el.scrollHeight > el.clientHeight) {
        el.scrollTop = el.scrollHeight;
      }
    }
  })()`);
  await sleep(1600);
  const after = await session.evaluate(`document.querySelectorAll('li.job-card-box').length`);
  return { before: Number(before || 0), after: Number(after || 0) };
}

export function evaluateCard(card, prefs, knownExcludedIds, seenKeys, knownCompanies = null) {
  const company = String(card?.company || '').trim();
  const title = String(card?.title || '').trim();
  const href = String(card?.href || '').trim();
  const text = String(card?.text || '').trim();
  const jobId = extractJobIdFromHref(href);
  const key = `${company}|${title}`;
  const companyLower = company.toLowerCase();

  if (!company || !title || !jobId) {
    return { ok: false, reason: 'missing_fields' };
  }
  if (knownExcludedIds && knownExcludedIds.has(jobId)) {
    return { ok: false, reason: 'already_known' };
  }
  if (seenKeys && seenKeys.has(key)) {
    return { ok: false, reason: 'duplicate_key' };
  }
  if (prefs?.allow_same_company_different_roles === false && knownCompanies && knownCompanies.has(companyLower)) {
    return { ok: false, reason: 'same_company_excluded' };
  }
  const skipCompanies = Array.isArray(prefs?.skip_companies) ? prefs.skip_companies : [];
  for (const sc of skipCompanies) {
    const s = String(sc || '').trim();
    if (s && companyLower.includes(s.toLowerCase())) {
      return { ok: false, reason: 'skip_company' };
    }
  }
  const mustContain = String(prefs?.title_must_contain || '').trim();
  if (mustContain && !title.includes(mustContain)) {
    return { ok: false, reason: 'missing_must_contain' };
  }
  const titleLower = title.toLowerCase();
  const negKeywords = Array.isArray(prefs?.negative_title_keywords) ? prefs.negative_title_keywords : [];
  for (const kw of negKeywords) {
    const k = String(kw || '').trim();
    if (k && titleLower.includes(k.toLowerCase())) {
      return { ok: false, reason: `negative_title:${k}` };
    }
  }
  const posKeywords = Array.isArray(prefs?.positive_title_keywords) ? prefs.positive_title_keywords : [];
  if (posKeywords.length > 0) {
    const matched = posKeywords.some((kw) => {
      const k = String(kw || '').trim();
      return k && titleLower.includes(k.toLowerCase());
    });
    if (!matched) {
      return { ok: false, reason: 'not_positive_title' };
    }
  }
  if (prefs?.exclude_masters_only === true && text.includes('硕士') && !text.includes('本科')) {
    return { ok: false, reason: 'masters_only' };
  }

  return { ok: true, jobId, company, title, href, text, key };
}

export function cleanRecruiterName(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const firstLine = s.split(/[\r\n]+/)[0].trim();
  return firstLine
    .replace(/(?:刚刚活跃|在线|今日活跃|昨日活跃|3日内活跃|本周活跃|本月活跃|近半年活跃|半年前活跃).*$/, '')
    .split(/\s+/)[0]
    .trim();
}

export function cleanJdText(raw, recruiter = '') {
  let text = String(raw || '').replace(/\r\n/g, '\n').trim();
  if (!text) return '';
  text = text
    .replace(/^(?:举报\s*|微信扫码分享\s*|职位描述\s*)+/g, '')
    .replace(/\n*(?:去App\s*\n*与BOSS随时沟通|前往App\s*\n*与BOSS随时沟通|工作地址[\s\S]*$|点击查看地图[\s\S]*$|查看更多信息\s*$)[\s\S]*$/g, '')
    .trim();
  if (recruiter) {
    const escaped = recruiter.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text.replace(new RegExp(`\\n+${escaped}(?:\\n[\\s\\S]*)?$`), '').trim();
  }
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

export async function clickCardAndReadDetail(session, jobId, expectedTitle = '') {
  const idLiteral = JSON.stringify(String(jobId));
  const prevSnapshot = await session.evaluate(`(() => {
    const box = document.querySelector('.job-detail-box');
    if (!box) return '';
    const titleEl = box.querySelector('.job-name, .name, h1, h2');
    const jdEl = box.querySelector('.job-detail-body .desc, .desc, .job-sec-text');
    return (titleEl ? titleEl.innerText.trim() : '') + '|' + (jdEl ? jdEl.innerText.trim().slice(0, 80) : '');
  })()`);

  const clickRes = await session.evaluate(`(() => {
    const id = ${idLiteral};
    const link = [...document.querySelectorAll('a[href*="/job_detail/"]')].find(a => (a.href || '').includes(id));
    if (!link) return 'JOB_NOT_FOUND';
    link.scrollIntoView({ block: 'center', behavior: 'instant' });
    link.click();
    return 'CLICKED';
  })()`);

  if (clickRes !== 'CLICKED') {
    return { status: clickRes || 'JOB_NOT_FOUND', buttonText: '', salary: '', recruiter: '', recruiterTitle: '', jdText: '' };
  }

  const expectedPrefix = String(expectedTitle || '').trim().slice(0, 10);
  let detail = null;
  await sleep(600);
  for (let attempt = 0; attempt < 12; attempt++) {
    detail = await session.evaluate(`(() => {
      const box = document.querySelector('.job-detail-box');
      if (!box) return { status: 'NO_DETAIL_PANE', detailTitle: '', buttonText: '', salary: '', recruiter: '', recruiterTitle: '', jdText: '' };
      const titleEl = box.querySelector('.job-name, .name, h1, h2');
      const btn = box.querySelector('.op-btn-chat');
      const jdEl = box.querySelector('.job-detail-body .desc, .desc, .job-sec-text') || box.querySelector('.job-detail-body');
      const salaryEl = box.querySelector('.job-salary, .salary');
      const recruiterEl = box.querySelector('.job-boss-info .name, .boss-name, .boss-info-attr');
      const recruiterTitleEl = box.querySelector('.job-boss-info .boss-info-attr, .boss-info-attr');
      const jdRaw = jdEl ? jdEl.innerText.trim() : box.innerText.trim();
      return {
        status: 'OK',
        detailTitle: titleEl ? titleEl.innerText.trim() : '',
        snapshot: (titleEl ? titleEl.innerText.trim() : '') + '|' + jdRaw.slice(0, 80),
        buttonText: btn ? btn.innerText.trim() : '',
        salary: salaryEl ? salaryEl.innerText.trim() : '',
        recruiter: recruiterEl ? recruiterEl.innerText.trim() : '',
        recruiterTitle: recruiterTitleEl ? recruiterTitleEl.innerText.trim() : '',
        jdText: jdRaw
      };
    })()`);

    if (detail && detail.status === 'OK') {
      const titleMatched = expectedPrefix && String(detail.detailTitle || '').includes(expectedPrefix);
      const changed = !prevSnapshot || detail.snapshot !== prevSnapshot;
      if (titleMatched || (changed && detail.jdText)) {
        break;
      }
    }
    await sleep(250);
  }

  if (!detail) {
    return { status: 'NO_DETAIL_PANE', buttonText: '', salary: '', recruiter: '', recruiterTitle: '', jdText: '' };
  }

  const recruiter = cleanRecruiterName(detail.recruiter);
  const jdText = cleanJdText(detail.jdText, recruiter);
  return { ...detail, recruiter, jdText };
}

export function evaluateJd(jdText, prefs, cardText = '') {
  const text = String(jdText || '');
  const textLower = text.toLowerCase();
  const negJd = Array.isArray(prefs?.negative_jd_keywords) ? prefs.negative_jd_keywords : [];
  for (const kw of negJd) {
    const k = String(kw || '').trim();
    if (k && textLower.includes(k.toLowerCase())) {
      return { ok: false, reason: `negative_jd:${k}`, flags: [] };
    }
  }

  const combined = `${String(cardText || '')}\n${text}`;
  const flags = [];
  const checkInternFlags = prefs?.enable_intern_flags !== false && (!prefs?.job_type || prefs.job_type === '实习');
  if (checkInternFlags) {
    if (/(?:6个月|六个月|半年)(?:以上|起)?/.test(combined)) {
      flags.push('6_months_commitment');
    }
    if (/(?:每周|一周)(?:至少|不少于)?\s*(?:出勤|到岗|实习|工作)?\s*(?:至少|不少于)?\s*5\s*天|5\s*天\s*\/\s*周|全勤|一周五天|每周五天/.test(combined)) {
      flags.push('5_days_per_week');
    }
  }

  return { ok: true, reason: '', flags };
}

export async function clickApplyButton(session) {
  const res = await session.evaluate(`(() => {
    const btn = document.querySelector('.job-detail-box .op-btn-chat');
    if (!btn) return 'NO_BUTTON';
    const txt = btn.innerText.trim();
    if (txt.includes('继续沟通')) return 'ALREADY_CONTACTED';
    btn.click();
    return 'CLICKED';
  })()`);

  if (res !== 'CLICKED') {
    return { status: String(res || 'NO_BUTTON'), confirmedHint: res === 'ALREADY_CONTACTED' };
  }

  await sleep(1800);
  const confirmedHint = await session.evaluate(`(() => {
    const txt = document.body ? document.body.innerText : '';
    const btn = document.querySelector('.job-detail-box .op-btn-chat');
    const btnTxt = btn ? btn.innerText.trim() : '';
    return txt.includes('已向BOSS发送消息') || btnTxt.includes('继续沟通');
  })()`);

  return { status: 'CLICKED', confirmedHint: Boolean(confirmedHint) };
}

export async function fetchFriendList(session, { scrollPasses = 2 } = {}) {
  const capture = await session.startNetworkCapture('getGeekFriendList');
  try {
    await session.navigate('https://www.zhipin.com/web/geek/chat', 2800);
    const vis = await session.evaluate('document.visibilityState');
    if (vis !== 'visible') {
      return {
        blocked: true,
        block: { blocked: true, code: 'CHAT_HIDDEN', detail: 'chat_window_not_visible' },
        friends: []
      };
    }
    const block = await detectPageBlock(session);
    if (block.blocked) {
      return { blocked: true, block, friends: [] };
    }

    for (let i = 0; i < scrollPasses; i++) {
      await session.evaluate(`(() => {
        const lists = document.querySelectorAll('.user-list, .friend-list, [class*="friend-list"], [class*="user-list"]');
        for (const el of lists) {
          if (el.scrollHeight > el.clientHeight) {
            el.scrollTop = el.scrollHeight;
          }
        }
      })()`);
      await sleep(1200);
    }

    const captured = capture.getCaptured();
    const seen = new Set();
    const friends = [];
    for (const item of captured) {
      try {
        const parsed = JSON.parse(item.body);
        const list = parsed?.zpData?.result || [];
        for (const f of list) {
          const key = String(f.encryptJobId || f.uid || f.securityId || JSON.stringify(f));
          if (seen.has(key)) continue;
          seen.add(key);
          friends.push(f);
        }
      } catch {}
    }
    return { blocked: false, block: null, friends };
  } finally {
    capture.stop();
  }
}

export function isConversationHeaderMatch(headerText, { company = '', recruiter = '', title = '' } = {}) {
  const header = String(headerText || '').trim();
  if (!header) return true;
  const comp = String(company || '').trim();
  const rec = String(recruiter || '').trim();
  const titlePrefix = String(title || '').trim().slice(0, 6);

  if (rec && !header.includes(rec)) {
    if (!(titlePrefix && header.includes(titlePrefix))) {
      return false;
    }
  }
  if (comp && !header.includes(comp) && (!rec || !header.includes(rec))) {
    return false;
  }
  return true;
}

export function sanitizeChatMessage(message) {
  return String(message || '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export async function selectConversationInChat(session, { company, recruiter, title }) {
  const clearSearchInput = async () => {
    await session.evaluate(`(() => {
      const input = document.querySelector('input.boss-search-input, input[placeholder*="搜索30天内"]');
      if (!input || !input.value) return false;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(input, '');
      else input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
  };

  const searchInChat = async (keyword) => {
    const kwLit = JSON.stringify(String(keyword || '').trim());
    if (!keyword || !String(keyword).trim()) return false;
    return session.evaluate(`(() => {
      const input = document.querySelector('input.boss-search-input, input[placeholder*="搜索30天内"]');
      if (!input) return false;
      input.focus();
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(input, ${kwLit});
      else input.value = ${kwLit};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
  };

  const findAndClick = async () => {
    const params = JSON.stringify({
      company: String(company || '').trim(),
      recruiter: String(recruiter || '').trim(),
      title: String(title || '').trim()
    });
    const pos = await session.evaluate(`(() => {
      const { company, recruiter, title } = ${params};
      const items = [...document.querySelectorAll('li.friend-content, .friend-content, .user-list li, [role="listitem"]')];
      let companyMatches = 0;
      for (const el of items) {
        const txt = (el.innerText || '').trim();
        if (company && txt.includes(company)) companyMatches++;
      }
      let best = null;
      let bestScore = 0;
      for (const el of items) {
        const txt = (el.innerText || '').trim();
        if (!txt) continue;
        let score = 0;
        if (company && txt.includes(company)) score += 4;
        if (recruiter && txt.includes(recruiter)) score += 3;
        if (title && txt.includes(title.slice(0, 8))) score += 2;
        if (score > bestScore) {
          bestScore = score;
          best = el;
        }
      }
      const minScore = companyMatches > 1 && (recruiter || title) ? 6 : 4;
      if (!best || bestScore < minScore) return null;
      best.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const rect = best.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, bestScore };
    })()`);
    if (!pos) return false;
    await session.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: pos.x,
      y: pos.y,
      button: 'left',
      clickCount: 1
    });
    await session.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: pos.x,
      y: pos.y,
      button: 'left',
      clickCount: 1
    });
    return true;
  };

  let usedSearch = false;
  let clicked = await findAndClick();
  if (!clicked && company) {
    usedSearch = await searchInChat(company);
    if (usedSearch) {
      await sleep(1100);
      clicked = await findAndClick();
    }
  }
  if (!clicked && recruiter) {
    const searchedRecruiter = await searchInChat(recruiter);
    if (searchedRecruiter) {
      usedSearch = true;
      await sleep(1100);
      clicked = await findAndClick();
    }
  }

  if (!clicked) {
    if (usedSearch) await clearSearchInput();
    return { opened: false, reason: 'CONVERSATION_NOT_FOUND' };
  }

  await sleep(1000);
  if (usedSearch) {
    await clearSearchInput();
  }

  const check = await session.evaluate(`(() => {
    const hasInput = !!document.querySelector('#chat-input');
    const header = document.querySelector('.chat-conversation .top-info, .conversation-hd, .base-info, .position-content');
    return { hasInput, headerText: header ? (header.innerText || '').trim() : '' };
  })()`);

  if (!check?.hasInput) {
    return { opened: false, reason: 'CHAT_OPEN_FAILED' };
  }
  if (!isConversationHeaderMatch(check.headerText, { company, recruiter, title })) {
    return { opened: false, reason: 'CONVERSATION_MISMATCH' };
  }
  return { opened: true, reason: '' };
}

export async function hasSentIntroMessage(session, message) {
  const msgLit = JSON.stringify(String(message || ''));
  return session.evaluate(`(() => {
    const normalize = (value) => String(value || '')
      .replace(/\\s+/g, '')
      .replace(/[，。！？、；：,.!?;:]/g, '');
    const target = normalize(${msgLit});
    if (!target) return false;
    const nodes = [...document.querySelectorAll('.message-item.item-myself .message-content, .message-item.item-myself')];
    for (const node of nodes) {
      const text = normalize(node.innerText || '');
      if (text && text.includes(target)) return true;
    }
    return false;
  })()`);
}

export async function sendChatMessage(session, message) {
  const cleanMessage = sanitizeChatMessage(message);
  if (!cleanMessage) return { sent: false, status: 'EMPTY_MESSAGE' };

  const inputPos = await session.evaluate(`(() => {
    const input = document.querySelector('#chat-input');
    if (!input) return null;
    input.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    input.focus();
    const rect = input.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`);
  if (!inputPos) return { sent: false, status: 'NO_INPUT' };

  await session.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: inputPos.x,
    y: inputPos.y,
    button: 'left',
    clickCount: 1
  });
  await session.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: inputPos.x,
    y: inputPos.y,
    button: 'left',
    clickCount: 1
  });
  const selectAllModifiers = process.platform === 'darwin' ? 4 : 2;
  await session.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'a',
    code: 'KeyA',
    windowsVirtualKeyCode: 65,
    nativeVirtualKeyCode: 65,
    modifiers: selectAllModifiers
  });
  await session.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'a',
    code: 'KeyA',
    windowsVirtualKeyCode: 65,
    nativeVirtualKeyCode: 65,
    modifiers: selectAllModifiers
  });
  await session.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Backspace',
    code: 'Backspace',
    windowsVirtualKeyCode: 8,
    nativeVirtualKeyCode: 8
  });
  await session.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Backspace',
    code: 'Backspace',
    windowsVirtualKeyCode: 8,
    nativeVirtualKeyCode: 8
  });
  await session.send('Input.insertText', { text: cleanMessage });

  await sleep(300);
  const insertState = await session.evaluate(`(() => {
    const input = document.querySelector('#chat-input');
    const btn = document.querySelector('button.btn-send');
    return {
      text: input ? (input.innerText || '').trim() : '',
      hasButton: Boolean(btn),
      enabled: Boolean(btn) && !btn.disabled && !String(btn.className || '').includes('disabled')
    };
  })()`);
  if (!insertState.hasButton) return { sent: false, status: 'NO_SEND_BUTTON' };
  if (!insertState.enabled) return { sent: false, status: 'INSERTED_DISABLED' };
  if (!insertState.text) return { sent: false, status: 'INSERT_FAILED' };

  await session.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13
  });
  await session.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13
  });

  const snippetLit = JSON.stringify(cleanMessage.slice(0, 16));
  let acked = false;
  for (let i = 0; i < 5; i++) {
    await sleep(400);
    acked = await session.evaluate(`(() => {
      const input = document.querySelector('#chat-input');
      const inputCleared = !input || !(input.innerText || input.value || '').trim();
      const chatArea = document.querySelector('.chat-message, .message-content, .chat-record');
      const snippetFound = chatArea ? (chatArea.innerText || '').includes(${snippetLit}) : false;
      return inputCleared || snippetFound;
    })()`);
    if (acked) break;
  }

  return acked ? { sent: true, status: 'SENT' } : { sent: false, status: 'ACK_FAILED' };
}

export function isRejectionMessage(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  return /不太合适|不合适|暂不匹配|不太匹配|已招满|岗位已关闭|停止招聘|暂不符合|遗憾.*不|感谢投递.*暂不|目前暂无合适/.test(s);
}

export function classifyConversationMessage(text) {
  const s = String(text || '').trim();
  if (!s) return 'empty';
  if (isRejectionMessage(s)) return 'rejected';
  if (/约个?面试|安排面试|面试时间|腾讯会议|飞书会议|线上面试|视频面试|初面|复面|一面|二面|简历通过|进入面试/.test(s)) {
    return 'interview_invite';
  }
  if (/附件简历|发一份简历|发份简历|发我一份简历|发个简历|简历发|看下简历|加个?微信|方便留个微信|留一下联系方式|方便发.*简历/.test(s)) {
    return 'resume_request';
  }
  return 'other';
}
