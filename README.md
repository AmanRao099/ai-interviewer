# AI Video Interviewer

Companies build an interview from a job description, send a tokenized link, and get an
evidence-backed evaluation report after the candidate finishes a live video interview
with an AI interviewer.

## Architecture

```
Browser (candidate)                 LiveKit Cloud                Agent worker (Node)
  /interview/[token]  ──join──▶  room + metadata  ◀── job ──▶  OpenAI Realtime API
        │                              │                             │
        │  WebRTC audio/video ─────────┤                             │ turns
        │                              │ room_finished               ▼
        └── untrusted diagnostics ─▶ Next.js API ◀── /api/internal/transcript
                                        │
                                        ├── Postgres (Prisma)
                                        └── durable jobs + evaluation ──▶ EvaluationReport
```

Two processes:

1. **Next.js app** — dashboard, candidate interview page, API routes, evaluation.
2. **`agent/` worker** — a standalone LiveKit agent that conducts the interview. It has no
   database credentials; everything reaches Postgres through bearer-authenticated internal
   API routes.

### Why these choices

| Decision | Reason |
| --- | --- |
| Speech-to-speech (Gemini Live or OpenAI Realtime) over Deepgram + LLM + ElevenLabs | One network hop instead of three. Barge-in and turn detection happen inside the model, so interruption handling is not something we hand-roll. |
| Evaluation is post-hoc, not live | The agent conducts; a separate pass judges. Scoring can then be re-run, audited, and version-pinned without re-interviewing anyone. |
| `expectedRubric` never leaves the server | The agent is never given the ideal answer, so it cannot leak it under any prompt. |
| Overall score computed in code, not by the model | Models judge competencies well and do arithmetic badly. The weighted roll-up and the recommendation threshold are deterministic. |
| Browser buffer is untrusted diagnostics | Candidate-controlled browser turns and flags are retained for incident review but never merged into the authoritative transcript or scored. |

## Setup

### 1. Dependencies

```bash
npm install
npm run agent:install
```

### 2. Environment

```bash
cp .env.example .env.local   # Next.js runtime
cp .env.example .env         # Prisma CLI + agent worker
```

Every variable is documented inline in `.env.example`. Minimum to boot:
`DATABASE_URL`, `DIRECT_URL`, Clerk keys, LiveKit keys, `OPENAI_API_KEY`,
`ANTHROPIC_API_KEY`, `TOKEN_SIGNING_SECRET`, `INTERNAL_API_SECRET`.

Generate the two secrets:

```bash
openssl rand -hex 32
```

### 3. Database

```bash
npm run db:migrate      # or db:push for a throwaway database
npm run db:seed         # optional demo organization + published interview
```

### Running it for free

Every external service has a no-credit-card tier that covers development:

| Piece | Free option | Limits that will actually bite |
| --- | --- | --- |
| Database | Neon free tier | 0.5 GB storage, project sleeps when idle |
| Auth | Clerk free tier | 10k monthly active users |
| WebRTC | LiveKit Cloud free tier | Monthly connection minutes |
| Realtime voice | Gemini Live (`VOICE_PROVIDER=google`) | Concurrent sessions, requests/minute |
| Rubric + evaluation | Gemini 2.5 Flash (`EVALUATION_PROVIDER=google`) | Requests/minute and /day |
| Email | Resend free tier | 100/day, and only to verified addresses until you add a domain |

One Google AI Studio key covers both AI jobs. Put it in `GOOGLE_GENERATIVE_AI_API_KEY`
*and* `GOOGLE_API_KEY` — the Vercel AI SDK reads the first, the LiveKit plugin the second.

**Do not run real candidates through the free tier.** Google's free Gemini tier may use
submitted data — including interview audio and transcripts — to improve their products.
Paid Gemini and Vertex AI do not. This is a legal problem, not just a preference: candidate
interview recordings are personal data, and in most jurisdictions you cannot hand them to a
third party for model training without explicit informed consent. Switch to a paid tier, or
to `VOICE_PROVIDER=openai` / `EVALUATION_PROVIDER=anthropic`, before going live.

### 4. External services

**Clerk** — enable Organizations. Add a webhook to `https://<your-host>/api/webhooks/clerk`
subscribed to `user.*`, `organization.*`, and `organizationMembership.*`. Put the signing
secret in `CLERK_WEBHOOK_SECRET`.

**LiveKit** — create a project, copy the `wss://` URL, API key and secret. Add a webhook
pointing at `https://<your-host>/api/webhooks/livekit`. `room_finished` is what triggers
evaluation, so this is not optional.

**Recording (optional)** — configure a private S3/R2 bucket for LiveKit Egress. Playback is
organization-authorized and uses short-lived signed URLs; do not expose the bucket publicly.

**Resend (optional)** — without `RESEND_API_KEY`, invites are created but not emailed. The
UI shows a copyable link, so nothing is blocked.

### 5. Run

Three terminals:

```bash
npm run dev          # Next.js
npm run agent:dev    # LiveKit agent worker
npx prisma studio    # optional
```

The agent worker must be running or candidates will join a room with no interviewer.

For local development, LiveKit Cloud cannot reach `localhost` webhooks — use a tunnel
(`ngrok http 3000`) and point both `NEXT_PUBLIC_APP_URL` and the LiveKit webhook URL at it.

## Flow

1. Recruiter pastes a job description → `generateRubricPlan` returns competencies, questions,
   and a private rubric per question. Recruiter edits, then publishes.
2. Recruiter invites candidates → one `InterviewSession` per candidate with a signed token.
3. Candidate opens `/interview/[token]` → consent, device check, then `POST .../join` creates
   the LiveKit room with only safe session identifiers and returns a scoped access token.
4. The agent worker fetches private configuration from `/api/internal/agent-config` using
   service authentication and current room/job authorization, then conducts the interview.
   Turns stream to `/api/internal/transcript`; shutdown seals them via
   `/api/internal/transcript-finalize` before evaluation may run.
5. Room closes → `room_finished` webhook → durable database job → `evaluateSession` →
   `EvaluationReport` with per-question scores, verified quotes, and a recommendation.
6. Recruiter reads the report at `/dashboard/sessions/[id]` with video ⇄ transcript sync.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Next.js dev server |
| `npm run build` | `prisma generate` + production build |
| `npm run typecheck` | TypeScript, no emit |
| `npm test` | Unit/security tests and isolated real-Postgres concurrency tests (Node 22.15+) |
| `npm test --prefix agent` | Agent turn ownership, flush, transport and shutdown tests |
| `npm run db:migrate` | Create and apply a migration |
| `npm run db:studio` | Prisma Studio |
| `npm run agent:dev` | Agent worker with reload |
| `npm run agent:start` | Agent worker, production mode |

## Deployment

Read the [production release gate and migration runbook](docs/production-hardening.md).
A successful build alone is not a production-readiness certification.

**App** — Vercel or any Node host. Set every variable from `.env.example`. `npm run build`
runs `prisma generate` first. Run `npm run db:deploy` before starting the new release. Vercel
uses `vercel.json` to process durable jobs every minute. On another host, call
`GET /api/cron/jobs` every minute with `Authorization: Bearer <CRON_SECRET>`.

**Agent worker** — *not* serverless. It holds long-lived WebRTC and WebSocket connections, so
it needs a persistent process (Render, Fly, Railway, ECS, a VM). Deploy the `agent/` directory,
set `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `OPENAI_API_KEY`,
`INTERNAL_API_SECRET`, and `APP_INTERNAL_URL` (the deployed app's origin), then run
`npm start`. Scale horizontally; LiveKit load-balances jobs across workers.

## Responsible use

The evaluation prompt is explicitly instructed to score only what the candidate said, to
ignore protected characteristics and their proxies, and to treat ASR noise as transcription
error rather than candidate error. Questions that were never asked are scored neutrally so a
candidate is never penalised for the interviewer's omission.

None of that makes the output a hiring decision. `ReportReview` exists so a human verdict is
recorded alongside the model's without overwriting it, and the report footer says so. If you
deploy this, check your jurisdiction's rules on automated employment decision tools —
NYC Local Law 144, the EU AI Act, and Illinois HB 2557 all have requirements this codebase
gives you the data for but does not satisfy on your behalf.
