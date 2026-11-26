// A small driver for headless Chrome, so the interface can be tested in a
// real browser without installing anything. It talks to Chrome over its
// DevTools connection using the WebSocket built into Node 22+.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

// Serves public/ on a free local port. Returns { origin, close }.
export async function startServer() {
  const server = createServer(async (req, res) => {
    try {
      let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (path.endsWith('/')) path += 'index.html';
      const file = join(PUBLIC, path);
      if (!file.startsWith(PUBLIC + sep)) throw new Error('outside public/');
      const body = await readFile(file);
      res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404).end('Not found');
    }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    close: () =>
      new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      }),
  };
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ];
  const found = candidates.find((path) => path && existsSync(path));
  if (!found) {
    throw new Error('Chrome was not found. Install it, or set CHROME_PATH to a Chrome or Chromium program.');
  }
  return found;
}

// Starts Chrome. Returns { newPage, close }.
export async function launchBrowser() {
  const profile = await mkdtemp(join(tmpdir(), 'duet-e2e-'));
  const args = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
  ];
  // Hosted test machines do not allow Chrome's own sandbox.
  if (process.env.CI) args.push('--no-sandbox');
  const chrome = spawn(findChrome(), [...args, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });

  const endpoint = await new Promise((resolve, reject) => {
    let log = '';
    const timer = setTimeout(() => reject(new Error(`Chrome did not start:\n${log}`)), 30000);
    chrome.stderr.on('data', (chunk) => {
      log += chunk;
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(log);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    chrome.on('exit', () => reject(new Error(`Chrome exited before it was ready:\n${log}`)));
  });

  const socket = new WebSocket(endpoint);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error('Could not connect to Chrome'));
  });

  let lastId = 0;
  const waiting = new Map(); // command id -> { resolve, reject }
  const listeners = new Map(); // session id -> function(method, params)
  socket.onmessage = (message) => {
    const data = JSON.parse(message.data);
    if (data.id) {
      const call = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.error) call.reject(new Error(`${call.method}: ${data.error.message}`));
      else call.resolve(data.result);
    } else if (data.sessionId) {
      listeners.get(data.sessionId)?.(data.method, data.params);
    }
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++lastId;
      waiting.set(id, { resolve, reject, method });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });

  // Opens a tab with its own empty storage, sized like a phone.
  // `init` is script text that runs before the page's own scripts on every load.
  async function newPage({ init, width = 390, height = 844 } = {}) {
    const { browserContextId } = await send('Target.createBrowserContext');
    const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const cmd = (method, params) => send(method, params, sessionId);

    const errors = [];
    const onceWaiters = [];
    listeners.set(sessionId, (method, params) => {
      if (method === 'Runtime.exceptionThrown') {
        const details = params.exceptionDetails;
        errors.push(details.exception?.description || details.text);
      }
      if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
        errors.push(params.args.map((arg) => arg.value ?? arg.description).join(' '));
      }
      for (let i = onceWaiters.length - 1; i >= 0; i--) {
        if (onceWaiters[i].method === method) onceWaiters.splice(i, 1)[0].resolve(params);
      }
    });
    const once = (method) => new Promise((resolve) => onceWaiters.push({ method, resolve }));

    await cmd('Runtime.enable');
    await cmd('Page.enable');
    await cmd('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true });
    if (init) await cmd('Page.addScriptToEvaluateOnNewDocument', { source: init });

    const page = {
      errors,

      // Runs an expression in the page and returns its value (promises are awaited).
      async eval(expression) {
        const result = await cmd('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (result.exceptionDetails) {
          const details = result.exceptionDetails;
          throw new Error(`In page: ${details.exception?.description || details.text}\n  ${expression}`);
        }
        return result.result.value;
      },

      // Waits until an expression is truthy in the page.
      async waitFor(expression, timeout = 5000) {
        const deadline = Date.now() + timeout;
        for (;;) {
          let value;
          try {
            value = await page.eval(expression);
          } catch {
            value = false; // the page may be between documents
          }
          if (value) return value;
          if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${expression}`);
          await new Promise((done) => setTimeout(done, 20));
        }
      },

      // Loads an address from scratch, as if typed in or opened from a QR code.
      async open(url) {
        let loaded = once('Page.loadEventFired');
        await cmd('Page.navigate', { url: 'about:blank' });
        await loaded;
        loaded = once('Page.loadEventFired');
        await cmd('Page.navigate', { url });
        await loaded;
      },

      async reload() {
        const loaded = once('Page.loadEventFired');
        await cmd('Page.reload');
        await loaded;
      },

      click: (selector) => page.eval(`document.querySelector(${JSON.stringify(selector)}).click()`),
      text: (selector) => page.eval(`document.querySelector(${JSON.stringify(selector)}).textContent`),
      visible: (selector) =>
        page.eval(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          return !!el && el.getClientRects().length > 0;
        })()`),

      resize: (w, h) =>
        cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true }),

      async close() {
        listeners.delete(sessionId);
        await send('Target.disposeBrowserContext', { browserContextId });
      },
    };
    return page;
  }

  return {
    newPage,
    async close() {
      const exited = new Promise((done) => chrome.once('exit', done));
      socket.close();
      chrome.kill();
      await exited;
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}
