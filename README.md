# TriageVoice Relay

**Hackathon:** Twilio Voice AI Hackathon  
**License:** MIT  
**Stack:** Node.js HTTP + `ws` WebSocket Server, `twilio` SDK (ConversationRelay TwiML, `<Dial>` warm transfer, webhook signature validation, SMS REST), OpenAI-Compatible Streaming LLM + Deterministic Clinical-Protocol Fallback, SBAR Dispatcher Console

## Features
- **Real Twilio ConversationRelay WebSocket (`/conversation-relay`):** Handles `setup`, `prompt`, `interrupt`, `dtmf`, and `language` JSON frames, streaming `{ type: 'text', token, last }` chunks and cancelling in-flight streams immediately on `interrupt` (barge-in).
- **Multilingual Switching (`en-US`, `sw-KE`, `es-ES`):** Supports dynamic language switching via TwiML attributes, `{ type: 'language' }` frames, DTMF (`2` = Swahili, `3` = Spanish, `0` = English), or spoken language requests.
- **OpenAI-Compatible Streaming LLM + Honest Fallback (`src/llmClient.js`):** Streams `/chat/completions` (`LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`) with `<sbar_json>` extraction and a deterministic red-flag clinical-routing guardrail. When `LLM_API_KEY` is unconfigured, runs in **deterministic clinical-protocol fallback** mode (labelled explicitly in `/api/status` and the UI).
- **Twilio Security & Clinical Escalation:** `twilio.validateRequest` webhook signature verification (gated by `TWILIO_VALIDATE_SIGNATURE=true`), warm-transfer TwiML (`/twiml/transfer` with `<Dial>`), and SBAR SMS dispatch (`/api/dispatch-sms` via Twilio REST or dry-run preview).
- **Live Dispatcher Console (`public/`):** Browser WebSocket client with real-time token streaming, barge-in interrupt button, language switcher, SBAR & red-flag routing card, and TwiML/SMS previews.

## Setup & Local Verification
1. Install dependencies:
   ```bash
   npm install
   ```
2. (Optional) Copy `.env.example` to `.env` and add your `LLM_API_KEY`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `CONVERSATION_RELAY_WSS` tunnel URL.
3. Start the server:
   ```bash
   npm start
   ```
4. Open `http://localhost:8103` in your browser to test the live WebSocket console, barge-in cancellation, multilingual switching, and SBAR dispatch.
5. Run the unit & WebSocket integration test suite:
   ```bash
   npm test
   ```

## What Works Locally vs. External Submission Blockers
- **Works locally right now:** Full HTTP + WebSocket `/conversation-relay` server, deterministic clinical-protocol fallback, mocked/live OpenAI-compatible SSE streaming, Twilio signature verification (HTTP + WS upgrade), warm-transfer TwiML, SMS dry-run preview, and 9/9 automated tests.
- **External blockers (require user action):**
  1. Twilio account, voice-capable phone number, and SMS-enabled `TWILIO_FROM_NUMBER`.
  2. Public HTTPS/WSS tunnel or cloud host (e.g., ngrok, Cloud Run, Render) for Twilio webhook & ConversationRelay `wss://` callbacks.
  3. Live `LLM_API_KEY` configured in `.env` (if live LLM responses are desired for the demo).
  4. `<3 min` YouTube demo video recorded by the user.
  5. Public GitHub repository URL and final Devpost submission review.
