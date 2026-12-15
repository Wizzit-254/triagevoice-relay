import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocket } from 'ws';
import twilio from 'twilio';
import {
  TriageSession,
  generateConversationRelayTwiML,
  generateWarmTransferTwiML,
  classifyUrgency,
  assessRedFlags
} from '../src/triageEngine.js';
import { createLlmClient } from '../src/llmClient.js';
import { createAppServer } from '../src/server.js';

function listenServer(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ port: addr.port, baseUrl: `http://127.0.0.1:${addr.port}`, wsUrl: `ws://127.0.0.1:${addr.port}/conversation-relay` });
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

test('Generates valid Twilio ConversationRelay and WarmTransfer TwiML XML', () => {
  const xml = generateConversationRelayTwiML({
    websocketUrl: 'wss://demo.example.com/conversation-relay?foo=1&bar=2',
    language: 'sw-KE'
  });
  assert.match(xml, /<ConversationRelay url="wss:\/\/demo\.example\.com\/conversation-relay\?foo=1&amp;bar=2"/);
  assert.match(xml, /language="sw-KE"/);
  assert.match(xml, /transcriptionLanguage="sw-KE"/);
  assert.match(xml, /dtmfDetection="true"/);
  assert.match(xml, /interruptible="true"/);

  const transferXml = generateWarmTransferTwiML({
    targetNumber: '+254700111222',
    callerId: '+15550100000',
    language: 'es-ES'
  });
  assert.match(transferXml, /<Say language="es-ES"/);
  assert.match(transferXml, /<Dial callerId="\+15550100000" timeout="25">/);
  assert.match(transferXml, /<Number>\+254700111222<\/Number>/);
});

test('Classifies red-flag emergencies and urgent symptoms across EN, SW, ES', () => {
  assert.equal(classifyUrgency('I have sudden chest pain and shortness of breath'), 'EMERGENCY');
  assert.equal(classifyUrgency('Nina maumivu ya kifua na kupumua kwa shida'), 'EMERGENCY');
  assert.equal(classifyUrgency('Tengo dolor de pecho y dificultad para respirar'), 'EMERGENCY');

  const urgent = assessRedFlags('Nina homa kali tangu jana');
  assert.equal(urgent.urgency, 'URGENT');
  assert.ok(urgent.redFlags.includes('high_fever'));
  assert.equal(urgent.disposition, 'SAME_DAY_NURSE_CALLBACK');

  assert.equal(classifyUrgency('Mild sore throat for two days'), 'ROUTINE');
});

test('TriageSession processes setup, prompt, interrupt, DTMF 1, and language switching', () => {
  const session = new TriageSession('CA-TEST-99');
  const setupReply = session.handleEvent({ type: 'setup', callSid: 'CA-TEST-99', from: '+254700000001' });
  assert.equal(setupReply.type, 'text');
  assert.equal(setupReply.last, true);

  session.handleEvent({ type: 'prompt', voicePrompt: 'I have a high fever since yesterday' });
  assert.equal(session.getSnapshot().sbar.assessment, 'URGENT');

  session.handleEvent({ type: 'interrupt' });
  assert.equal(session.getSnapshot().interruptedCount, 1);

  const swReply = session.handleEvent({ type: 'dtmf', digit: '2' });
  assert.equal(swReply.languageFrame.ttsLanguage, 'sw-KE');
  assert.equal(session.getSnapshot().language, 'sw-KE');

  const dtmfReply = session.handleEvent({ type: 'dtmf', digit: '1' });
  assert.equal(session.getSnapshot().sbar.assessment, 'EMERGENCY');
  assert.match(dtmfReply.token, /dharura/i);

  const emptyReply = session.handleEvent({ type: 'prompt', voicePrompt: '   ' });
  assert.equal(emptyReply.type, 'text');
  assert.throws(() => session.handleEvent({ type: 'unknown_event' }), /Unsupported/);
});

test('LLM client reports unconfigured without key and streams SSE + extracts SBAR with mock server', async () => {
  const unconfigured = createLlmClient({});
  assert.equal(unconfigured.isConfigured(), false);

  const mockLlmServer = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const chunks = [
      'Please stay calm, ',
      'help is on the way.\n',
      '<sbar_json>{"situation":"Acute chest pain","background":"Started 10m ago","assessment":"EMERGENCY","recommendation":"Warm transfer now","redFlags":["chest_pain"]}</sbar_json>'
    ];
    for (const c of chunks) {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`);
    }
    res.write('data: [DONE]\n\n');
    res.end();
  });

  const { baseUrl } = await listenServer(mockLlmServer);
  try {
    const client = createLlmClient({
      LLM_API_KEY: 'test-key-123',
      LLM_BASE_URL: baseUrl,
      LLM_MODEL: 'test-model'
    });
    assert.equal(client.isConfigured(), true);

    let streamed = '';
    const res = await client.streamTriageCompletion({
      utterance: 'I have chest pain',
      language: 'en-US',
      sbar: {},
      onToken: (tok) => {
        streamed += tok;
      }
    });

    assert.equal(streamed.trim(), 'Please stay calm, help is on the way.');
    assert.equal(res.extractedSbar.assessment, 'EMERGENCY');
    assert.equal(res.extractedSbar.situation, 'Acute chest pain');
  } finally {
    await closeServer(mockLlmServer);
  }
});

test('WebSocket /conversation-relay handles setup, streamed prompt tokens, barge-in interrupt, and language switch', async () => {
  const server = createAppServer({
    llmClient: createLlmClient({}),
    chunkDelayMs: 35,
    env: { PORT: '0' }
  });
  const { wsUrl } = await listenServer(server);

  try {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve) => ws.once('open', resolve));

    const nextMessage = () =>
      new Promise((resolve) => {
        ws.once('message', (data) => resolve(JSON.parse(data.toString('utf8'))));
      });

    // 1. Setup
    ws.send(JSON.stringify({ type: 'setup', callSid: 'CA-WS-1', from: '+254711000222' }));
    const setupMsg = await nextMessage();
    assert.equal(setupMsg.type, 'text');
    assert.equal(setupMsg.last, true);
    assert.match(setupMsg.token, /TriageVoice Relay connected/);

    // 2. Streamed prompt to completion
    const frames = [];
    const donePromise = new Promise((resolve) => {
      const onMsg = (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        frames.push(msg);
        if (msg.type === 'text' && msg.last === true) {
          ws.off('message', onMsg);
          resolve();
        }
      };
      ws.on('message', onMsg);
    });
    ws.send(JSON.stringify({ type: 'prompt', voicePrompt: 'I have a high fever since yesterday' }));
    await donePromise;
    assert.ok(frames.length >= 2, 'Expected multiple streamed chunks');
    assert.equal(frames[frames.length - 1].last, true);
    const fullText = frames.map((f) => f.token).join('');
    assert.match(fullText, /urgent same-day priority/i);

    // 3. Mid-stream barge-in interrupt cancellation
    const interruptedFrames = [];
    let ackReceived = false;
    await new Promise((resolve) => {
      let sentInterrupt = false;
      const onMsg = (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        interruptedFrames.push(msg);
        if (!sentInterrupt) {
          sentInterrupt = true;
          ws.send(JSON.stringify({ type: 'interrupt' }));
          return;
        }
        if (msg.type === 'text' && msg.token === 'Go ahead, I am listening.' && msg.last === true) {
          ackReceived = true;
          ws.off('message', onMsg);
          resolve();
        }
      };
      ws.on('message', onMsg);
      ws.send(JSON.stringify({ type: 'prompt', voicePrompt: 'Mild headache for two days' }));
    });
    assert.equal(ackReceived, true);
    // Wait briefly to confirm no trailing chunks from cancelled prompt arrive
    await new Promise((r) => setTimeout(r, 120));
    const cancelledTokens = interruptedFrames.slice(0, -1).map((f) => f.token).join('');
    assert.doesNotMatch(cancelledTokens, /routine clinic follow-up/i);

    // 4. Language switch via DTMF 3 -> es-ES
    const langFrames = [];
    const langDone = new Promise((resolve) => {
      const onMsg = (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        langFrames.push(msg);
        if (msg.type === 'text' && msg.last === true) {
          ws.off('message', onMsg);
          resolve();
        }
      };
      ws.on('message', onMsg);
    });
    ws.send(JSON.stringify({ type: 'dtmf', digit: '3' }));
    await langDone;
    assert.equal(langFrames[0].type, 'language');
    assert.equal(langFrames[0].ttsLanguage, 'es-ES');
    assert.match(langFrames[1].token, /español/i);

    ws.close();
  } finally {
    await closeServer(server);
  }
});

test('HTTP endpoints (/api/status, /twiml, /twiml/transfer, /api/dispatch-sms) & Twilio signature validation', async () => {
  const authToken = 'test_twilio_auth_token_32chars_ok';
  const server = createAppServer({
    llmClient: createLlmClient({}),
    env: {
      PORT: '0',
      TWILIO_VALIDATE_SIGNATURE: 'true',
      TWILIO_AUTH_TOKEN: authToken
    }
  });
  const { baseUrl } = await listenServer(server);

  try {
    // /api/status
    const statusRes = await fetch(`${baseUrl}/api/status`);
    assert.equal(statusRes.status, 200);
    const status = await statusRes.json();
    assert.equal(status.llmMode, 'deterministic-fallback');
    assert.equal(status.signatureValidationEnabled, true);
    assert.equal(status.twilioSmsConfigured, false);

    // Unsigned /twiml must be rejected with 403 when TWILIO_VALIDATE_SIGNATURE=true
    const unsignedRes = await fetch(`${baseUrl}/twiml`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'CallSid=CA123'
    });
    assert.equal(unsignedRes.status, 403);

    // Properly signed /twiml must succeed with 200
    const params = { CallSid: 'CA123', From: '+254700000001' };
    const fullUrl = `${baseUrl}/twiml`;
    const signature = twilio.getExpectedTwilioSignature(authToken, fullUrl, params);
    const signedRes = await fetch(fullUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': signature
      },
      body: new URLSearchParams(params).toString()
    });
    assert.equal(signedRes.status, 200);
    const twiml = await signedRes.text();
    assert.match(twiml, /<ConversationRelay/);

    // /twiml/transfer (signed)
    const transferUrl = `${baseUrl}/twiml/transfer?to=%2B15550198888`;
    const transferSig = twilio.getExpectedTwilioSignature(authToken, transferUrl, {});
    const transferRes = await fetch(transferUrl, {
      method: 'GET',
      headers: { 'x-twilio-signature': transferSig }
    });
    assert.equal(transferRes.status, 200);
    const transferXml = await transferRes.text();
    assert.match(transferXml, /<Dial timeout="25">/);
    assert.match(transferXml, /<Number>\+15550198888<\/Number>/);

    // /api/dispatch-sms dry-run preview
    const smsRes = await fetch(`${baseUrl}/api/dispatch-sms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ callSid: 'CA-SMS-1', to: '+15550199999' })
    });
    assert.equal(smsRes.status, 200);
    const smsData = await smsRes.json();
    assert.equal(smsData.mode, 'dry-run-preview');
    assert.match(smsData.body, /\[TriageVoice SBAR\]/);
  } finally {
    await closeServer(server);
  }
});

test('TWILIO_VALIDATE_SIGNATURE=true fails closed (500) when TWILIO_AUTH_TOKEN is missing', async () => {
  const server = createAppServer({
    llmClient: createLlmClient({}),
    env: {
      PORT: '0',
      TWILIO_VALIDATE_SIGNATURE: 'true'
    }
  });
  const { baseUrl } = await listenServer(server);
  try {
    const res = await fetch(`${baseUrl}/twiml`);
    assert.equal(res.status, 500);
  } finally {
    await closeServer(server);
  }
});

test('LLM client strips uppercase <SBAR_JSON> and TriageSession does not append duplicate fallback after partial stream error', async () => {
  const mockLlmServer = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Stay calm. ' } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '<SBAR_JSON>{"assessment":"URGENT"}</SBAR_JSON>' } }] })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  });
  const { baseUrl } = await listenServer(mockLlmServer);
  try {
    const client = createLlmClient({ LLM_API_KEY: 'test-key', LLM_BASE_URL: baseUrl });
    let streamed = '';
    const res = await client.streamTriageCompletion({
      utterance: 'Fever',
      language: 'en-US',
      sbar: {},
      onToken: (t) => { streamed += t; }
    });
    assert.equal(streamed.trim(), 'Stay calm.');
    assert.equal(res.extractedSbar.assessment, 'URGENT');
  } finally {
    await closeServer(mockLlmServer);
  }

  // Partial stream error should finalize cleanly without appending deterministic fallback
  const session = new TriageSession('CA-PARTIAL');
  const partialFailClient = {
    isConfigured: () => true,
    async streamTriageCompletion({ onToken }) {
      onToken('Please hold on, ');
      throw new Error('Upstream stream reset');
    }
  };
  const tokens = [];
  const result = await session.streamEvent(
    { type: 'prompt', voicePrompt: 'Mild cough' },
    { llmClient: partialFailClient, onToken: (tok, last) => tokens.push({ tok, last }) }
  );
  assert.equal(result.aborted, false);
  assert.equal(result.reply.token, 'Please hold on,');
  assert.equal(tokens[tokens.length - 1].last, true);
});

test('Placeholder tunnel env vars are ignored, static UI assets serve 200, and WS upgrade validates Twilio signature', async () => {
  const authToken = 'test_twilio_auth_token_32chars_ok';
  const server = createAppServer({
    llmClient: createLlmClient({}),
    env: {
      PORT: '0',
      TWILIO_VALIDATE_SIGNATURE: 'true',
      TWILIO_AUTH_TOKEN: authToken,
      PUBLIC_BASE_URL: 'https://your-public-tunnel.example.com',
      CONVERSATION_RELAY_WSS: 'wss://your-public-tunnel.example.com/conversation-relay'
    }
  });
  const { baseUrl, wsUrl } = await listenServer(server);
  try {
    // Static UI assets
    for (const p of ['/', '/app.js', '/styles.css']) {
      const r = await fetch(`${baseUrl}${p}`);
      assert.equal(r.status, 200);
    }

    // /twiml ignores placeholder PUBLIC_BASE_URL & CONVERSATION_RELAY_WSS
    const twimlUrl = `${baseUrl}/twiml`;
    const sig = twilio.getExpectedTwilioSignature(authToken, twimlUrl, {});
    const twimlRes = await fetch(twimlUrl, { headers: { 'x-twilio-signature': sig } });
    assert.equal(twimlRes.status, 200);
    const xml = await twimlRes.text();
    assert.doesNotMatch(xml, /your-public-tunnel\.example\.com/);

    // Unsigned WS upgrade must fail with 403
    await assert.rejects(
      () =>
        new Promise((resolve, reject) => {
          const ws = new WebSocket(wsUrl);
          ws.once('open', resolve);
          ws.once('error', reject);
        })
    );

    // Signed WS upgrade must succeed
    const wsSig = twilio.getExpectedTwilioSignature(authToken, wsUrl, {});
    const signedWs = new WebSocket(wsUrl, { headers: { 'x-twilio-signature': wsSig } });
    await new Promise((resolve, reject) => {
      signedWs.once('open', resolve);
      signedWs.once('error', reject);
    });
    signedWs.close();
  } finally {
    await closeServer(server);
  }
});
