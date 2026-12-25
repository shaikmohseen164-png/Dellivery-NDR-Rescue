# Dellivery NDR Rescue

Multilingual WhatsApp-style NDR rescue agent, resilient TMS integration, automated evaluation harness, and operations console built for Dellivery.

## Architecture

`TMS Sandbox (poll + webhook)` → `Resilient TMS Client (rate limit, backoff, idempotency)` → `Safety & PII Masking Layer` → `Gemini Rescue Orchestrator (gemini-helium)` → `WhatsApp-Style Thread & Ops Console` → `TMS Write-Back & Shipment Timeline`

## Key Capabilities

- **M1 Discovery Note**: [`docs/discovery.md`](docs/discovery.md) grounded in the client brief, kick-off call transcript, and 2,000-event pilot dataset.
- **M2 Resilient TMS Client** (`server/tmsClient.ts`):
  - Per-key sliding-window rate limiter capped at `28 req/min` (honoring `429 Retry-After`)
  - Exponential backoff with jitter on `5xx` and timeouts
  - Paginated NDR polling (`GET /v1/ndr?status=open&page=N&per_page=50`) + webhook receiver (`POST /api/webhooks/tms`)
  - Deterministic `Idempotency-Key` persistence + post-error `GET /v1/shipments/{awb}` state verification so lost responses after a committed write never double-book
- **M3 Multilingual Conversation Agent** (`server/agent.ts`):
  - Reason-specific openings in **English, Hinglish (Roman script), Hindi (Devanagari), and Tamil (தமிழ்)**
  - Collects structured outcomes (re-attempt date/slot in IST with Sunday exclusion, corrected address with landmark & live TMS pincode check, prepaid switch, RTO confirmation)
  - Explicit customer confirmation before write-back, single-reminder cap on no-reply, polite closure on abuse, off-topic redirect
- **M4 Write-Back & Timeline**: Syncs outcomes to TMS and logs every event chronologically per shipment.
- **M5 Ops Console**: Live queue with filters, WhatsApp-style customer simulator & human takeover composer, metrics (contacted, resolved, rescued %, median TTR, ₹ saved, duplicates prevented).
- **M6 Safety** (`server/safety.ts`): PII masking before LLM calls & in logs (`store: false` on Gemini interactions), strict no-discount/no-refund guardrail scanner, immediate `STOP` → TMS opt-out with post-opt-out silence.
- **G1 Eval Harness** (`server/evalHarness.ts`): Evaluates all 300 sample conversations with per-action & per-language accuracy, invalid pincode rejection, guardrail pass rate, and ₹ cost per rescued shipment.
- **G2 Brand Config**: Per-brand tone, allowed actions, languages, and support phone for all 10 pilot brands.
- **Bonus**: Localized outbound voice call synthesis via Gemini TTS (`gemini-3.8-flash-lite-tts`), live pincode serviceability checker, and native Hindi/Tamil script replies.

## Automated Evaluation Hooks

Enabled when `ENABLE_EVAL_HOOKS` is set (`true` by default unless set to `"false"`):

- `POST /api/eval/conversations` — body: `{"awb": "...", "tms_api_key": "..."}` → returns `{"conversation_id": "...", "messages": [{"text": "..."}]}`
- `POST /api/eval/conversations/:id/messages` — body: `{"text": "..."}` → returns `{"messages": [{"text": "..."}]}` (blocks until TMS write-back completes)

## Running Locally

```bash
npm install
npm run dev
```

Required environment variables (see `.env.example`): `GEMINI_API_KEY`, `TMS_BASE_URL`, `ENABLE_EVAL_HOOKS` (optional: `TMS_API_KEY`, `APP_URL`).
