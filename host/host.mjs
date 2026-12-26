#!/usr/bin/env node
/*
 * RTL Smart host
 * --------------
 * Companion process that is started (hidden) by RTLWrapper.exe for a WebView2 app.
 * It launches the real application executable with a private Chromium remote
 * debugging port (via WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS) and injects
 * engine/rtl-engine.js into every page / frame / new document using the
 * DevTools protocol.
 *
 * Usage:
 *   node host.mjs --exe "C:\path\app.real.exe" [--arg foo ...]
 *   node host.mjs --port 9333 [--duration 10]      (attach to an already running instance, for debugging)
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_PATH = path.join(__dirname, '..', 'engine', 'rtl-engine.js');
const HOME =
  process.env.RTL_SMART_HOME ||
  path.join(process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || '.', 'AppData', 'Local'), 'RTL-Smart');
const LOG_DIR = path.join(HOME, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'host.log');
const MAX_LOG_BYTES = 512 * 1024;

function parseArgs(argv) {
  const out = { exe: null, args: [], port: 0, duration: 0, app: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--exe') out.exe = argv[++i];
    else if (a === '--arg') out.args.push(argv[++i] ?? '');
    else if (a === '--port') out.port = parseInt(argv[++i], 10) || 0;
    else if (a === '--duration') out.duration = parseInt(argv[++i], 10) || 0;
    else if (a === '--app') out.app = argv[++i] || '';
  }
  return out;
}

function log(msg) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    try {
      const st = fs.statSync(LOG_FILE);
      if (st.size > MAX_LOG_BYTES) fs.renameSync(LOG_FILE, LOG_FILE + '.1');
    } catch {}
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] [${process.pid}] ${msg}\n`);
  } catch {}
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function loadConfig() {
  const defaults = { enabled: true, rtlThreshold: 0.30, ltrThreshold: 0.15, maxTextLength: 6000, observeShadowRoots: true };
  try {
    const raw = fs.readFileSync(path.join(HOME, 'config.json'), 'utf8');
    const parsed = JSON.parse(raw);
    return { ...defaults, ...parsed };
  } catch {
    return defaults;
  }
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

async function waitForBrowser(port, timeoutMs, isAlive) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isAlive && !isAlive()) return null;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1200) });
      if (res.ok) {
        const j = await res.json();
        if (j && j.webSocketDebuggerUrl) return j;
      }
    } catch {}
    await sleep(200);
  }
  return null;
}

class Injector {
  constructor(wsUrl, source, tag) {
    this.wsUrl = wsUrl;
    this.source = source;
    this.tag = tag;
    this.nextId = 1;
    this.pending = new Map();
    this.sessions = new Map();
    this.seen = new Map();
    this.closed = false;
    this.onclose = null;
    this.attachCount = 0;
    this.failCount = 0;
  }

  connect() {
    return new Promise((resolve, reject) => {
      let opened = false;
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.onopen = async () => {
        opened = true;
        try {
          await this.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
          resolve();
        } catch (e) {
          reject(e);
        }
      };
      ws.onerror = () => {
        if (!opened) reject(new Error('websocket connection failed'));
      };
      ws.onclose = () => {
        this.closed = true;
        for (const p of this.pending.values()) {
          clearTimeout(p.timer);
          p.reject(new Error('websocket closed'));
        }
        this.pending.clear();
        if (this.onclose) this.onclose();
      };
      ws.onmessage = (ev) => this.onMessage(ev.data);
    });
  }

  send(method, params = {}, sessionId) {
    if (this.closed) return Promise.reject(new Error('closed'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`timeout: ${method}`));
        }
      }, 20000);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      const msg = { id, method, params };
      if (sessionId) msg.sessionId = sessionId;
      try {
        this.ws.send(JSON.stringify(msg));
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e);
      }
    });
  }

  onMessage(data) {
    let m;
    try {
      m = JSON.parse(typeof data === 'string' ? data : Buffer.from(data).toString('utf8'));
    } catch {
      return;
    }
    if (m.id !== undefined) {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.error) p.reject(new Error(m.error.message || JSON.stringify(m.error)));
      else p.resolve(m.result || {});
      return;
    }
    switch (m.method) {
      case 'Target.attachedToTarget':
        this.handleAttached(m.params);
        break;
      case 'Target.detachedFromTarget': {
        const sid = m.params.sessionId;
        const s = this.sessions.get(sid);
        if (s) {
          this.sessions.delete(sid);
          if (this.seen.get(s.targetId) === sid) this.seen.delete(s.targetId);
        }
        break;
      }
      case 'Runtime.executionContextCreated':
        this.handleContext(m.sessionId, m.params.context);
        break;
      default:
        break;
    }
  }

  handleAttached(params) {
    const sid = params.sessionId;
    const info = params.targetInfo || {};
    const type = info.type;
    if (!['page', 'iframe', 'webview'].includes(type)) {
      if (params.waitingForDebugger) this.send('Runtime.runIfWaitingForDebugger', {}, sid).catch(() => {});
      return;
    }
    if (this.seen.has(info.targetId)) {
      if (params.waitingForDebugger) this.send('Runtime.runIfWaitingForDebugger', {}, sid).catch(() => {});
      return;
    }
    this.seen.set(info.targetId, sid);
    this.sessions.set(sid, { targetId: info.targetId, type, url: info.url || '', ready: false });
    this.setupSession(sid, info).catch((e) => {
      this.failCount++;
      if (this.failCount <= 10) log(`[${this.tag}] setup failed (${type}): ${e.message}`);
    });
  }

  async setupSession(sid, info) {
    this.attachCount++;
    if (this.attachCount <= 40) log(`[${this.tag}] attach ${info.type} ${String(info.url || '').slice(0, 110)}`);
    await this.send('Page.enable', {}, sid).catch(() => {});
    await this.send('Runtime.enable', {}, sid).catch(() => {});
    this.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sid).catch(() => {});
    if (this.closed) return;
    try {
      await this.send('Page.addScriptToEvaluateOnNewDocument', { source: this.source, runImmediately: true }, sid);
    } catch (e) {
      await this.send('Runtime.evaluate', { expression: this.source }, sid).catch(() => {});
    }
    if (info.type === 'iframe' || info.type === 'page') {
      /* already loaded frames inside this target: run in every default execution context we know of */
      for (const c of this.contexts.get(sid) || []) this.evalInContext(sid, c);
    }
    const s = this.sessions.get(sid);
    if (s) {
      s.ready = true;
      this.contexts.delete(sid);
    }
  }

  get contexts() {
    if (!this._contexts) this._contexts = new Map();
    return this._contexts;
  }

  evalInContext(sid, contextId) {
    this.send('Runtime.evaluate', { expression: this.source, contextId }, sid).catch(() => {});
  }

  handleContext(sid, ctx) {
    if (!ctx || !ctx.auxData || !ctx.auxData.isDefault) return;
    const s = this.sessions.get(sid);
    if (!s) return;
    if (s.ready) this.evalInContext(sid, ctx.id);
    else {
      let arr = this.contexts.get(sid);
      if (!arr) this.contexts.set(sid, (arr = []));
      arr.push(ctx.id);
    }
  }

  close() {
    try {
      if (this.ws) this.ws.close();
    } catch {}
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.exe && !opts.port) {
    console.error('usage: node host.mjs --exe <path> [--arg ...] | --port <port>');
    process.exit(2);
  }

  const cfg = loadConfig();
  const engineSrc = await fsp.readFile(ENGINE_PATH, 'utf8');
  const boot = {
    enabled: cfg.enabled !== false,
    rtlThreshold: cfg.rtlThreshold,
    ltrThreshold: cfg.ltrThreshold,
    maxTextLength: cfg.maxTextLength,
    observeShadowRoots: cfg.observeShadowRoots
  };
  const source = `window.__RTL_SMART_BOOT_CONFIG__=${JSON.stringify(boot)};\n${engineSrc}\n//# sourceURL=rtl-smart-engine.js\n`;

  const tag = opts.exe ? path.basename(opts.exe) : `port:${opts.port}`;
  let child = null;
  let appExited = false;
  let port = opts.port;
  const wallStart = Date.now();

  if (opts.exe) {
    if (!port) port = await getFreePort();
    const env = { ...process.env };
    const extra = `--remote-debugging-port=${port}`;
    env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
      ? `${extra} ${env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS}`
      : extra;
    const cwd = path.dirname(opts.exe);
    log(`launch ${opts.exe} port=${port} args=${JSON.stringify(opts.args)}`);
    try {
      child = spawn(opts.exe, opts.args, { cwd, env, stdio: 'ignore', windowsHide: false });
    } catch (e) {
      log(`spawn threw: ${e.message}`);
      process.exit(0);
    }
    child.on('error', (e) => {
      log(`spawn error: ${e.message}`);
      appExited = true;
    });
    child.on('exit', (code, signal) => {
      appExited = true;
      log(`app exited code=${code} signal=${signal}`);
    });
  }

  let stopping = false;
  let injector = null;
  const stop = () => {
    stopping = true;
    if (injector) injector.close();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  const isAlive = () => {
    if (stopping) return false;
    if (opts.exe && appExited) return false;
    if (opts.duration && Date.now() - wallStart > opts.duration * 1000) return false;
    return true;
  };

  for (let attempt = 0; attempt < 4 && isAlive(); attempt++) {
    const info = await waitForBrowser(port, opts.exe ? 30000 : 3000, isAlive);
    if (!info) {
      if (isAlive()) log(`[${tag}] browser endpoint not available on port ${port}`);
      break;
    }
    injector = new Injector(info.webSocketDebuggerUrl, source, tag);
    try {
      await injector.connect();
    } catch (e) {
      log(`[${tag}] connect failed: ${e.message}`);
      await sleep(500);
      continue;
    }
    log(`[${tag}] connected port=${port} browser=${String(info.Browser || '').slice(0, 40)}`);
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearInterval(timer);
        resolve();
      };
      injector.onclose = finish;
      const timer = setInterval(() => {
        if (!isAlive()) {
          injector.close();
          finish();
        }
      }, 300);
    });
    log(`[${tag}] detached (attached targets: ${injector.attachCount})`);
    if (!isAlive()) break;
    await sleep(400);
  }

  if (injector) injector.close();
  if (!opts.exe) {
    /* attach-only mode: keep process alive for the requested duration, then exit */
    if (opts.duration && Date.now() - wallStart < opts.duration * 1000) {
      await sleep(opts.duration * 1000 - (Date.now() - wallStart));
    }
  }
  process.exit(0);
}

main().catch((e) => {
  log(`fatal: ${e && e.stack ? e.stack : e}`);
  process.exit(0);
});
