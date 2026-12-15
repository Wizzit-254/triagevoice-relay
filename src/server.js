import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import twilio from 'twilio';
import {
  TriageSession,
  SUPPORTED_LANGUAGES,
  generateConversationRelayTwiML,
  generateWarmTransferTwiML,
  formatSbarSms
} from './triageEngine.js';
import { createLlmClient } from './llmClient.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

export function loadDotEnv(envPath = path.join(ROOT_DIR, '.env')) {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

loadDotEnv();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml'
};

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1024 * 1024) {
        reject(new Error('Request body too large'));
      }
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

function parseFormOrJson(rawBody, contentType = '') {
  if (!rawBody) return {};
  if (contentType.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(rawBody).entries());
  }
  try {
    return JSON.parse(rawBody);
  } catch {
    return {};
  }
}

function isPlaceholder(val, prefixes = []) {
  const s = String(val || '').trim();
  if (!s) return true;
  const lower = s.toLowerCase();
  if (lower.includes('your_') || lower.includes('xxxx') || lower.includes('example')) return true;
  return prefixes.some((p) => lower === p.toLowerCase());
}

export function isTwilioSmsConfigured(env = process.env) {
  const sid = env.TWILIO_ACCOUNT_SID;
  const token = env.TWILIO_AUTH_TOKEN;
  const from = env.TWILIO_FROM_NUMBER;
  return (
    !isPlaceholder(sid) &&
    String(sid).startsWith('AC') &&
    !isPlaceholder(token) &&
    !isPlaceholder(from)
  );
}

export function verifyTwilioWebhook(req, params = {}, env = process.env, { isWebSocket = false } = {}) {
  if (String(env.TWILIO_VALIDATE_SIGNATURE || '').toLowerCase() !== 'true') {
    return { valid: true, skipped: true };
  }
  const authToken = String(env.TWILIO_AUTH_TOKEN || '').trim();
  if (isPlaceholder(authToken)) {
    return {
      valid: false,
      status: 500,
      error: 'TWILIO_AUTH_TOKEN must be configured when TWILIO_VALIDATE_SIGNATURE=true'
    };
  }
  const signature = req.headers['x-twilio-signature'];
  if (!signature || typeof signature !== 'string') {
    return {
      valid: false,
      status: 403,
      error: 'Missing X-Twilio-Signature header'
    };
  }

  const protoHeader = req.headers['x-forwarded-proto'];
  let proto = typeof protoHeader === 'string'
    ? protoHeader.split(',')[0].trim()
    : (req.socket?.encrypted ? 'https' : 'http');
  if (isWebSocket) {
    if (proto === 'https') proto = 'wss';
    else if (proto === 'http') proto = 'ws';
  }
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
  let baseUrl = !isPlaceholder(env.PUBLIC_BASE_URL)
    ? String(env.PUBLIC_BASE_URL).replace(/\/$/, '')
    : `${proto}://${host}`;
  if (isWebSocket) {
    baseUrl = baseUrl.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:');
  }
  const fullUrl = `${baseUrl}${req.url}`;

  const ok = twilio.validateRequest(authToken, signature, fullUrl, params);
  if (!ok) {
    return {
      valid: false,
      status: 403,
      error: 'Invalid Twilio webhook signature'
    };
  }
  return { valid: true, skipped: false };
}

function sendJson(ws, payload) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

export function createAppServer(options = {}) {
  const env = options.env || process.env;
  const port = Number(options.port ?? env.PORT ?? 8103);
  const llmClient = options.llmClient || createLlmClient(env);
  const chunkDelayMs = options.chunkDelayMs ?? 15;
  const sessions = new Map();

  function getOrCreateSession(callSid = 'CA-DEMO-001', opts = {}) {
    if (!sessions.has(callSid)) {
      sessions.set(callSid, new TriageSession(callSid, opts));
    }
    return sessions.get(callSid);
  }

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://localhost:${port}`);

    // TwiML ConversationRelay endpoint (GET or POST for Twilio Voice webhook)
    if ((req.method === 'GET' || req.method === 'POST') && reqUrl.pathname === '/twiml') {
      const rawBody = req.method === 'POST' ? await readRawBody(req).catch(() => '') : '';
      const bodyParams = req.method === 'POST' ? parseFormOrJson(rawBody, req.headers['content-type']) : {};
      const sigCheck = verifyTwilioWebhook(req, req.method === 'POST' ? bodyParams : {}, env);
      if (!sigCheck.valid) {
        res.writeHead(sigCheck.status, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: sigCheck.error }));
        return;
      }

      const language = reqUrl.searchParams.get('language') || bodyParams.language || 'en-US';
      const host = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${port}`;
      const wsUrl = !isPlaceholder(env.CONVERSATION_RELAY_WSS)
        ? env.CONVERSATION_RELAY_WSS
        : `wss://${host}/conversation-relay`;
      const xml = generateConversationRelayTwiML({ websocketUrl: wsUrl, language });
      res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
      res.end(xml);
      return;
    }

    // Warm-transfer TwiML endpoint (<Dial>)
    if ((req.method === 'GET' || req.method === 'POST') && reqUrl.pathname === '/twiml/transfer') {
      const rawBody = req.method === 'POST' ? await readRawBody(req).catch(() => '') : '';
      const bodyParams = req.method === 'POST' ? parseFormOrJson(rawBody, req.headers['content-type']) : {};
      const sigCheck = verifyTwilioWebhook(req, req.method === 'POST' ? bodyParams : {}, env);
      if (!sigCheck.valid) {
        res.writeHead(sigCheck.status, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: sigCheck.error }));
        return;
      }

      const targetNumber =
        reqUrl.searchParams.get('to') ||
        bodyParams.to ||
        env.CLINIC_TRANSFER_NUMBER ||
        '+15550199999';
      const callerId = env.TWILIO_FROM_NUMBER && !isPlaceholder(env.TWILIO_FROM_NUMBER)
        ? env.TWILIO_FROM_NUMBER
        : undefined;
      const language = reqUrl.searchParams.get('language') || bodyParams.language || 'en-US';
      const xml = generateWarmTransferTwiML({ targetNumber, callerId, language });
      res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
      res.end(xml);
      return;
    }

    // System status & capabilities
    if (req.method === 'GET' && reqUrl.pathname === '/api/status') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: true,
          llmMode: llmClient.isConfigured() ? 'live-llm' : 'deterministic-fallback',
          llmModel: llmClient.isConfigured() ? llmClient.model : null,
          twilioSmsConfigured: isTwilioSmsConfigured(env),
          signatureValidationEnabled: String(env.TWILIO_VALIDATE_SIGNATURE || '').toLowerCase() === 'true',
          supportedLanguages: Object.values(SUPPORTED_LANGUAGES).map((l) => ({
            code: l.code,
            label: l.label,
            voice: l.voice
          }))
        })
      );
      return;
    }

    // Fetch current session snapshot
    if (req.method === 'GET' && reqUrl.pathname === '/api/session') {
      const callSid = reqUrl.searchParams.get('callSid') || 'CA-DEMO-001';
      const session = getOrCreateSession(callSid);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ snapshot: session.getSnapshot() }));
      return;
    }

    // SMS SBAR Dispatch (live Twilio REST if configured, honest dry-run preview otherwise)
    if (req.method === 'POST' && reqUrl.pathname === '/api/dispatch-sms') {
      try {
        const rawBody = await readRawBody(req);
        const payload = JSON.parse(rawBody || '{}');
        const callSid = payload.callSid || 'CA-DEMO-001';
        const to = String(payload.to || env.ONCALL_CLINICIAN_SMS || '+15550199999').trim();
        const session = getOrCreateSession(callSid);
        const snapshot = session.getSnapshot();
        const smsBody = formatSbarSms(snapshot);

        if (isTwilioSmsConfigured(env)) {
          const client = twilio(env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN);
          const msg = await client.messages.create({
            to,
            from: env.TWILIO_FROM_NUMBER,
            body: smsBody
          });
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(
            JSON.stringify({
              ok: true,
              mode: 'live-twilio',
              sid: msg.sid,
              to,
              body: smsBody
            })
          );
          return;
        }

        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            ok: true,
            mode: 'dry-run-preview',
            reason: 'Twilio SMS credentials not configured (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER).',
            to,
            body: smsBody
          })
        );
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    // HTTP turn simulator (kept for compatibility + non-WS fallback)
    if (req.method === 'POST' && reqUrl.pathname === '/api/simulate-turn') {
      try {
        const rawBody = await readRawBody(req);
        const payload = JSON.parse(rawBody || '{}');
        const callSid = payload.callSid || 'CA-DEMO-001';
        if (payload.reset) {
          sessions.delete(callSid);
        }
        const session = getOrCreateSession(callSid);
        let reply = null;
        if (payload.event) {
          if (payload.event.type === 'prompt' && llmClient.isConfigured()) {
            const streamed = await session.streamEvent(payload.event, {
              llmClient,
              chunkDelayMs: 0
            });
            reply = streamed.reply;
          } else {
            reply = session.handleEvent(payload.event);
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ reply, snapshot: session.getSnapshot() }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    // Serve static files from public/
    const cleanPath = reqUrl.pathname === '/' ? '/index.html' : reqUrl.pathname;
    const filePath = path.normalize(path.join(PUBLIC_DIR, cleanPath));
    if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });

  // Real Twilio ConversationRelay WebSocket server at /conversation-relay
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const reqUrl = new URL(request.url || '/', `http://localhost:${port}`);
    if (reqUrl.pathname !== '/conversation-relay') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    const sigCheck = verifyTwilioWebhook(request, {}, env, { isWebSocket: true });
    if (!sigCheck.valid) {
      const statusLine = sigCheck.status === 500 ? '500 Internal Server Error' : '403 Forbidden';
      socket.write(`HTTP/1.1 ${statusLine}\r\nContent-Type: text/plain\r\n\r\n${sigCheck.error}`);
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  wss.on('connection', (ws) => {
    let currentCallSid = `CA-WS-${Date.now()}`;
    let session = getOrCreateSession(currentCallSid);
    let activeStreamController = null;

    const cancelActiveStream = () => {
      if (activeStreamController) {
        activeStreamController.abort();
        activeStreamController = null;
      }
    };

    ws.on('message', async (raw) => {
      let event;
      try {
        event = JSON.parse(raw.toString('utf8'));
      } catch {
        sendJson(ws, { type: 'text', token: 'Invalid JSON frame received.', last: true });
        return;
      }

      if (!event || !event.type) {
        sendJson(ws, { type: 'text', token: 'Missing ConversationRelay event type.', last: true });
        return;
      }

      if (event.type === 'setup') {
        cancelActiveStream();
        currentCallSid = event.callSid || currentCallSid;
        if (event.reset) {
          sessions.delete(currentCallSid);
        }
        session = getOrCreateSession(currentCallSid, {
          callerNumber: event.from || 'Unknown',
          language: event.customParameters?.language || event.language || 'en-US'
        });
        const reply = session.handleEvent(event);
        sendJson(ws, reply);
        return;
      }

      if (event.type === 'interrupt') {
        // Immediately cancel in-flight streaming response (barge-in)
        cancelActiveStream();
        const reply = session.handleEvent(event);
        sendJson(ws, reply);
        return;
      }

      if (event.type === 'dtmf' || event.type === 'language') {
        cancelActiveStream();
        const reply = session.handleEvent(event);
        if (reply.languageFrame) {
          sendJson(ws, reply.languageFrame);
        }
        sendJson(ws, { type: 'text', token: reply.token, last: true });
        return;
      }

      if (event.type === 'prompt') {
        cancelActiveStream();
        const controller = new AbortController();
        activeStreamController = controller;

        const effectiveDelayMs = Number.isFinite(Number(event.chunkDelayMs))
          ? Math.max(0, Math.min(500, Number(event.chunkDelayMs)))
          : chunkDelayMs;

        try {
          await session.streamEvent(event, {
            llmClient,
            signal: controller.signal,
            chunkDelayMs: effectiveDelayMs,
            onLanguageChange: (langFrame) => {
              if (!controller.signal.aborted) {
                sendJson(ws, langFrame);
              }
            },
            onToken: (token, last) => {
              if (!controller.signal.aborted) {
                sendJson(ws, { type: 'text', token, last });
              }
            }
          });
        } finally {
          if (activeStreamController === controller) {
            activeStreamController = null;
          }
        }
        return;
      }

      sendJson(ws, {
        type: 'text',
        token: `Unsupported event type: ${event.type}`,
        last: true
      });
    });

    ws.on('close', () => {
      cancelActiveStream();
    });
  });

  // Ensure wss closes cleanly when server.close() is called
  const origClose = server.close.bind(server);
  server.close = (cb) => {
    for (const client of wss.clients) {
      client.terminate();
    }
    wss.close(() => origClose(cb));
  };

  return server;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const port = Number(process.env.PORT || 8103);
  const server = createAppServer({ port });
  server.listen(port, () => {
    console.log(`TriageVoice Relay server running on http://localhost:${port}`);
    console.log(`ConversationRelay WebSocket listening on ws://localhost:${port}/conversation-relay`);
  });
}
