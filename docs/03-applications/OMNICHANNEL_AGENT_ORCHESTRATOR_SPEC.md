# Omnichannel Agent Orchestrator — Architecture & Build Spec

**Status:** Design Blueprint (build inside Dissafyt first, extract to Suru / multi-tenant later)  
**Channels:** WhatsApp (Meta Cloud API — *live*), Email (Resend Inbound + Outbound — *outbound live*), Voice / Phone Calls (Twilio / Telnyx WebSocket + live speech-to-speech — *planned on Cloud Run*)

---

## 1. Goal & Why Build Here First

Dissafyt already has real production traffic and deterministic business logic:
- **WhatsApp Cloud API (`v23.0`)** webhook, session state (`whatsapp_sessions`), message ledger (`whatsapp_messages`), and delivery status tracking.
- **Resend** transactional outbound email (`EmailService`).
- **Supabase** source of truth: `profiles` (with `email_verified_at` / `phone_verified_at`), `locations` (with GPS & `admin_fee_pct`), `services`, `staff` (online/offline, house-call GPS, travel rates, ratings), `bookings`, `house_call_requests`, `founder_passes` (Annual Cut Pass 12/24 + apparel perk), `orders`.
- **PayFast** payment link generation and ITN settlement.

Proving the orchestrator inside Dissafyt means **one brain across every channel** backed by real bookings, payments, and house calls — ready to extract into **Suru** (or any future client) purely by swapping `tenant_config` and the tool adapter.

---

## 2. Core Architecture

```text
  WhatsApp (Meta Webhook)        Email (Resend Inbound)        Phone Call (+27 WebSocket)
  /api/whatsapp/webhook          /api/email/inbound            Cloud Run: /voice/stream
            │                             │                              │
            └──────────────────────┬──────┴──────────────────────────────┘
                                   ▼
                Normalized InboundEnvelope (channel, tenant_id,
                fromAddress, text/transcript, attachments, metadata)
                                   │
                                   ▼
                  ┌──────────────────────────────────┐
                  │       Orchestrator Core          │
                  │  packages/api/src/orchestrator/  │
                  │  1. Load tenant_config           │
                  │  2. Resolve identity & verified  │
                  │     channels (email/phone)       │
                  │  3. Load unified thread memory   │
                  │  4. Route to specialist agent    │
                  └────────────────┬─────────────────┘
                                   │
          ┌───────────────┬────────┴────────┬─────────────────┐
          ▼               ▼                 ▼                 ▼
   Booking Agent   Commerce & Pass    Account & OTP    Support & Handover
  (Chairs + GPS    (Orders, Pre-      (Link email +    (FAQ, complaints,
   House Calls)     order, PayFast,    phone/WhatsApp   transcript summary
                    Annual Cut Pass)   verification)    -> alert human)
          │               │                 │                 │
          └───────────────┴────────┬────────┴─────────────────┘
                                   ▼
                  Deterministic Tool Layer (@dissafyt/api)
           (LLM never calculates prices, fees, slots, or PINs)
                                   │
                                   ▼
                  Channel-Aware OutboundFormatter
       • WhatsApp: short chat + reply buttons + clickable PayFast URL
       • Email: threaded HTML reply (In-Reply-To / References headers)
       • Voice: brief spoken response, NO URLs read aloud -> pushes
                PayFast link & 4-digit PIN straight to caller's WhatsApp
```

---

## 3. Data Model (Purely Additive — Extractable / Multi-Tenant)

When ready to implement, add one additive migration (`0030_omnichannel_orchestrator.sql`):

### `public.orchestrator_tenants`
| Column | Type | Purpose |
| :--- | :--- | :--- |
| `id` | `text PK` | e.g. `'dissafyt'`, later `'suru'` |
| `brand_name` | `text` | Display name used in prompts & replies |
| `system_persona` | `text` | Tone, language style, guardrails |
| `escalation_phone` | `text` | WhatsApp number for human handover alerts |
| `escalation_email` | `text` | Support email for escalated threads |
| `llm_provider` | `text` | `'gemini' \| 'openai_compatible'` |
| `llm_model` | `text` | e.g. Flash / Groq / Ollama model name |
| `active_channels` | `text[]` | `['whatsapp', 'email', 'voice']` |
| `is_active` | `boolean` | Kill switch per tenant |

### `public.conversations`
| Column | Type | Purpose |
| :--- | :--- | :--- |
| `id` | `uuid PK` | Unified conversation thread across channels |
| `tenant_id` | `text FK` | Links to `orchestrator_tenants` |
| `profile_id` | `uuid FK nullable` | Resolved Dissafyt user (cross-channel link!) |
| `channel` | `text` | `'whatsapp' \| 'email' \| 'voice'` |
| `external_address` | `text` | E.164 phone, email, or caller ID |
| `external_thread_ref` | `text nullable` | Email `Message-ID` / Call SID |
| `status` | `text` | `'ai_active' \| 'human_handover' \| 'closed'` |
| `active_agent` | `text` | `'router' \| 'booking' \| 'commerce' \| 'account' \| 'support'` |
| `rolling_summary` | `text nullable` | Compact cross-channel memory summary |
| `last_message_at` | `timestamptz` | Ordering & 24h WhatsApp window tracking |

### `public.conversation_messages`
| Column | Type | Purpose |
| :--- | :--- | :--- |
| `id` | `uuid PK` | Message / turn ID |
| `conversation_id` | `uuid FK` | Parent conversation |
| `direction` | `text` | `'inbound' \| 'outbound'` |
| `channel` | `text` | `'whatsapp' \| 'email' \| 'voice'` |
| `role` | `text` | `'user' \| 'assistant' \| 'tool' \| 'human'` |
| `body` | `text` | Message text or live call transcript turn |
| `tool_calls` | `jsonb` | Audit of deterministic tool calls & outputs |
| `metadata` | `jsonb` | Delivery status, audio duration, email headers |
| `created_at` | `timestamptz` | Timestamp |

> **Why cross-channel memory matters:** A client can **call** at 10:00 asking about slots, then **WhatsApp** at 11:00 saying *"book the 2pm one"* — resolving both via `profile_id` gives seamless continuity.

---

## 4. Shared Deterministic Tool Contract

Every specialist agent invokes strict typed wrappers around existing `@dissafyt/api` services:

| Specialist Agent | Tools (Exact Existing Backing Services) |
| :--- | :--- |
| **Booking** | `list_locations_and_services` (`BarbershopService`), `get_available_slots` (`BarbershopService`), `create_booking` (`BarbershopService`), `cancel_booking` (`BarbershopService` — ownership verified), `quote_house_call` (`HouseCallService`), `create_house_call` (`HouseCallService`) |
| **Commerce & Pass** | `get_order_status` (`OrderService`), `get_annual_pass_perk` (`FounderPassService`), `create_payfast_link` (`WhatsAppService.generatePayMeLink`) |
| **Account & Verify** | `find_profile` (`VerificationService`), `send_verification_otp` (`VerificationService`), `verify_otp` (`VerificationService`), `link_whatsapp_email` (`VerificationService`) |
| **Support & Handover** | `get_studio_info` (`BarbershopService.listLocations`), `escalate_to_human` (alerts `escalation_phone` / `escalation_email` with thread summary + `wa.me` link, flips conversation to `'human_handover'`) |

### Hard Guardrails
1. **Zero LLM math:** prices, 5% platform fees, travel fees (`base + km * rate`), and 4-digit arrival PINs come exclusively from tool responses.
2. **Channel-gated private data:** sensitive booking/order reads and cancellations require verified identity (`email_verified_at` or `phone_verified_at` matching the caller/sender).
3. **Human takeover pauses AI:** once `conversations.status = 'human_handover'`, the AI stops auto-replying until a human re-enables `'ai_active'`.
4. **Always have a fallback:** if the LLM provider times out or errors, WhatsApp falls back to the live native `Open Menu`, Email queues for human reply, and Voice offers call-back / WhatsApp handoff.

---

## 5. LLM & Voice Hosting Strategy

- **Text channels (WhatsApp + Email):** Run directly inside `apps/customer` on Vercel at first using a **swappable provider adapter**:
  - `LLM_PROVIDER=gemini` (strong function calling, low latency, zero GPU ops)
  - OR `LLM_PROVIDER=openai_compatible` (`LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY` — works unchanged with Groq, OpenRouter, Together, or a future **Ollama** server).
- **Voice channel (live phone call talking back):**
  - Vercel serverless cannot hold persistent bidirectional WebSocket audio streams.
  - Deploy **one thin Google Cloud Run worker** exposing `/voice/stream` (WebSocket).
  - Connect a `+27` South African telephony number (e.g., **Twilio** or **Telnyx** Media Streams) <-> Cloud Run <-> real-time speech-to-speech model (**Gemini Live API**), calling Dissafyt's **exact same HTTP tool endpoints** mid-call.
  - **Voice-to-WhatsApp handoff:** never read URLs aloud; trigger `WhatsAppService` mid-call to text the caller their PayFast link, directions, or 4-digit Arrival PIN.

---

## 6. Phased Implementation Plan

1. **Step 1 — Unified Data & Core (`packages/api/src/orchestrator/`):**
   - Migration `0030_omnichannel_orchestrator.sql` (`orchestrator_tenants`, `conversations`, `conversation_messages`) + seed `'dissafyt'` tenant.
   - `InboundEnvelope`, `OutboundAction`, swappable `LlmAdapter`, `Router`, and shared deterministic tool registry.
2. **Step 2 — Connect WhatsApp (Existing Webhook):**
   - Route freeform WhatsApp texts through `Orchestrator.handle(envelope)` while preserving instant deterministic buttons (`hc_accept_*`, `xslot:*`, `Open Menu` fallback).
3. **Step 3 — Connect Inbound Email (Resend Inbound):**
   - Add `POST /api/email/inbound` route on `apps/customer` -> normalize sender/subject/body/`Message-ID` -> run through the **same** `Orchestrator.handle(envelope)` -> reply with threaded email via `EmailService.send`.
4. **Step 4 — Verified-Only Outbound Gate (Old Phase 2):**
   - Enforce `email_verified_at` and `phone_verified_at` across all transactional notifications via a central `NotificationService`.
5. **Step 5 — Cloud Run Live Voice Worker (`/voice/stream`):**
   - Stand up a small Node/TypeScript WebSocket service on Google Cloud Run sharing the same tool API + tenant config.
   - Test end-to-end: call `+27` number -> ask for a slot -> agent checks live DB -> books chair -> sends PayFast link to caller's WhatsApp while still on the call.
6. **Step 6 — Extract to Suru:**
   - Add `'suru'` row in `orchestrator_tenants` + Suru tool endpoint adapter.
