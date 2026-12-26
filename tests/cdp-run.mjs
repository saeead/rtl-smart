// Minimal CDP helper for tests.
//   node tests/cdp-run.mjs <port> eval "<js expression>" [--page <urlSubstring>]
//   node tests/cdp-run.mjs <port> navigate <url> [--page <urlSubstring>]
//   node tests/cdp-run.mjs <port> screenshot <pngPath> [--page <urlSubstring>]
const [portArg, action, value, ...rest] = process.argv.slice(2);
const port = parseInt(portArg, 10);
let pageFilter = '';
for (let i = 0; i < rest.length; i++) if (rest[i] === '--page') pageFilter = rest[i + 1] || '';

const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const pages = targets.filter((t) => t.type === 'page' && (!pageFilter || t.url.includes(pageFilter)));
if (!pages.length) { console.error('no page target; targets:', targets.map((t) => t.type + ' ' + t.url).join(' | ')); process.exit(1); }
const page = pages[0];
const ws = new WebSocket(page.webSocketDebuggerUrl);
let nextId = 1;
const pending = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
};
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
const send = (method, params = {}) => new Promise((resolve) => { const id = nextId++; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });

if (action === 'eval') {
  const r = await send('Runtime.evaluate', { expression: value, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) { console.error('exception:', JSON.stringify(r.result.exceptionDetails).slice(0, 800)); process.exit(1); }
  const v = r.result?.result?.value;
  console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));
} else if (action === 'navigate') {
  await send('Page.enable');
  const r = await send('Page.navigate', { url: value });
  console.log(JSON.stringify(r.result || r.error));
} else if (action === 'screenshot') {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  if (r.result?.data) { const fs = await import('node:fs'); fs.writeFileSync(value, Buffer.from(r.result.data, 'base64')); console.log('saved', value); }
  else console.log('screenshot failed', JSON.stringify(r).slice(0, 300));
}
ws.close();
process.exit(0);
