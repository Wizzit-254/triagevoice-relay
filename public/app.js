const CALL_SID = 'CA-DEMO-001';

const el = {
  wsStatus: document.getElementById('ws-status'),
  llmBadge: document.getElementById('llm-mode-badge'),
  langSelect: document.getElementById('lang-select'),
  reply: document.getElementById('agent-reply'),
  transcript: document.getElementById('transcript'),
  wsFrames: document.getElementById('ws-frames'),
  urgency: document.getElementById('urgency-badge'),
  stage: document.getElementById('clinical-stage'),
  interruptCount: document.getElementById('interrupt-count'),
  s: document.getElementById('sbar-s'),
  b: document.getElementById('sbar-b'),
  a: document.getElementById('sbar-a'),
  flags: document.getElementById('sbar-flags'),
  queue: document.getElementById('sbar-queue'),
  r: document.getElementById('sbar-r'),
  twimlTitle: document.getElementById('twiml-title'),
  twiml: document.getElementById('twiml-preview'),
  dispatchStatus: document.getElementById('dispatch-status'),
  input: document.getElementById('voice-input')
};

let ws = null;
let streamingBuffer = '';

function logFrame(direction, payload) {
  const li = document.createElement('li');
  li.textContent = `${direction} ${JSON.stringify(payload)}`;
  el.wsFrames.prepend(li);
  while (el.wsFrames.children.length > 30) {
    el.wsFrames.removeChild(el.wsFrames.lastChild);
  }
}

function renderSnapshot(snap) {
  if (!snap) return;
  el.urgency.textContent = snap.sbar.assessment;
  el.urgency.className = `urgency ${snap.sbar.assessment}`;
  el.stage.textContent = snap.sbar.clinicalStage || 'GREETING';
  el.interruptCount.textContent = String(snap.interruptedCount || 0);
  el.s.textContent = snap.sbar.situation;
  el.b.textContent = snap.sbar.background;
  el.a.textContent = snap.sbar.assessment;
  el.flags.textContent =
    Array.isArray(snap.sbar.redFlags) && snap.sbar.redFlags.length > 0
      ? snap.sbar.redFlags.join(', ')
      : 'None detected';
  el.queue.textContent = snap.sbar.targetQueue || 'Primary Care Scheduling';
  el.r.textContent = snap.sbar.recommendation;

  if (snap.language && el.langSelect.value !== snap.language) {
    el.langSelect.value = snap.language;
  }

  el.transcript.innerHTML = '';
  for (const t of snap.turns || []) {
    const li = document.createElement('li');
    const strong = document.createElement('strong');
    strong.textContent = `[${t.role}] `;
    li.appendChild(strong);
    li.appendChild(document.createTextNode(t.text));
    el.transcript.appendChild(li);
  }
}

async function syncSession() {
  const res = await fetch(`/api/session?callSid=${encodeURIComponent(CALL_SID)}`);
  const data = await res.json();
  renderSnapshot(data.snapshot);
}

async function loadStatus() {
  try {
    const res = await fetch('/api/status');
    const data = await res.json();
    if (data.llmMode === 'live-llm') {
      el.llmBadge.textContent = `Engine: Live LLM (${data.llmModel})`;
      el.llmBadge.className = 'status-pill live';
    } else {
      el.llmBadge.textContent = 'Engine: Deterministic Clinical Fallback';
      el.llmBadge.className = 'status-pill fallback';
    }
  } catch {
    el.llmBadge.textContent = 'Engine: Unavailable';
  }
}

async function loadTwiml(type = 'relay') {
  const lang = el.langSelect.value || 'en-US';
  if (type === 'transfer') {
    el.twimlTitle.innerHTML = 'Generated <code>/twiml/transfer</code> (&lt;Dial&gt;) Preview';
    const res = await fetch(`/twiml/transfer?language=${encodeURIComponent(lang)}`);
    el.twiml.textContent = await res.text();
  } else {
    el.twimlTitle.innerHTML = 'Generated <code>/twiml</code> Endpoint Preview';
    const res = await fetch(`/twiml?language=${encodeURIComponent(lang)}`);
    el.twiml.textContent = await res.text();
  }
}

function connectWebSocket() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}/conversation-relay`);

  ws.addEventListener('open', () => {
    el.wsStatus.textContent = 'WS: Connected (/conversation-relay)';
    el.wsStatus.className = 'status-pill online';
  });

  ws.addEventListener('close', () => {
    el.wsStatus.textContent = 'WS: Disconnected';
    el.wsStatus.className = 'status-pill offline';
  });

  ws.addEventListener('message', async (msg) => {
    let frame;
    try {
      frame = JSON.parse(msg.data);
    } catch {
      return;
    }
    logFrame('←', frame);

    if (frame.type === 'language' && frame.ttsLanguage) {
      el.langSelect.value = frame.ttsLanguage;
      loadTwiml('relay');
    }

    if (frame.type === 'text') {
      if (frame.token) {
        streamingBuffer += frame.token;
        el.reply.textContent = `Agent Reply: ${streamingBuffer}`;
      }
      if (frame.last) {
        streamingBuffer = '';
        await syncSession();
      }
    }
  });
}

function sendWsFrame(frame) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    streamingBuffer = '';
    logFrame('→', frame);
    ws.send(JSON.stringify(frame));
    return true;
  }
  return false;
}

async function sendHttpFallback(event, reset = false) {
  const res = await fetch('/api/simulate-turn', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ callSid: CALL_SID, event, reset })
  });
  const data = await res.json();
  if (data.reply) {
    el.reply.textContent = `Agent Reply: ${data.reply.token}`;
  } else if (reset) {
    el.reply.textContent = 'Agent Reply: Session reset. Click Simulate Call Setup.';
  }
  renderSnapshot(data.snapshot);
}

document.getElementById('btn-setup').addEventListener('click', () => {
  const frame = {
    type: 'setup',
    callSid: CALL_SID,
    from: '+254700000001',
    language: el.langSelect.value,
    reset: true
  };
  if (!sendWsFrame(frame)) sendHttpFallback(frame, true);
});

document.getElementById('btn-dtmf').addEventListener('click', () => {
  const frame = { type: 'dtmf', digit: '1' };
  if (!sendWsFrame(frame)) sendHttpFallback(frame);
});

document.getElementById('btn-interrupt').addEventListener('click', () => {
  const frame = { type: 'interrupt' };
  if (!sendWsFrame(frame)) sendHttpFallback(frame);
});

document.getElementById('btn-reset').addEventListener('click', async () => {
  streamingBuffer = '';
  await sendHttpFallback(null, true);
  if (ws && ws.readyState === WebSocket.OPEN) {
    sendWsFrame({
      type: 'setup',
      callSid: CALL_SID,
      from: '+254700000001',
      language: el.langSelect.value,
      reset: true
    });
  }
});

el.langSelect.addEventListener('change', () => {
  const lang = el.langSelect.value;
  loadTwiml('relay');
  const frame = { type: 'language', ttsLanguage: lang, transcriptionLanguage: lang };
  if (!sendWsFrame(frame)) sendHttpFallback(frame);
});

document.getElementById('turn-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = el.input.value.trim();
  if (!text) return;
  const slowStream = document.getElementById('slow-stream')?.checked;
  const frame = {
    type: 'prompt',
    voicePrompt: text,
    ...(slowStream ? { chunkDelayMs: 180 } : {})
  };
  if (!sendWsFrame(frame)) sendHttpFallback(frame);
  el.input.value = '';
});

document.querySelectorAll('.chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    const prompt = btn.getAttribute('data-prompt') || '';
    el.input.value = prompt;
    el.input.focus();
  });
});

document.getElementById('btn-sms-dispatch').addEventListener('click', async () => {
  const res = await fetch('/api/dispatch-sms', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ callSid: CALL_SID })
  });
  const data = await res.json();
  el.dispatchStatus.classList.remove('hidden');
  el.dispatchStatus.textContent = `[SMS Mode: ${data.mode}] To: ${data.to}\n${data.body}`;
});

document.getElementById('btn-transfer-twiml').addEventListener('click', () => loadTwiml('transfer'));
document.getElementById('btn-relay-twiml').addEventListener('click', () => loadTwiml('relay'));

loadStatus();
loadTwiml('relay');
syncSession();
connectWebSocket();
