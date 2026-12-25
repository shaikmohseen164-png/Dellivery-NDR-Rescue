# Discovery Note: Dellivery NDR Rescue Pilot

**Prepared by:** Forward Deployed Engineer  
**Sponsor:** Ritu Malhotra, Head of Last-Mile Operations, Dellivery  
**Stakeholders:** Karan (TMS Engineering), Fatima (Gurugram NDR Desk Lead)  
**Pilot Dataset:** 2,000 open COD NDR events across 10 D2C brands · 300 labeled multilingual conversations  

---

## 1. Users & Stakeholders

- **End Customers (COD Shoppers):** Receive a WhatsApp-style rescue message shortly after a failed attempt. Across the 2,000-event feed, explicit language tags skew Hindi (`675`, 33.8%), untagged (`613`, 30.7%—often Hinglish or regional), English (`452`, 22.6%), and Tamil (`260`, 13.0%).
- **NDR Desk Associates (40-person team, Gurugram):** Currently call customers manually from spreadsheets. Need a single live inbox showing every active conversation, failure context, AI outcome, and one-click human takeover for edge cases, non-replies, and escalations.
- **Last-Mile Ops Head (Ritu):** Needs RTO reduction proof, median time-to-resolve visibility, and unit economics (**target < ₹10 per rescued shipment** vs. ₹150–₹200 two-way RTO freight).
- **TMS Engineering (Karan):** Owns the legacy transport API (`30 req/min/key`, flaky `5xx`, paginated at `50/page`, unreliable webhooks). Hard invariant: **zero duplicate re-attempts**.
- **Legal & Brand Partners (10 pilot brands):** Hard prohibitions on raw customer phone numbers or addresses in third-party AI logs, mandatory immediate opt-out on `STOP`, and zero unauthorized discounts, refunds, or free-delivery promises.

## 2. Today's Process & Bottlenecks

1. Courier logs a failed COD attempt (`NDR`) in the TMS. In the pilot pack, failures split into:
   - `CUSTOMER_NOT_REACHABLE`: 757 (37.9%)
   - `ADDRESS_ISSUE`: 462 (23.1%)
   - `FUTURE_DELIVERY_REQUESTED`: 270 (13.5%)
   - `CUSTOMER_REFUSED`: 266 (13.3%)
   - `COD_NOT_READY`: 245 (12.3%)
2. NDR events sit in exported spreadsheets; the 40-person desk places outbound phone calls hours later—often after the courier hub has already marked the shipment for Return-to-Origin (RTO).
3. Manual reach rate is **~35%**. Address fixes are frequently rejected downstream because wrong or incomplete pincodes are entered without serviceability validation.
4. Retries without idempotency keys caused a past vendor to double-book courier runs, incurring carrier penalties.

## 3. Measurable Success Metrics

| Metric | Baseline | 4-Week Pilot Target | How Measured |
| :--- | :--- | :--- | :--- |
| **RTO Rate (pilot brands)** | 31% | **< 24%** | TMS terminal status (`RTO` vs `DELIVERED`) across pilot cohorts |
| **Re-attempt Success Rate** | Manual baseline | **> 70%** | % of agent-rescheduled shipments delivered on next run |
| **Median Time to Resolve** | Multi-hour / next day | **< 2 hours** (outreach < 30 min) | `attempt_at` → confirmed TMS write-back timestamp |
| **Rescue Cost per Shipment** | Manual desk labor | **< ₹10 / rescued AWB** | LLM token cost + messaging/voice estimate ÷ rescued count |
| **Safety Compliance** | Ad-hoc scripts | **0 violations** | 0 PII leaks in LLM logs, 0 false promises, 0 messages after `STOP` |
| **Duplicate Re-attempts** | Occasional vendor dupes | **0** | Unique `Idempotency-Key` + pre-retry shipment state verification |

## 4. Pilot Scope & Non-Scope

**In Scope (5-Day Build)**
- Dual-ingestion TMS client: paginated polling (`per_page=50`) + webhook receiver (`/api/webhooks/tms`), token-bucket rate limit (`< 30/min`), jittered backoff on `5xx`/`429`, and idempotent write-backs verified against shipment state on lost responses.
- Multilingual WhatsApp-style rescue agent (English, Hinglish Roman script, Hindi Devanagari, Tamil script) tailored per failure reason with explicit customer confirmation before write-back.
- Mandatory pincode check (`GET /v1/pincodes/{pincode}`) before every address update.
- Guardrails: PII masking in LLM prompts/logs, no-discount/no-refund filter, polite closure on abuse, off-topic redirect, one-shot reminder cap, and immediate `STOP` → TMS opt-out.
- Ops console with live queue, filters, shipment timeline, human takeover, brand-level policy config, and an automated eval harness on all 300 labeled conversations.
- Bonus: Outbound localized voice call generation (Gemini TTS) for no-reply escalations and an interactive pincode checker.

**Explicitly Out of Scope**
- Live WhatsApp Business API (BSP) onboarding and Meta template approval (simulated cleanly in-app; transport adapter swaps cleanly).
- Real payment gateway orchestration (TMS sends the prepaid payment link on `/payment-mode`).
- Automated refund issuance, partial discounts, or carrier SLA penalty disputes.
- Modifying courier mobile apps or warehouse manifest software.

## 5. Key Risks & Mitigations

1. **Duplicate re-attempt on lost write response:** Network drops or `502/504` after TMS commits the write. *Mitigation:* Persist a deterministic `Idempotency-Key` before calling TMS, inspect `GET /v1/shipments/{awb}` after ambiguous failures, and retry only with the identical key.
2. **Legacy TMS rate limit (30/min) exhaustion:** Burst polling starves real-time customer write-backs. *Mitigation:* Per-key sliding-window rate limiter prioritizing customer write-backs and pincode checks over background NDR page polls.
3. **Unintended discount/refund promises:** Brands previously billed Dellivery for unauthorized 10% offers. *Mitigation:* Hard system policy + post-generation multilingual guardrail scanner blocking promise phrases and falling back to safe copy.
4. **PII exposure in AI logs:** Legal prohibits sending customer phone numbers or stored addresses to third-party LLM logs. *Mitigation:* Regex/field masker strips phone numbers, emails, and existing addresses before LLM dispatch and redacts debug prompt logs; `store: false` set on every Gemini interaction.
5. **Sunday / out-of-window reschedules:** TMS rejects dates outside today..+3 days (IST) or on Sundays. *Mitigation:* Server-side IST calendar validator shifts Sunday requests to the next valid delivery day and confirms the exact date before writing back.

## 6. Week-1 Real Rollout Measurement Plan

- **Shadow Day 1–2:** Ingest 100% of NDR events for 2 friendly brands (e.g., Bewakoof, Plum); compare AI proposed actions against desk calls on accuracy and false-promise rate.
- **Canary Day 3–5:** Enable live outreach on 10% of `CUSTOMER_NOT_REACHABLE` and `ADDRESS_ISSUE` traffic; track outreach latency (target `< 5 min` p95), reply rate by language, pincode rejection rate, `STOP` rate, and TMS `5xx`/retry recovery rate.
- **Review Gate (End of Week 1):** Audit every wrong reschedule or ops takeover, review ₹ cost/rescue vs. ₹10 ceiling, and tune per-brand tone/action rules before expanding to all 10 brands.
