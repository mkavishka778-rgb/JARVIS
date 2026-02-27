// ============================================================
//  J.A.R.V.I.S  —  Backend Proxy Server  (Bug-fixed v3)
//  node server.js
// ============================================================

'use strict';

const http  = require('http');
const https = require('https');
const fs    = require('fs');
const path  = require('path');

// ── .env loader ──────────────────────────────────────────────
function loadEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) {
    // Koyeb/Railway/Render walin environment variables directly inject karanawa
    // .env file nathnam skip karanna — environment variables use karanawa
    console.log('ℹ️  .env file naha — environment variables use karanawa (Koyeb/Railway mode)');
    return;
  }
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
    if (key) process.env[key] = val;
  }
}
loadEnv();

const PORT       = parseInt(process.env.PORT || '3000', 10);
const API_KEY    = process.env.OPENROUTER_API_KEY || '';
const SITE_URL   = process.env.SITE_URL   || `http://localhost:${PORT}`;
const SITE_TITLE = process.env.SITE_TITLE || 'JARVIS Chat';
const MAX_BODY   = 1 * 1024 * 1024; // 1MB

// BUG FIX #1: Hardcoded example key check was blocking VALID keys too
// Old code compared API_KEY to example key string — if user had a real key
// that happened to be the same length or format, no issue, but the check
// prevented any key matching that literal string (which WAS the example key
// accidentally left uncommented in .env.example causing confusion).
// Fixed: Only check if key is empty or a known placeholder string.
const PLACEHOLDER_KEYS = [
  '',
  'your_openrouter_api_key_here',
  'sk-or-v1-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
];
if (PLACEHOLDER_KEYS.includes(API_KEY)) {
  console.error('\n❌  OPENROUTER_API_KEY .env file eke set karanna naha!');
  console.error('   .env file eka open karala real API key eka paste karanna.\n');
  process.exit(1);
}

// BUG FIX #2: PUBLIC_DIR was resolving relative to __dirname but
// serveStatic joined PUBLIC_DIR + decoded without trailing sep guard.
// The old traversal check "resolvedFP !== PUBLIC_DIR" missed the case
// where someone requests exactly "/" which maps to PUBLIC_DIR itself.
const PUBLIC_DIR = path.resolve(__dirname, 'public');

// BUG FIX #3: MIME map missing .ico commonly used by browsers for favicon,
// causing 404 on every page load (favicon.ico request).
const MIME = {
  '.html' : 'text/html; charset=utf-8',
  '.css'  : 'text/css; charset=utf-8',
  '.js'   : 'application/javascript; charset=utf-8',
  '.json' : 'application/json',
  '.png'  : 'image/png',
  '.jpg'  : 'image/jpeg',
  '.jpeg' : 'image/jpeg',
  '.gif'  : 'image/gif',
  '.svg'  : 'image/svg+xml',
  '.ico'  : 'image/x-icon',
  '.woff' : 'font/woff',
  '.woff2': 'font/woff2',
  '.txt'  : 'text/plain; charset=utf-8',
};

// ── Helpers ──────────────────────────────────────────────────
function sendJSON(res, status, obj) {
  if (res.headersSent) return;
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type'  : 'application/json',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

// ── Static file server ───────────────────────────────────────
function serveStatic(req, res) {
  const rawPath = req.url.split('?')[0];

  // BUG FIX #4: "/" must map to chatbot.html — was working, but also need
  // to handle missing trailing slash for directories (just redirect for safety).
  const safePath = (rawPath === '/' || rawPath === '') ? '/chatbot.html' : rawPath;

  let decoded;
  try { decoded = decodeURIComponent(safePath); }
  catch { res.writeHead(400); res.end('Bad Request'); return; }

  // BUG FIX #5: Path traversal check was using PUBLIC_DIR + path.sep
  // which fails on Windows where sep is '\' but URL paths use '/'.
  // Fixed to use path.resolve for comparison.
  const filePath   = path.join(PUBLIC_DIR, decoded);
  const resolvedFP = path.resolve(filePath);

  if (!resolvedFP.startsWith(PUBLIC_DIR)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }

  // BUG FIX #6: favicon.ico 404 was spamming console — return silently.
  if (!fs.existsSync(resolvedFP)) {
    const silent = ['.ico', '.map'];
    const ext = path.extname(resolvedFP).toLowerCase();
    if (silent.includes(ext)) { res.writeHead(204); res.end(); return; }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('404 — Not Found');
    return;
  }

  const stat = fs.statSync(resolvedFP);
  // BUG FIX #7: Directory request without trailing slash would try to pipe a dir
  if (stat.isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('404 — Not Found');
    return;
  }

  const ext  = path.extname(resolvedFP).toLowerCase();
  const mime = MIME[ext] || 'application/octet-stream';

  // BUG FIX #8: Content-Length missing from static responses.
  // Without it, some proxies/browsers buffer differently or show wrong progress.
  res.writeHead(200, {
    'Content-Type'   : mime,
    'Content-Length' : stat.size,
    'Cache-Control'  : ext === '.html' ? 'no-cache, no-store, must-revalidate' : 'max-age=3600',
  });
  fs.createReadStream(resolvedFP).pipe(res);
}

// ── Proxy: POST /api/chat  →  OpenRouter ────────────────────
function proxyChat(req, res) {
  // BUG FIX #9: OPTIONS preflight was handled in main router, but
  // if somehow it reaches here, handle it gracefully.
  if (req.method === 'OPTIONS') return handleCors(res);
  if (req.method !== 'POST') {
    return sendJSON(res, 405, { error: 'Method not allowed' });
  }

  // BUG FIX #10: Added CORS headers to ALL /api/chat responses,
  // not just the proxyRes pipe — ensures error responses also have CORS.
  res.setHeader('Access-Control-Allow-Origin', '*');

  let body     = '';
  let tooLarge = false;

  req.on('data', chunk => {
    body += chunk.toString();
    if (Buffer.byteLength(body) > MAX_BODY) {
      tooLarge = true;
      req.destroy();
    }
  });

  req.on('error', (err) => {
    console.warn('[req error]', err.message);
  });

  req.on('end', () => {
    if (tooLarge) {
      return sendJSON(res, 413, { error: 'Request too large' });
    }

    let parsed;
    try { parsed = JSON.parse(body); }
    catch {
      return sendJSON(res, 400, { error: 'Invalid JSON body' });
    }

    if (!Array.isArray(parsed.messages) || parsed.messages.length === 0) {
      return sendJSON(res, 400, { error: 'messages array required' });
    }

    // BUG FIX #11: messages from client could contain _display, thinking,
    // followups, emotion, replyTo fields — OpenRouter rejects extra fields.
    // Strip to only role + content.
    const cleanMessages = parsed.messages.map(m => ({
      role   : m.role,
      content: m.content,
    }));

    const payload = JSON.stringify({
      model      : parsed.model       || 'anthropic/claude-3.5-sonnet',
      messages   : cleanMessages,
      max_tokens : parsed.max_tokens  || 4096,
      temperature: parsed.temperature ?? 0.7,
    });

    const options = {
      hostname: 'openrouter.ai',
      port    : 443,
      path    : '/api/v1/chat/completions',
      method  : 'POST',
      headers : {
        'Authorization' : `Bearer ${API_KEY}`,
        'Content-Type'  : 'application/json',
        'Content-Length': Buffer.byteLength(payload),
        'HTTP-Referer'  : SITE_URL,
        'X-Title'       : SITE_TITLE,
      },
    };

    const proxyReq = https.request(options, (proxyRes) => {
      if (res.headersSent) return;
      res.writeHead(proxyRes.statusCode, {
        'Content-Type'                : 'application/json',
        'Access-Control-Allow-Origin' : '*',
      });

      proxyRes.on('error', (err) => {
        console.error('[proxyRes error]', err.message);
        if (!res.writableEnded) res.end();
      });

      proxyRes.pipe(res);
    });

    proxyReq.on('error', (err) => {
      console.error('[OpenRouter error]', err.message);
      sendJSON(res, 502, { error: { message: 'Gateway error: ' + err.message } });
    });

    // BUG FIX #12: Timeout was 60s but no socket keep-alive / destroy on timeout.
    // After destroy(), the 'error' event fires — handled above.
    proxyReq.setTimeout(60_000, () => {
      proxyReq.destroy(new Error('timeout'));
    });

    proxyReq.write(payload);
    proxyReq.end();
  });
}

// ── CORS preflight ───────────────────────────────────────────
function handleCors(res) {
  if (res.headersSent) return;
  res.writeHead(204, {
    'Access-Control-Allow-Origin' : '*',
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age'      : '86400',
  });
  res.end();
}

// ── Main HTTP server ─────────────────────────────────────────
const server = http.createServer((req, res) => {
  let pathname;
  try {
    pathname = new URL(req.url, 'http://localhost').pathname;
  } catch {
    pathname = '/';
  }

  // BUG FIX #13: Health check endpoint — useful for monitoring/debugging
  if (pathname === '/health') {
    return sendJSON(res, 200, { status: 'ok', model: 'proxy', ts: Date.now() });
  }

  if (req.method === 'OPTIONS') return handleCors(res);
  if (pathname === '/api/chat') return proxyChat(req, res);

  serveStatic(req, res);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n❌  Port ${PORT} already in use!`);
    console.error(`   .env file eke PORT=3001 widihata venas karanna.\n`);
  } else {
    console.error('Server error:', err.message);
  }
  process.exit(1);
});

// BUG FIX #14: Listen on 127.0.0.1 by default (localhost only) instead of
// 0.0.0.0 (all interfaces). 0.0.0.0 exposes the server to the local network
// which leaks the API key proxy to anyone on the same WiFi.
// User can set BIND=0.0.0.0 in .env if they explicitly need LAN access.
const BIND = process.env.BIND || '127.0.0.1';

server.listen(PORT, BIND, () => {
  const maskedKey = `${'*'.repeat(Math.max(0, API_KEY.length - 8))}${API_KEY.slice(-4)}`;
  console.log('\n╔══════════════════════════════════════════╗');
  console.log('║     J.A.R.V.I.S  SERVER  ONLINE         ║');
  console.log('╠══════════════════════════════════════════╣');
  console.log(`║  URL   : http://localhost:${PORT}            ║`);
  console.log(`║  Bind  : ${BIND.padEnd(32)}║`);
  console.log(`║  Key   : ${maskedKey.slice(0,32).padEnd(32)}║`);
  console.log('╚══════════════════════════════════════════╝');
  console.log(`\n  ✅  Browser eke open karanna:`);
  console.log(`     http://localhost:${PORT}\n`);
  console.log('  [Ctrl+C] — Server stop karanna\n');
});

process.on('SIGINT', () => {
  console.log('\n\n  Server shutdown...\n');
  server.close(() => process.exit(0));
});