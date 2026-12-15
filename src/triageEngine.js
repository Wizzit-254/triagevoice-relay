/**
 * TriageVoice Relay — Twilio ConversationRelay, Clinical Routing Graph & SBAR Engine
 * Supports Twilio ConversationRelay JSON events (setup, prompt, interrupt, dtmf, language),
 * multilingual switching (en-US, sw-KE, es-ES), red-flag clinical routing,
 * OpenAI-compatible streaming LLM integration, and deterministic clinical-protocol fallback.
 */

export const SUPPORTED_LANGUAGES = {
  'en-US': {
    code: 'en-US',
    label: 'English (US)',
    ttsProvider: 'Google',
    voice: 'en-US-Journey-F',
    ttsLanguage: 'en-US',
    transcriptionLanguage: 'en-US',
    welcomeGreeting:
      'Hello, you have reached TriageVoice Clinic Relay. Briefly describe your symptoms or press 1 for emergencies.',
    setupReply:
      'TriageVoice Relay connected. Please state your main symptom and how long it has lasted.',
    interruptAck: 'Go ahead, I am listening.',
    repeatPrompt: 'I did not catch that. Could you repeat your main symptom?',
    emergencyDtmf:
      'Emergency priority flagged. Please stay on the line while we connect you to an on-call clinician.',
    emergencyPrompt:
      'Based on what you described, this requires immediate emergency attention. Escalating your SBAR summary to the on-call clinician now.',
    urgentPrompt:
      'Thank you. I have logged this as an urgent same-day priority. Do you have any allergies or existing medical conditions?',
    routinePrompt:
      'Got it. I have recorded your symptoms for a routine clinic follow-up. Any relevant medical history to add?',
    languageSwitched: 'Language switched to English. Please continue describing your symptoms.',
    transferSay:
      'Please hold while we connect you directly to the on-call triage clinician.'
  },
  'sw-KE': {
    code: 'sw-KE',
    label: 'Kiswahili (Kenya)',
    ttsProvider: 'Google',
    voice: 'sw-KE-Standard-A',
    ttsLanguage: 'sw-KE',
    transcriptionLanguage: 'sw-KE',
    welcomeGreeting:
      'Habari, umefikia TriageVoice Clinic Relay. Tafadhali eleza dalili zako kuu au bonyeza 1 kwa dharura.',
    setupReply:
      'TriageVoice Relay imeunganishwa. Tafadhali taja dalili yako kuu na muda ambao imedumu.',
    interruptAck: 'Endelea, nakusikiliza.',
    repeatPrompt: 'Sikupata hilo vizuri. Tafadhali rudia dalili yako kuu.',
    emergencyDtmf:
      'Kipaumbele cha dharura kimewekwa. Tafadhali subiri lainini tunapokuunganisha na daktari wa zamu.',
    emergencyPrompt:
      'Kulingana na maelezo yako, hii inahitaji huduma ya dharura mara moja. Ninatuma muhtasari wako wa SBAR kwa daktari wa zamu sasa.',
    urgentPrompt:
      'Asante. Nimeandika hili kama kipaumbele cha haraka cha leo. Je, una mzio wowote au magonjwa mengine?',
    routinePrompt:
      'Nimeelewa. Nimehifadhi dalili zako kwa miadi ya kawaida ya kliniki. Je, kuna historia yoyote ya afya ya kuongeza?',
    languageSwitched: 'Lugha imebadilishwa kuwa Kiswahili. Tafadhali endelea kueleza dalili zako.',
    transferSay:
      'Tafadhali subiri tunapokuunganisha moja kwa moja na muuguzi au daktari wa zamu.'
  },
  'es-ES': {
    code: 'es-ES',
    label: 'Español (ES)',
    ttsProvider: 'Google',
    voice: 'es-ES-Journey-F',
    ttsLanguage: 'es-ES',
    transcriptionLanguage: 'es-ES',
    welcomeGreeting:
      'Hola, ha llamado a TriageVoice Clinic Relay. Por favor describa sus síntomas o presione 1 para emergencias.',
    setupReply:
      'TriageVoice Relay conectado. Por favor indique su síntoma principal y cuánto tiempo lleva con él.',
    interruptAck: 'Adelante, le escucho.',
    repeatPrompt: 'No pude escucharle bien. ¿Podría repetir su síntoma principal?',
    emergencyDtmf:
      'Prioridad de emergencia activada. Por favor manténgase en la línea mientras le conectamos con un médico de guardia.',
    emergencyPrompt:
      'Según lo que describe, esto requiere atención de emergencia inmediata. Estoy enviando su resumen SBAR al médico de guardia ahora.',
    urgentPrompt:
      'Gracias. He registrado esto como prioridad urgente para hoy. ¿Tiene alguna alergia o condición médica previa?',
    routinePrompt:
      'Entendido. He registrado sus síntomas para una consulta de rutina. ¿Tiene algún antecedente médico que desee agregar?',
    languageSwitched: 'Idioma cambiado a español. Por favor continúe describiendo sus síntomas.',
    transferSay:
      'Por favor espere mientras le conectamos directamente con el personal clínico de guardia.'
  }
};

export function resolveLanguageConfig(code) {
  return SUPPORTED_LANGUAGES[code] || SUPPORTED_LANGUAGES['en-US'];
}

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function generateConversationRelayTwiML({
  websocketUrl,
  welcomeGreeting,
  language = 'en-US',
  voice,
  ttsProvider,
  dtmfDetection = true,
  interruptible = true,
  actionUrl
}) {
  const langCfg = resolveLanguageConfig(language);
  const safeGreeting = escapeXml(welcomeGreeting || langCfg.welcomeGreeting);
  const safeUrl = escapeXml(websocketUrl || 'wss://example.com/conversation-relay');
  const safeVoice = escapeXml(voice || langCfg.voice);
  const safeProvider = escapeXml(ttsProvider || langCfg.ttsProvider);
  const safeLang = escapeXml(langCfg.ttsLanguage);
  const safeTransLang = escapeXml(langCfg.transcriptionLanguage);
  const connectAttr = actionUrl ? ` action="${escapeXml(actionUrl)}"` : '';

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Response>',
    `  <Connect${connectAttr}>`,
    `    <ConversationRelay url="${safeUrl}" welcomeGreeting="${safeGreeting}" language="${safeLang}" transcriptionLanguage="${safeTransLang}" ttsProvider="${safeProvider}" voice="${safeVoice}" dtmfDetection="${Boolean(dtmfDetection)}" interruptible="${Boolean(interruptible)}" />`,
    '  </Connect>',
    '</Response>'
  ].join('\n');
}

export function generateWarmTransferTwiML({
  targetNumber,
  callerId,
  announcement,
  language = 'en-US'
}) {
  const langCfg = resolveLanguageConfig(language);
  const safeSay = escapeXml(announcement || langCfg.transferSay);
  const safeTarget = escapeXml(targetNumber || '+15550199999');
  const dialAttr = callerId ? ` callerId="${escapeXml(callerId)}"` : '';

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Response>',
    `  <Say language="${escapeXml(langCfg.ttsLanguage)}" voice="${escapeXml(langCfg.voice)}">${safeSay}</Say>`,
    `  <Dial${dialAttr} timeout="25">`,
    `    <Number>${safeTarget}</Number>`,
    '  </Dial>',
    '</Response>'
  ].join('\n');
}

const EMERGENCY_RULES = [
  { flag: 'chest_pain', category: 'cardiopulmonary', patterns: ['chest pain', 'maumivu ya kifua', 'dolor de pecho'] },
  {
    flag: 'respiratory_distress',
    category: 'cardiopulmonary',
    patterns: [
      'difficulty breathing',
      'shortness of breath',
      'cannot breathe',
      "can't breathe",
      'not breathing',
      'kupumua kwa shida',
      'kushindwa kupumua',
      'dificultad para respirar',
      'no puedo respirar'
    ]
  },
  {
    flag: 'altered_consciousness',
    category: 'neurological',
    patterns: ['unconscious', 'fainting', 'stroke', 'seizure', 'kuzimia', 'kiharusi', 'degedege', 'inconsciente', 'derrame', 'convulsiones']
  },
  {
    flag: 'severe_bleeding',
    category: 'hemorrhage',
    patterns: ['severe bleeding', 'heavy bleeding', 'kutokwa damu nyingi', 'sangrado severo']
  },
  {
    flag: 'acute_crisis',
    category: 'crisis',
    patterns: ['anaphylaxis', 'overdose', 'suicidal']
  }
];

const URGENT_RULES = [
  {
    flag: 'high_fever',
    category: 'febrile_gi',
    patterns: ['high fever', 'homa kali', 'fiebre alta']
  },
  {
    flag: 'persistent_vomiting_dehydration',
    category: 'febrile_gi',
    patterns: ['persistent vomiting', 'dehydration', 'kutapika', 'vómitos', 'vomitos']
  },
  {
    flag: 'acute_neuro_or_infection',
    category: 'general_acute',
    patterns: ['infection', 'dizziness', 'migraine', 'sprain', 'fracture', 'severe pain', 'burn', 'maambukizi', 'kizunguzungu', 'maumivu makali', 'infección', 'infeccion', 'mareos', 'migraña', 'dolor fuerte']
  }
];

export const CLINICAL_ROUTING_GRAPH = {
  EMERGENCY: {
    disposition: 'IMMEDIATE_WARM_TRANSFER',
    targetQueue: 'Emergency Triage Clinician / 999-911',
    defaultRecommendation: 'Escalate immediately to emergency clinician / warm transfer via <Dial>.'
  },
  URGENT: {
    disposition: 'SAME_DAY_NURSE_CALLBACK',
    targetQueue: 'Urgent Care Nurse Callback (<30 min)',
    defaultRecommendation: 'Schedule same-day nurse callback within 30 minutes and dispatch SBAR SMS.'
  },
  ROUTINE: {
    disposition: 'ROUTINE_CLINIC_SLOT',
    targetQueue: 'Primary Care Scheduling',
    defaultRecommendation: 'Offer next available routine clinic slot and send SMS prep.'
  }
};

export function assessRedFlags(text) {
  const lower = String(text || '').toLowerCase();
  const redFlags = [];
  let category = 'routine_intake';

  for (const rule of EMERGENCY_RULES) {
    if (rule.patterns.some((p) => lower.includes(p))) {
      redFlags.push(rule.flag);
      category = rule.category;
    }
  }
  if (redFlags.length > 0) {
    return {
      urgency: 'EMERGENCY',
      redFlags,
      category,
      ...CLINICAL_ROUTING_GRAPH.EMERGENCY
    };
  }

  for (const rule of URGENT_RULES) {
    if (rule.patterns.some((p) => lower.includes(p))) {
      redFlags.push(rule.flag);
      category = rule.category;
    }
  }
  if (redFlags.length > 0) {
    return {
      urgency: 'URGENT',
      redFlags,
      category,
      ...CLINICAL_ROUTING_GRAPH.URGENT
    };
  }

  return {
    urgency: 'ROUTINE',
    redFlags: [],
    category: 'routine_intake',
    ...CLINICAL_ROUTING_GRAPH.ROUTINE
  };
}

export function classifyUrgency(text) {
  return assessRedFlags(text).urgency;
}

export function detectLanguageSwitch(text) {
  const lower = String(text || '').toLowerCase();
  if (/\b(swahili|kiswahili)\b/.test(lower)) return 'sw-KE';
  if (/\b(spanish|español|espanol)\b/.test(lower)) return 'es-ES';
  if (/\b(english|inglés|ingles|kiingereza)\b/.test(lower)) return 'en-US';
  return null;
}

export function formatSbarSms(snapshot) {
  const sbar = snapshot?.sbar || {};
  const flags = Array.isArray(sbar.redFlags) && sbar.redFlags.length > 0 ? sbar.redFlags.join(', ') : 'none';
  return [
    `[TriageVoice SBAR] Call ${snapshot.callSid} (${snapshot.callerNumber || 'Unknown'})`,
    `Assessment: ${sbar.assessment || 'ROUTINE'} | Queue: ${sbar.targetQueue || 'Primary Care'}`,
    `Situation: ${sbar.situation || 'N/A'}`,
    `Background: ${sbar.background || 'N/A'}`,
    `RedFlags: ${flags}`,
    `Recommendation: ${sbar.recommendation || 'N/A'}`
  ].join('\n');
}

const URGENCY_RANK = { ROUTINE: 1, URGENT: 2, EMERGENCY: 3 };

function chunkTextForStreaming(text) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const chunks = [];
  for (let i = 0; i < words.length; i += 3) {
    const slice = words.slice(i, i + 3).join(' ');
    chunks.push(i + 3 < words.length ? `${slice} ` : slice);
  }
  return chunks.length > 0 ? chunks : [''];
}

export class TriageSession {
  constructor(callSid = 'CA-SAMPLE-001', options = {}) {
    this.callSid = callSid;
    this.callerNumber = options.callerNumber || 'Unknown';
    this.language = SUPPORTED_LANGUAGES[options.language] ? options.language : 'en-US';
    this.turns = [];
    this.interruptedCount = 0;
    this.mode = 'deterministic-fallback';
    this.llmModel = null;
    this.sbar = {
      situation: 'Pending caller statement',
      background: 'Not yet provided',
      assessment: 'ROUTINE',
      recommendation: 'Collect primary symptom and duration.',
      redFlags: [],
      disposition: CLINICAL_ROUTING_GRAPH.ROUTINE.disposition,
      targetQueue: CLINICAL_ROUTING_GRAPH.ROUTINE.targetQueue,
      clinicalStage: 'GREETING'
    };
  }

  setLanguage(langCode) {
    const cfg = resolveLanguageConfig(langCode);
    this.language = cfg.code;
    this.turns.push({ role: 'system', text: `Language set to ${cfg.label} (${cfg.code})` });
    return {
      type: 'language',
      ttsLanguage: cfg.ttsLanguage,
      transcriptionLanguage: cfg.transcriptionLanguage
    };
  }

  _applyClinicalRouting(utterance) {
    const assessment = assessRedFlags(utterance);
    if (this.sbar.situation === 'Pending caller statement') {
      this.sbar.situation = utterance;
      this.sbar.clinicalStage = 'CHIEF_COMPLAINT';
    } else {
      this.sbar.background =
        this.sbar.background === 'Not yet provided'
          ? utterance
          : `${this.sbar.background}; ${utterance}`;
      this.sbar.clinicalStage = 'HISTORY_CLARIFICATION';
    }

    for (const flag of assessment.redFlags) {
      if (!this.sbar.redFlags.includes(flag)) {
        this.sbar.redFlags.push(flag);
      }
    }

    if (URGENCY_RANK[assessment.urgency] >= URGENCY_RANK[this.sbar.assessment]) {
      this.sbar.assessment = assessment.urgency;
      const route = CLINICAL_ROUTING_GRAPH[this.sbar.assessment];
      this.sbar.disposition = route.disposition;
      this.sbar.targetQueue = route.targetQueue;
      this.sbar.recommendation = route.defaultRecommendation;
    }

    if (this.sbar.assessment === 'EMERGENCY') {
      this.sbar.clinicalStage = 'ESCALATION';
    }
  }

  _deterministicPromptReply() {
    const cfg = resolveLanguageConfig(this.language);
    if (this.sbar.assessment === 'EMERGENCY') {
      this.sbar.recommendation = 'Escalate immediately to emergency clinician / warm transfer via <Dial>.';
      return cfg.emergencyPrompt;
    }
    if (this.sbar.assessment === 'URGENT') {
      this.sbar.recommendation = 'Schedule same-day nurse callback within 30 minutes and dispatch SBAR SMS.';
      return cfg.urgentPrompt;
    }
    this.sbar.recommendation = 'Offer next available routine clinic slot and send SMS prep.';
    return cfg.routinePrompt;
  }

  handleEvent(event) {
    if (!event || !event.type) {
      throw new Error('Invalid ConversationRelay event: missing type.');
    }

    const cfg = resolveLanguageConfig(this.language);

    switch (event.type) {
      case 'setup': {
        this.callSid = event.callSid || this.callSid;
        this.callerNumber = event.from || this.callerNumber;
        const requestedLang = event.customParameters?.language || event.language;
        if (requestedLang && SUPPORTED_LANGUAGES[requestedLang]) {
          this.language = requestedLang;
        }
        const activeCfg = resolveLanguageConfig(this.language);
        this.sbar.clinicalStage = 'GREETING';
        this.turns.push({ role: 'agent', text: activeCfg.setupReply });
        return {
          type: 'text',
          token: activeCfg.setupReply,
          last: true
        };
      }

      case 'language': {
        const langFrame = this.setLanguage(event.ttsLanguage || event.language || 'en-US');
        const activeCfg = resolveLanguageConfig(this.language);
        this.turns.push({ role: 'agent', text: activeCfg.languageSwitched });
        return {
          type: 'text',
          token: activeCfg.languageSwitched,
          last: true,
          languageFrame: langFrame
        };
      }

      case 'dtmf': {
        const digit = String(event.digit || '');
        this.turns.push({ role: 'dtmf', text: `Pressed ${digit}` });
        if (digit === '1') {
          this.sbar.assessment = 'EMERGENCY';
          this.sbar.disposition = CLINICAL_ROUTING_GRAPH.EMERGENCY.disposition;
          this.sbar.targetQueue = CLINICAL_ROUTING_GRAPH.EMERGENCY.targetQueue;
          this.sbar.clinicalStage = 'ESCALATION';
          this.sbar.recommendation = 'Immediate warm transfer to emergency nurse / 999-911 guidance.';
          if (!this.sbar.redFlags.includes('dtmf_emergency_1')) {
            this.sbar.redFlags.push('dtmf_emergency_1');
          }
          this.turns.push({ role: 'agent', text: cfg.emergencyDtmf });
          return {
            type: 'text',
            token: cfg.emergencyDtmf,
            last: true
          };
        }
        if (digit === '2' || digit === '3' || digit === '0') {
          const map = { '2': 'sw-KE', '3': 'es-ES', '0': 'en-US' };
          const languageFrame = this.setLanguage(map[digit]);
          const activeCfg = resolveLanguageConfig(this.language);
          this.turns.push({ role: 'agent', text: activeCfg.languageSwitched });
          return {
            type: 'text',
            token: activeCfg.languageSwitched,
            last: true,
            languageFrame
          };
        }
        const ack = `Received keypad input ${digit}. Please continue describing your symptoms.`;
        this.turns.push({ role: 'agent', text: ack });
        return {
          type: 'text',
          token: ack,
          last: true
        };
      }

      case 'interrupt': {
        this.interruptedCount += 1;
        this.turns.push({ role: 'system', text: `Caller barge-in (interrupt #${this.interruptedCount})` });
        return {
          type: 'text',
          token: cfg.interruptAck,
          last: true
        };
      }

      case 'prompt': {
        const utterance = String(event.voicePrompt || '').trim();
        if (!utterance) {
          return { type: 'text', token: cfg.repeatPrompt, last: true };
        }
        this.turns.push({ role: 'caller', text: utterance });

        const switchedLang = detectLanguageSwitch(utterance);
        let languageFrame = null;
        if (switchedLang && switchedLang !== this.language) {
          languageFrame = this.setLanguage(switchedLang);
        }

        this._applyClinicalRouting(utterance);
        this.mode = 'deterministic-fallback';
        this.llmModel = null;
        const replyText = this._deterministicPromptReply();
        this.turns.push({ role: 'agent', text: replyText });
        return {
          type: 'text',
          token: replyText,
          last: true,
          ...(languageFrame ? { languageFrame } : {})
        };
      }

      default:
        throw new Error(`Unsupported ConversationRelay event type: ${event.type}`);
    }
  }

  /**
   * Async streaming handler for WebSocket ConversationRelay turns.
   * Supports real OpenAI-compatible SSE streaming when llmClient.isConfigured() is true,
   * and deterministic chunked clinical-protocol fallback otherwise.
   * Immediately aborts on AbortSignal (barge-in interrupt).
   */
  async streamEvent(event, { llmClient, signal, onToken, onLanguageChange, chunkDelayMs = 15 } = {}) {
    if (!event || !event.type) {
      throw new Error('Invalid ConversationRelay event: missing type.');
    }

    if (event.type !== 'prompt') {
      const reply = this.handleEvent(event);
      if (reply.languageFrame && onLanguageChange) {
        onLanguageChange(reply.languageFrame);
      }
      if (onToken && reply.token) {
        onToken(reply.token, true);
      }
      return { reply, aborted: false };
    }

    const utterance = String(event.voicePrompt || '').trim();
    const cfg = resolveLanguageConfig(this.language);
    if (!utterance) {
      if (onToken) onToken(cfg.repeatPrompt, true);
      return { reply: { type: 'text', token: cfg.repeatPrompt, last: true }, aborted: false };
    }

    this.turns.push({ role: 'caller', text: utterance });

    const switchedLang = detectLanguageSwitch(utterance);
    if (switchedLang && switchedLang !== this.language) {
      const languageFrame = this.setLanguage(switchedLang);
      if (onLanguageChange) {
        onLanguageChange(languageFrame);
      }
    }

    // Always run deterministic red-flag clinical routing first as a safety guardrail
    this._applyClinicalRouting(utterance);

    let fullReplyText = '';

    if (llmClient && llmClient.isConfigured()) {
      try {
        const result = await llmClient.streamTriageCompletion({
          utterance,
          language: this.language,
          sbar: this.sbar,
          turns: this.turns,
          signal,
          onToken: (token) => {
            if (signal?.aborted) return;
            fullReplyText += token;
            if (onToken) onToken(token, false);
          }
        });

        if (signal?.aborted) {
          return { aborted: true };
        }

        this.mode = 'live-llm';
        this.llmModel = result.model;

        // Merge extracted SBAR without ever downgrading red-flag urgency
        if (result.extractedSbar && typeof result.extractedSbar === 'object') {
          const ext = result.extractedSbar;
          if (ext.situation && typeof ext.situation === 'string') {
            this.sbar.situation = ext.situation;
          }
          if (ext.background && typeof ext.background === 'string') {
            this.sbar.background = ext.background;
          }
          if (ext.recommendation && typeof ext.recommendation === 'string') {
            this.sbar.recommendation = ext.recommendation;
          }
          const extUrgency = String(ext.assessment || '').toUpperCase();
          if (URGENCY_RANK[extUrgency] && URGENCY_RANK[extUrgency] > URGENCY_RANK[this.sbar.assessment]) {
            this.sbar.assessment = extUrgency;
            const route = CLINICAL_ROUTING_GRAPH[this.sbar.assessment];
            this.sbar.disposition = route.disposition;
            this.sbar.targetQueue = route.targetQueue;
          }
          if (Array.isArray(ext.redFlags)) {
            for (const f of ext.redFlags) {
              if (f && !this.sbar.redFlags.includes(String(f))) {
                this.sbar.redFlags.push(String(f));
              }
            }
          }
        }

        const finalSpoken = result.spokenText || fullReplyText;
        this.turns.push({ role: 'agent', text: finalSpoken });
        if (onToken) onToken('', true);
        return {
          reply: { type: 'text', token: finalSpoken, last: true },
          aborted: false
        };
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) {
          return { aborted: true };
        }
        // If partial tokens were already streamed to TTS, finalize cleanly rather than appending duplicate fallback text
        if (fullReplyText.trim().length > 0) {
          this.mode = 'live-llm';
          this.turns.push({ role: 'agent', text: fullReplyText.trim() });
          if (onToken) onToken('', true);
          return {
            reply: { type: 'text', token: fullReplyText.trim(), last: true },
            aborted: false
          };
        }
        // Fall through to deterministic clinical-protocol fallback if live LLM errored before emitting speech
        this.mode = 'deterministic-fallback';
        this.llmModel = null;
      }
    }

    // Honest deterministic clinical-protocol fallback streaming
    this.mode = 'deterministic-fallback';
    this.llmModel = null;
    const fallbackText = this._deterministicPromptReply();
    const chunks = chunkTextForStreaming(fallbackText);

    for (let i = 0; i < chunks.length; i++) {
      if (signal?.aborted) {
        return { aborted: true };
      }
      if (onToken) {
        onToken(chunks[i], false);
      }
      if (chunkDelayMs > 0 && i < chunks.length - 1) {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, chunkDelayMs);
          if (signal) {
            signal.addEventListener('abort', () => {
              clearTimeout(timer);
              resolve();
            }, { once: true });
          }
        });
      }
    }

    if (signal?.aborted) {
      return { aborted: true };
    }

    this.turns.push({ role: 'agent', text: fallbackText });
    if (onToken) onToken('', true);
    return {
      reply: { type: 'text', token: fallbackText, last: true },
      aborted: false
    };
  }

  getSnapshot() {
    return {
      callSid: this.callSid,
      callerNumber: this.callerNumber,
      language: this.language,
      mode: this.mode,
      llmModel: this.llmModel,
      interruptedCount: this.interruptedCount,
      sbar: {
        ...this.sbar,
        redFlags: [...this.sbar.redFlags]
      },
      turns: [...this.turns]
    };
  }
}
