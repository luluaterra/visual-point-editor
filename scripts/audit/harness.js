const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ROOT = process.cwd();
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
let nextPort = 9500 + Math.floor(Math.random() * 300);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function waitReady(child) {
  return new Promise((resolve, reject) => {
    let err = '';
    const timer = setTimeout(() => reject(new Error('launcher timeout ' + err)), 25000);
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => { const m = c.match(/XY_EDITOR_READY\s+(http:\/\/127\.0\.0\.1:\d+\/\?[^\s]+)/); if (m) { clearTimeout(timer); resolve(m[1]); } });
    child.stderr.on('data', (c) => { err += c; });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error('launcher exit ' + code + ' ' + err)); });
  });
}

class CDP {
  constructor(url) { this.ws = new WebSocket(url); this.seq = 0; this.pending = new Map(); this.handler = null; this.closed = false; }
  async open() {
    await new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; });
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id); this.pending.delete(msg.id);
        msg.error ? p.rej(new Error(JSON.stringify(msg.error))) : p.res(msg.result);
      } else if (msg.method && this.handler) this.handler(msg);
    };
    this.ws.onclose = () => { this.closed = true; };
  }
  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) throw new Error('eval error: ' + JSON.stringify(r.exceptionDetails.exception || r.exceptionDetails));
    return r.result.value;
  }
  async waitFor(expression, timeout = 10000, label = expression) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      try { if (await this.eval(expression)) return true; } catch (_) {}
      await sleep(150);
    }
    throw new Error('timeout waiting: ' + label);
  }
}

async function withApp(fn, opts = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xy-e2e-'));
  const localData = path.join(tmp, 'local-data');
  fs.mkdirSync(path.join(localData, 'drawings'), { recursive: true });
  fs.writeFileSync(path.join(localData, 'drawings', 'index.json'), '[]', 'utf8');
  const downloads = path.join(tmp, 'downloads'); fs.mkdirSync(downloads);
  const profile = path.join(tmp, 'profile'); fs.mkdirSync(profile);
  const port = nextPort++;
  const launcher = spawn(process.execPath, ['launcher.js', '--native'], { cwd: ROOT, env: { ...process.env, XY_EDITOR_LOCAL_DATA_DIR: localData }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let edge;
  const state = { tmp, localData, downloads, errors: [], dialogs: [], consoleLogs: [] };
  try {
    const url = await waitReady(launcher);
    edge = spawn(EDGE, ['--headless=new', '--disable-gpu', '--window-size=1600,1000', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=' + port, '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore', windowsHide: true });
    let target = null;
    for (let i = 0; i < 80 && !target; i++) {
      await sleep(150);
      try { const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json(); target = list.find((t) => t.type === 'page'); } catch (_) {}
    }
    if (!target) throw new Error('no page target');
    const cdp = new CDP(target.webSocketDebuggerUrl);
    await cdp.open();
    cdp.handler = (msg) => {
      if (msg.method === 'Page.javascriptDialogOpening') {
        state.dialogs.push(msg.params.message || '');
        cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        state.errors.push('EXCEPTION: ' + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text));
      }
      if (msg.method === 'Log.entryAdded' && msg.params.entry?.level === 'error') {
        const t = msg.params.entry.text || '';
        if (!/favicon|net::ERR_FILE_NOT_FOUND/i.test(t)) state.errors.push('LOG: ' + t);
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        state.consoleLogs.push((msg.params.args || []).map((a) => a.value || a.description || '').join(' '));
      }
    };
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('DOM.enable');
    await cdp.send('Log.enable');
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      try { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); Object.defineProperty(window, 'showOpenFilePicker', { value: undefined, configurable: true }); } catch (_) {}
      const DISABLE_NATIVE = ${opts.disableNativeBridge === false ? 'false' : 'true'};
      const orig = window.fetch.bind(window);
      window.fetch = async (...args) => {
        const res = await orig(...args);
        const input = args[0]; const u = typeof input === 'string' ? input : (input && input.url) || '';
        if (DISABLE_NATIVE && u.includes('/api/capabilities')) {
          try { const j = await res.clone().json(); if (j && j.nativeFile) { j.nativeFile = false; return new Response(JSON.stringify(j), { status: 200, headers: { 'Content-Type': 'application/json' } }); } } catch (_) {}
        }
        return res;
      };
    })();
${opts.initScript || ''}` });
    await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
    await cdp.send('Page.navigate', { url });
    await cdp.waitFor("document.querySelector('#xy-editor')?.dataset.ready==='1'", 15000, 'app ready');

    const api = {
      cdp, url, tmp, downloads, state,
      eval: (expr) => cdp.eval(expr),
      waitFor: (expr, timeout, label) => cdp.waitFor(expr, timeout, label),
      sleep,
      async setFiles(selector, files) {
        const root = await cdp.send('DOM.getDocument', { depth: 1 });
        const node = await cdp.send('DOM.querySelector', { nodeId: root.root.nodeId, selector });
        if (!node.nodeId) throw new Error('input not found: ' + selector);
        await cdp.send('DOM.setFileInputFiles', { nodeId: node.nodeId, files });
        await sleep(250);
        await cdp.eval(`(()=>{const el=document.querySelector(${JSON.stringify(selector)}); if(el && el.files && el.files.length) el.dispatchEvent(new Event('change',{bubbles:true})); return true;})()`);
      },
      async click(selector) { return cdp.eval(`(()=>{const el=document.querySelector(${JSON.stringify(selector)}); if(!el) throw new Error('missing '+${JSON.stringify(selector)}); el.click(); return true;})()`); },
      async setValue(selector, value, events = ['input', 'change']) {
        return cdp.eval(`(()=>{const el=document.querySelector(${JSON.stringify(selector)}); if(!el) throw new Error('missing '+${JSON.stringify(selector)}); el.focus(); el.value=${JSON.stringify(String(value))}; ${events.map(e => `el.dispatchEvent(new Event(${JSON.stringify(e)},{bubbles:true}));`).join('')} return el.value;})()`);
      },
      async waitDownload(match, timeout = 8000) {
        const t0 = Date.now();
        while (Date.now() - t0 < timeout) {
          const files = fs.readdirSync(downloads).filter((f) => !f.endsWith('.crdownload'));
          const hit = files.find((f) => match.test(f));
          if (hit) { await sleep(200); return path.join(downloads, hit); }
          await sleep(150);
        }
        throw new Error('download timeout: ' + match + ' in ' + fs.readdirSync(downloads).join(','));
      },
      async mouse(type, x, y, extra = {}) { const p = { type, x, y, button: 'left', clickCount: 1, ...extra }; if (type === 'mousePressed') p.buttons = 1; if (type === 'mouseReleased') p.buttons = 0; return cdp.send('Input.dispatchMouseEvent', p); },
    };
    const result = await fn(api);
    return result;
  } finally {
    try { if (edge) edge.kill(); } catch (_) {}
    try { launcher.kill(); } catch (_) {}
  }
}

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }
async function runAll() {
  let failed = 0;
  for (const { name, fn } of tests) {
    const t0 = Date.now();
    try { await fn(); console.log(`PASS  ${name} (${Date.now() - t0}ms)`); }
    catch (e) { failed++; console.log(`FAIL  ${name} (${Date.now() - t0}ms)`); console.log('      ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n      ') : e)); }
  }
  console.log(`${tests.length - failed}/${tests.length} passed`);
  if (failed) process.exitCode = 1;
}
module.exports = { withApp, test, runAll, sleep, ROOT };
