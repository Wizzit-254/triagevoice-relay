import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { createAppServer } from '../src/server.js';

const args = process.argv.slice(2);
const paceArg = args.find((a) => a.startsWith('--pace='));
const PACE_MS = Number(paceArg ? paceArg.split('=')[1] : (process.env.DEMO_PACE_MS ?? 0));
const EXTERNAL_URL = process.env.DEMO_BASE_URL ? process.env.DEMO_BASE_URL.replace(/\/$/, '') : null;

const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

function banner(step, title) {
  const line = '='.repeat(68);
  console.log(`\n${line}`);
  console.log(`  [${step}] ${title}`);
  console.log(line);
}

async function fetchJson(url, options) {
  const res = await fetch(url, options);
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Expected JSON from ${url} (HTTP ${res.status}), got: ${text.slice(0, 120)}`);
  }
  return { status: res.status, json };
}

function connectWs(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`WebSocket connection timeout: ${wsUrl}`));
    }, 5000);
    ws.once('open', () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function createFrameCollector(ws) {
  const queue = [];
  const waiters = [];

  ws.on('message', (raw) => {
    const frame = JSON.parse(raw.toString('utf8'));
    if (waiters.length > 0) {
      const resolve = waiters.shift();
      resolve(frame);
    } else {
      queue.push(frame);
    }
  });

  function nextFrame(timeoutMs = 5000) {
    if (queue.length > 0) {
      return Promise.resolve(queue.shift());
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.indexOf(onFrame);
        if (idx !== -1) waiters.splice(idx, 1);
        reject(new Error('Timed out waiting for WebSocket frame'));
      }, timeoutMs);
      const onFrame = (frame) => {
        clearTimeout(timer);
        resolve(frame);
      };
      waiters.push(onFrame);
    });
  }

  async function collectUntilLast(timeoutMs = 5000) {
    const frames = [];
    while (true) {
      const frame = await nextFrame(timeoutMs);
      frames.push(frame);
      if (frame.type === 'text' && frame.last === true) {
        return frames;
      }
    }
  }

  function drain() {
    queue.length = 0;
  }

  return { nextFrame, collectUntilLast, drain };
}

async function run() {
  let server = null;
  let baseUrl = EXTERNAL_URL;
  const callSid = `CA-DEMO-${Date.now()}`;

  if (!baseUrl) {
    server = createAppServer({ port: 0, chunkDelayMs: 12 });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  }

  const wsUrl = baseUrl.replace(/^http:/, 'ws:').replace(/^https:/, 'wss:') + '/conversation-relay';
  let ws = null;

  try {
    console.log('\nTriageVoice Relay — Faceless Demo Walkthrough');
    console.log(`Target Server : ${baseUrl}`);
    console.log(`WebSocket URL : ${wsUrl}`);
    console.log(`Call SID      : ${callSid}`);

    // STEP 1: Status & TwiML
    banner('STEP 1/5', 'Server Status & Twilio TwiML Endpoints (/api/status, /twiml)');
    const statusRes = await fetchJson(`${baseUrl}/api/status`);
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.json.ok, true);
    console.log(`Engine Mode   : ${statusRes.json.llmMode}`);
    console.log(`Languages     : ${statusRes.json.supportedLanguages.map((l) => l.code).join(', ')}`);

    const twimlRes = await fetch(`${baseUrl}/twiml?language=en-US`);
    assert.equal(twimlRes.status, 200);
    const twimlXml = await twimlRes.text();
    assert.match(twimlXml, /<ConversationRelay/);
    assert.match(twimlXml, /\/conversation-relay/);
    console.log('GET /twiml    : HTTP 200 OK (<ConversationRelay> verified)');

    const transferRes = await fetch(`${baseUrl}/twiml/transfer?language=en-US`);
    assert.equal(transferRes.status, 200);
    const transferXml = await transferRes.text();
    assert.match(transferXml, /<Dial/);
    console.log('GET /twiml/transfer : HTTP 200 OK (<Dial> warm-transfer verified)');
    await sleep(PACE_MS);

    // STEP 2: ConversationRelay WS Setup + English Emergency Streaming
    banner('STEP 2/5', 'WebSocket /conversation-relay: Call Setup & English Emergency Stream');
    ws = await connectWs(wsUrl);
    const collector = createFrameCollector(ws);

    ws.send(JSON.stringify({
      type: 'setup',
      callSid,
      from: '+15550104242',
      language: 'en-US',
      reset: true
    }));
    const setupReply = await collector.nextFrame();
    assert.equal(setupReply.type, 'text');
    console.log(`Setup Greeting: ${setupReply.token}`);

    const enPrompt = 'I have severe chest pain and difficulty breathing';
    console.log(`Caller (EN)   : "${enPrompt}"`);
    ws.send(JSON.stringify({ type: 'prompt', voicePrompt: enPrompt, chunkDelayMs: 8 }));
    const enFrames = await collector.collectUntilLast();
    const enText = enFrames.filter((f) => f.type === 'text').map((f) => f.token).join('');
    assert.ok(enText.length > 0, 'Expected non-empty English triage stream');
    console.log(`Stream Frames : ${enFrames.length} frames`);
    console.log(`Agent (EN)    : ${enText}`);
    await sleep(PACE_MS);

    // STEP 3: Barge-In Interrupt
    banner('STEP 3/5', 'Barge-In Interrupt: Mid-Stream Cancellation');
    ws.send(JSON.stringify({
      type: 'prompt',
      voicePrompt: 'Can you also tell me your clinic hours and parking instructions?',
      chunkDelayMs: 60
    }));
    const firstChunk = await collector.nextFrame();
    assert.equal(firstChunk.type, 'text');
    console.log(`Partial Chunk : "${firstChunk.token.trim()}" -> sending barge-in interrupt!`);

    ws.send(JSON.stringify({
      type: 'interrupt',
      utteranceUntilInterrupt: 'Wait, connect me now'
    }));

    // Wait briefly for interrupt ack frame
    let interruptAck = null;
    for (let i = 0; i < 10; i++) {
      const f = await collector.nextFrame(2000);
      if (f.type === 'text' && f.last === true) {
        interruptAck = f;
        break;
      }
    }
    assert.ok(interruptAck, 'Expected interrupt acknowledgement frame');
    const afterInterrupt = await fetchJson(`${baseUrl}/api/session?callSid=${encodeURIComponent(callSid)}`);
    assert.ok(afterInterrupt.json.snapshot.interruptedCount >= 1, 'Expected interruptedCount >= 1');
    console.log(`Interrupt Ack : ${interruptAck.token}`);
    console.log(`Interrupts    : ${afterInterrupt.json.snapshot.interruptedCount} recorded`);
    collector.drain();
    await sleep(PACE_MS);

    // STEP 4: Kiswahili & Spanish Language Switching
    banner('STEP 4/5', 'Multilingual Switching: Kiswahili (sw-KE) & Spanish (es-ES)');

    // Kiswahili
    ws.send(JSON.stringify({ type: 'language', ttsLanguage: 'sw-KE' }));
    const swLangFrame = await collector.nextFrame();
    const swAckFrame = await collector.nextFrame();
    assert.equal(swLangFrame.type, 'language');
    assert.equal(swLangFrame.ttsLanguage, 'sw-KE');
    console.log(`Switched -> sw-KE: ${swAckFrame.token}`);

    const swPrompt = 'Nina homa kali na maumivu makali tangu jana';
    console.log(`Caller (SW)   : "${swPrompt}"`);
    ws.send(JSON.stringify({ type: 'prompt', voicePrompt: swPrompt, chunkDelayMs: 8 }));
    const swFrames = await collector.collectUntilLast();
    const swText = swFrames.filter((f) => f.type === 'text').map((f) => f.token).join('');
    assert.ok(swText.length > 0);
    console.log(`Agent (SW)    : ${swText}`);

    // Spanish
    ws.send(JSON.stringify({ type: 'language', ttsLanguage: 'es-ES' }));
    const esLangFrame = await collector.nextFrame();
    const esAckFrame = await collector.nextFrame();
    assert.equal(esLangFrame.type, 'language');
    assert.equal(esLangFrame.ttsLanguage, 'es-ES');
    console.log(`Switched -> es-ES: ${esAckFrame.token}`);

    const esPrompt = 'Tengo fiebre alta y mareos desde ayer';
    console.log(`Caller (ES)   : "${esPrompt}"`);
    ws.send(JSON.stringify({ type: 'prompt', voicePrompt: esPrompt, chunkDelayMs: 8 }));
    const esFrames = await collector.collectUntilLast();
    const esText = esFrames.filter((f) => f.type === 'text').map((f) => f.token).join('');
    assert.ok(esText.length > 0);
    console.log(`Agent (ES)    : ${esText}`);
    await sleep(PACE_MS);

    // STEP 5: SBAR SMS Dispatch
    banner('STEP 5/5', 'SBAR Clinical Summary & /api/dispatch-sms');
    const smsRes = await fetchJson(`${baseUrl}/api/dispatch-sms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ callSid })
    });
    assert.equal(smsRes.status, 200);
    assert.equal(smsRes.json.ok, true);
    assert.ok(smsRes.json.body.includes('SBAR'), 'Expected SBAR in SMS payload');
    console.log(`Dispatch Mode : ${smsRes.json.mode}`);
    console.log(`Target Number : ${smsRes.json.to}`);
    console.log('SMS Payload   :\n' + smsRes.json.body.split('\n').map((l) => `  | ${l}`).join('\n'));

    console.log('\n[PASS] TriageVoice Relay demo walkthrough completed cleanly.\n');
  } finally {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.close();
    }
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  }
}

run().catch((err) => {
  console.error('\n[FAIL] Demo walkthrough error:', err);
  process.exit(1);
});
