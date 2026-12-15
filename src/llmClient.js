/**
 * OpenAI-compatible streaming LLM client for TriageVoice Relay.
 * Supports OpenAI, Kilo Code, Gemini OpenAI-compat, OpenRouter, or local vLLM/Ollama
 * via LLM_BASE_URL, LLM_API_KEY, and LLM_MODEL.
 *
 * When LLM_API_KEY is absent or a placeholder, isConfigured() returns false
 * and callers must use the deterministic clinical-protocol fallback.
 */

const PLACEHOLDER_KEYS = new Set([
  '',
  'your_llm_api_key_here',
  'your_openai_api_key_here',
  'sk-placeholder'
]);

export function createLlmClient(env = process.env) {
  const apiKey = String(env.LLM_API_KEY || '').trim();
  const baseUrl = String(env.LLM_BASE_URL || 'https://api.openai.com/v1').trim().replace(/\/$/, '');
  const model = String(env.LLM_MODEL || 'gpt-4o-mini').trim();

  function isConfigured() {
    return Boolean(apiKey) && !PLACEHOLDER_KEYS.has(apiKey.toLowerCase());
  }

  /**
   * Streams spoken voice triage tokens from an OpenAI-compatible /chat/completions endpoint.
   * The system prompt instructs the model to emit concise spoken text first, followed by
   * an optional <sbar_json>{...}</sbar_json> block that is stripped from spoken TTS output
   * and returned as structured SBAR metadata.
   */
  async function streamTriageCompletion({
    utterance,
    language = 'en-US',
    sbar,
    turns = [],
    signal,
    onToken
  }) {
    if (!isConfigured()) {
      throw new Error('LLM_API_KEY is not configured');
    }

    const langNames = {
      'en-US': 'English',
      'sw-KE': 'Kiswahili',
      'es-ES': 'Spanish'
    };
    const targetLang = langNames[language] || 'English';

    const systemPrompt = [
      'You are TriageVoice Relay, a calm, empathetic clinical voice triage assistant on a phone call.',
      `Respond ONLY in ${targetLang} (${language}).`,
      'Keep your spoken response concise (1-2 short sentences, zero medical jargon, suitable for text-to-speech).',
      'Never diagnose. Assess urgency (ROUTINE, URGENT, EMERGENCY) and ask one focused clarifying question or state escalation.',
      'After your spoken response, append on a new line:',
      '<sbar_json>{"situation":"...","background":"...","assessment":"ROUTINE|URGENT|EMERGENCY","recommendation":"...","redFlags":["..."]}</sbar_json>'
    ].join(' ');

    const historyMessages = turns
      .filter((t) => t.role === 'caller' || t.role === 'agent')
      .slice(-6)
      .map((t) => ({
        role: t.role === 'caller' ? 'user' : 'assistant',
        content: t.text
      }));

    const messages = [
      { role: 'system', content: systemPrompt },
      {
        role: 'system',
        content: `Current SBAR state: ${JSON.stringify(sbar)}`
      },
      ...historyMessages,
      { role: 'user', content: utterance }
    ];

    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        stream: true,
        temperature: 0.2,
        max_tokens: 260,
        messages
      }),
      signal
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`LLM HTTP ${response.status}: ${errText.slice(0, 200)}`);
    }

    if (!response.body) {
      throw new Error('LLM response body is empty');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = '';
    let fullText = '';
    let spokenSentLength = 0;
    let inSbarTag = false;

    const flushSpokenSafe = async () => {
      if (inSbarTag) return;
      const tagStart = fullText.search(/<sbar_json>/i);
      if (tagStart !== -1) {
        inSbarTag = true;
        const safeSlice = fullText.slice(spokenSentLength, tagStart);
        if (safeSlice && onToken) {
          await onToken(safeSlice);
        }
        spokenSentLength = tagStart;
        return;
      }

      // Hold back up to 11 chars in case '<sbar_json>' is split across chunks
      const safeEnd = Math.max(spokenSentLength, fullText.length - 11);
      if (safeEnd > spokenSentLength) {
        const chunk = fullText.slice(spokenSentLength, safeEnd);
        spokenSentLength = safeEnd;
        if (chunk && onToken) {
          await onToken(chunk);
        }
      }
    };

    try {
      while (true) {
        if (signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        const { value, done } = await reader.read();
        if (done) break;

        sseBuffer += decoder.decode(value, { stream: true });
        const lines = sseBuffer.split(/\r?\n/);
        sseBuffer = lines.pop() || '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payload = trimmed.slice(5).trim();
          if (payload === '[DONE]') continue;

          try {
            const parsed = JSON.parse(payload);
            const delta = parsed?.choices?.[0]?.delta?.content;
            if (typeof delta === 'string' && delta.length > 0) {
              fullText += delta;
              await flushSpokenSafe();
            }
          } catch {
            // Ignore malformed SSE keepalive/partial lines
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    // Flush any remaining non-tag spoken text
    if (!inSbarTag) {
      const tagStart = fullText.search(/<sbar_json>/i);
      const endIdx = tagStart !== -1 ? tagStart : fullText.length;
      if (endIdx > spokenSentLength) {
        const tail = fullText.slice(spokenSentLength, endIdx);
        spokenSentLength = endIdx;
        if (tail && onToken) {
          await onToken(tail);
        }
      }
    }

    let extractedSbar = null;
    const match = fullText.match(/<sbar_json>([\s\S]*?)<\/sbar_json>/i);
    if (match) {
      try {
        extractedSbar = JSON.parse(match[1].trim());
      } catch {
        extractedSbar = null;
      }
    }

    const spokenText = fullText.replace(/<sbar_json>[\s\S]*?<\/sbar_json>/gi, '').trim();
    return {
      spokenText,
      extractedSbar,
      model
    };
  }

  return {
    baseUrl,
    model,
    isConfigured,
    streamTriageCompletion
  };
}
