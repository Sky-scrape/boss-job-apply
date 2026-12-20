import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function randomInt(min, max) {
  const lo = Math.ceil(Number(min));
  const hi = Math.floor(Number(max));
  if (hi <= lo) return lo;
  return Math.floor(Math.random() * (hi - lo + 1)) + lo;
}

export async function jitterSleep(minMs, maxMs) {
  const ms = randomInt(minMs, maxMs);
  await sleep(ms);
  return ms;
}

export function backoffDelayMs(attempt, baseMs = 6000, capMs = 120000) {
  const exp = Math.min(capMs, baseMs * Math.pow(2, Math.max(0, attempt - 1)));
  return randomInt(Math.floor(exp * 0.8), Math.floor(exp * 1.2));
}

export function discoverBrowserBinary(preference = 'auto') {
  const envOverride = String(process.env.BOSS_BROWSER_PATH || '').trim();
  if (envOverride && fs.existsSync(envOverride)) {
    return { path: envOverride, kind: /msedge|edge/i.test(envOverride) ? 'edge' : 'chrome' };
  }

  const pref = String(preference || 'auto').toLowerCase();
  const platform = process.platform;
  const candidates = [];

  if (platform === 'win32') {
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');

    const edgePaths = [
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(local, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    ];
    const chromePaths = [
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe')
    ];
    if (pref === 'chrome') {
      candidates.push(...chromePaths.map((p) => ({ path: p, kind: 'chrome' })));
    } else if (pref === 'edge') {
      candidates.push(...edgePaths.map((p) => ({ path: p, kind: 'edge' })));
    } else {
      candidates.push(
        ...edgePaths.map((p) => ({ path: p, kind: 'edge' })),
        ...chromePaths.map((p) => ({ path: p, kind: 'chrome' }))
      );
    }
  } else if (platform === 'darwin') {
    const edgePaths = ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'];
    const chromePaths = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium'
    ];
    if (pref === 'chrome') {
      candidates.push(...chromePaths.map((p) => ({ path: p, kind: 'chrome' })));
    } else if (pref === 'edge') {
      candidates.push(...edgePaths.map((p) => ({ path: p, kind: 'edge' })));
    } else {
      candidates.push(
        ...chromePaths.map((p) => ({ path: p, kind: 'chrome' })),
        ...edgePaths.map((p) => ({ path: p, kind: 'edge' }))
      );
    }
  } else {
    const edgePaths = ['/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable'];
    const chromePaths = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
    if (pref === 'chrome') {
      candidates.push(...chromePaths.map((p) => ({ path: p, kind: 'chrome' })));
    } else if (pref === 'edge') {
      candidates.push(...edgePaths.map((p) => ({ path: p, kind: 'edge' })));
    } else {
      candidates.push(
        ...chromePaths.map((p) => ({ path: p, kind: 'chrome' })),
        ...edgePaths.map((p) => ({ path: p, kind: 'edge' }))
      );
    }
  }

  for (const c of candidates) {
    if (fs.existsSync(c.path)) return c;
  }
  return null;
}

export async function assertBrowser(port = 9333, browserPreference = 'auto') {
  const url = `http://127.0.0.1:${port}/json/version`;
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(4000) });
  } catch (err) {
    throw new Error(
      `Cannot reach browser CDP on port ${port} (${err.message}). Run "node scripts/boss_cli.mjs launch" or launch Edge/Chrome with --remote-debugging-port=${port}.`
    );
  }
  if (!res.ok) {
    throw new Error(`Browser CDP /json/version returned HTTP ${res.status} on port ${port}.`);
  }
  const version = await res.json();
  const browser = String(version.Browser || '');
  const pref = String(browserPreference || 'auto').toLowerCase();

  if (pref === 'edge' && !/^Edg\//.test(browser)) {
    throw new Error(`Port ${port} is not Microsoft Edge (Browser=${browser}). Update preferences.browser or launch Edge on port ${port}.`);
  }
  if (pref === 'chrome' && !/^Chrome\//.test(browser)) {
    throw new Error(`Port ${port} is not Google Chrome (Browser=${browser}). Update preferences.browser or launch Chrome on port ${port}.`);
  }
  if (!/^(?:Edg|Chrome|Chromium|HeadlessChrome)\//.test(browser)) {
    throw new Error(`Port ${port} returned unsupported CDP browser "${browser}".`);
  }
  return version;
}

export function buildLaunchArgs({ profileDir, port = 9333, url = 'https://www.zhipin.com' }) {
  return [
    `--user-data-dir=${profileDir}`,
    `--remote-debugging-port=${port}`,
    '--disable-sync',
    '--disable-extensions',
    '--disable-features=CalculateNativeWinOcclusion',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--no-first-run',
    '--no-default-browser-check',
    '--new-window',
    url
  ];
}

export async function launchBrowser({
  port = 9333,
  browser = 'auto',
  profileDir = '',
  url = 'https://www.zhipin.com'
} = {}) {
  try {
    const existing = await assertBrowser(port, browser);
    return { launched: false, version: existing, binary: null, profileDir };
  } catch {}

  const bin = discoverBrowserBinary(browser);
  if (!bin) {
    throw new Error(
      `Could not locate a Chromium browser (preference=${browser}). Set BOSS_BROWSER_PATH or install Edge/Chrome.`
    );
  }

  const effectiveProfile = profileDir || path.join(os.homedir(), '.boss-job-apply-profile');
  fs.mkdirSync(effectiveProfile, { recursive: true });

  const args = buildLaunchArgs({ profileDir: effectiveProfile, port, url });

  const child = spawn(bin.path, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: false
  });
  child.unref();

  for (let i = 0; i < 20; i++) {
    await sleep(500);
    try {
      const version = await assertBrowser(port, browser);
      return { launched: true, version, binary: bin.path, kind: bin.kind, profileDir: effectiveProfile };
    } catch {}
  }

  throw new Error(`Launched ${bin.path} on port ${port}, but CDP did not become ready within 10s.`);
}

export async function listTargets(port = 9333) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) {
    throw new Error(`Browser CDP /json/list returned HTTP ${res.status} on port ${port}.`);
  }
  const list = await res.json();
  return Array.isArray(list) ? list : [];
}

export async function resolveTarget(port = 9333, preferredTabId = '') {
  for (let i = 0; i < 5; i++) {
    const targets = await listTargets(port);
    const pages = targets.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (preferredTabId) {
      const matched = pages.find(
        (t) => t.id === preferredTabId || String(t.id || '').toLowerCase().startsWith(preferredTabId.toLowerCase())
      );
      if (matched) return matched;
    }
    const bossPage = pages.find((t) => String(t.url || '').includes('zhipin.com'));
    if (bossPage) return bossPage;
    if (pages.length > 0) return pages[0];
    await sleep(1500);
  }
  throw new Error(`No active page tab found on CDP port ${port}. Open BOSS in the controlled browser first.`);
}

export class CdpSession {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
  }

  async connect(timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      const timer = setTimeout(() => {
        reject(new Error(`CDP WebSocket connect timeout (${timeoutMs}ms)`));
        try {
          ws.close();
        } catch {}
      }, timeoutMs);

      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });

      ws.addEventListener('error', (ev) => {
        clearTimeout(timer);
        reject(new Error(`CDP WebSocket error: ${ev?.message || 'connection failed'}`));
      });

      ws.addEventListener('close', () => {
        this.closed = true;
        for (const [, entry] of this.pending) {
          clearTimeout(entry.timer);
          entry.reject(new Error('CDP WebSocket closed'));
        }
        this.pending.clear();
      });

      ws.addEventListener('message', (ev) => {
        let msg;
        try {
          msg = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        if (msg.id && this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) {
            entry.reject(new Error(`CDP ${entry.method}: ${msg.error.message || JSON.stringify(msg.error)}`));
          } else {
            entry.resolve(msg.result || {});
          }
        } else if (msg.method) {
          const handlers = this.listeners.get(msg.method);
          if (handlers) {
            for (const fn of handlers) {
              try {
                fn(msg.params || {});
              } catch {}
            }
          }
        }
      });
    });
  }

  on(method, handler) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(handler);
  }

  off(method, handler) {
    const set = this.listeners.get(method);
    if (set) set.delete(handler);
  }

  send(method, params = {}, timeoutMs = 15000) {
    if (!this.ws || this.closed) {
      return Promise.reject(new Error(`CDP session is closed (cannot call ${method})`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout after ${timeoutMs}ms: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, { awaitPromise = false, timeoutMs = 15000 } = {}) {
    const res = await this.send(
      'Runtime.evaluate',
      {
        expression,
        returnByValue: true,
        awaitPromise
      },
      timeoutMs
    );
    if (res.exceptionDetails) {
      const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'JS evaluation error';
      throw new Error(`Runtime.evaluate exception: ${desc}`);
    }
    return res.result ? res.result.value : undefined;
  }

  async navigate(url, waitAfterLoadMs = 2200) {
    await this.send('Page.enable');
    const loaded = new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        this.off('Page.loadEventFired', done);
        clearTimeout(fallbackTimer);
        resolve();
      };
      const fallbackTimer = setTimeout(done, 12000);
      this.on('Page.loadEventFired', done);
    });
    await this.send('Page.navigate', { url });
    await loaded;
    if (waitAfterLoadMs > 0) await sleep(waitAfterLoadMs);
  }

  async startNetworkCapture(urlSubstring) {
    await this.send('Network.enable');
    const matchedIds = new Map();
    const captured = [];

    const onResponse = (params) => {
      const reqUrl = String(params?.response?.url || '');
      if (reqUrl.includes(urlSubstring)) {
        matchedIds.set(params.requestId, reqUrl);
      }
    };

    const onFinished = async (params) => {
      if (!matchedIds.has(params.requestId)) return;
      const reqUrl = matchedIds.get(params.requestId);
      matchedIds.delete(params.requestId);
      try {
        const bodyRes = await this.send('Network.getResponseBody', { requestId: params.requestId }, 10000);
        const bodyText = bodyRes.base64Encoded
          ? Buffer.from(bodyRes.body || '', 'base64').toString('utf8')
          : String(bodyRes.body || '');
        captured.push({ url: reqUrl, body: bodyText });
      } catch {}
    };

    this.on('Network.responseReceived', onResponse);
    this.on('Network.loadingFinished', onFinished);

    return {
      getCaptured: () => captured,
      stop: () => {
        this.off('Network.responseReceived', onResponse);
        this.off('Network.loadingFinished', onFinished);
      }
    };
  }

  async setFocusEmulation(enabled) {
    if (!this.ws || this.closed) return false;
    try {
      await this.send('Emulation.setFocusEmulationEnabled', { enabled: Boolean(enabled) }, 5000);
      return true;
    } catch {
      return false;
    }
  }

  async close() {
    if (this.ws && !this.closed) {
      this.closed = true;
      try {
        this.ws.close();
      } catch {}
    }
  }
}

export async function connectBrowserSession(port = 9333, preferredTabId = '', { browser = 'auto' } = {}) {
  const version = await assertBrowser(port, browser);
  const target = await resolveTarget(port, preferredTabId);
  const session = new CdpSession(target.webSocketDebuggerUrl);
  await session.connect();
  return { session, target, version };
}

export async function connectEdgeSession(port = 9333, preferredTabId = '') {
  return connectBrowserSession(port, preferredTabId, { browser: 'edge' });
}
