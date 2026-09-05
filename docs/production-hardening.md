# Production hardening and release gate

This change is **not a production certification**. The application and agent must
be deployed together and validated with the actual identity, voice, storage and
job-runner configuration before conducting hiring interviews.

## Observed verification — 2026-09-05

Local verification used Windows and Node 25.6.0; the hosted Node 22 CI job has not
been executed remotely.

| Check | Actual result |
| --- | --- |
| `npm ci` / `npm ci --prefix agent` | Passed |
| `npm audit` / `npm audit --prefix agent` | Passed, zero vulnerabilities in each (retried with approved network access after sandbox errors) |
| `npm run lint` | Passed, zero warnings |
| `npm run typecheck` | Passed |
| `npm test` | Passed: 22 tests, including isolated real-Postgres integration/concurrency tests |
| `npm run typecheck --prefix agent` | Passed |
| `npm test --prefix agent` | Passed: 5 tests |
| `npx prisma validate` / `npx prisma generate` | Passed |
| All four migrations | Applied successfully only to disposable test databases |
| `npm run build`, existing environment | Failed fast: `APP_INTERNAL_URL`, `CRON_SECRET`, `NEXT_PUBLIC_APP_URL` missing/unsafe |
| Production-mode build with temporary overrides for those three settings | Passed; no `.env` file changed |
| Test-runner negative check | Invalid test database target rejected with exit code 1 |
| `git diff --check` | Passed |

The temporary build origins used `https://app.example.test` and a test-only cron
secret. This demonstrates compilation, not valid deployment connectivity. No
application database was migrated and no commit, push, PR, or deployment was made.

## Implemented protections

| Issue / root cause | Implementation | Regression coverage |
| --- | --- | --- |
| Private plan serialized into participant-visible room metadata | `src/lib/livekit.ts` publishes only session ID/version. `src/server/agent-config.ts` and `/api/internal/agent-config` use constant-time service authentication and current session/room/job checks. Agent fetches configuration internally; ideal-answer rubrics never go to it. | Metadata/browser/JWT allowlists, unauthorized APIs, wrong SID/job, concurrent joins |
| Evaluation could run while speech was still arriving | `access-policy.ts`, `session-lifecycle.ts`, `evaluate.ts`, session actions and recruiter UI require ended state and authoritative transcript-finalization marker. Completion and evaluation jobs commit together. Evaluation claims and writes have fencing tokens. | Active rejection, finalized acceptance, duplicate completion, one evaluation owner, stale SID, late transcript rejection |
| Invalid quotes were replaced with arbitrary transcript fragments | `evaluation-integrity.ts` removes substitution/fuzzy matching and requires exact candidate quotes, scoped to question attribution. Invalid evidence fails for review. | Hallucinated, paraphrased, missing, agent-speech, wrong-question, duplicate and valid evidence; real pipeline failure |
| Transcript instructions could influence evaluator instructions and scoring definitions | `evaluate.ts`, `schemas.ts`, `transcript-security.ts` separate quoted untrusted transcript data, validate strict output, reject known instruction attacks, restore server rubric labels/weights, calculate recommendation/overall server-side. | Adversarial inputs; malformed fields; unknown/duplicate keys; score bounds; provider output cannot override overall/recommendation/labels/weights |
| Trivial interview accepted by turn count | `interview-completeness.ts` centralizes minimum words, substantive answers, asked and required coverage. Fragments aggregate by original question. | Empty, yes/no, partial, reconnect fragments, complete; real pipeline marks trivial interview abandoned |
| Normal enqueue reset active/completed work; stale workers could commit | `background-jobs.ts` uses unique inserts, SKIP LOCKED claims, explicit failed retry, bounded attempts and fenced settlement. Raw timestamp comparisons explicitly use UTC. | Concurrent enqueue/claim, no reset, stale lease recovery, stale completion rejection, max attempts, failed-job retry; local non-UTC Postgres |
| Unknown Clerk roles became recruiters | `access-policy.ts`, `auth.ts`, Clerk webhook explicitly map known roles and fail closed to VIEWER | Role matrix, unknown roles, forged webhook rejection |
| Missing environment settings silently fell back to localhost | `production-env.ts`, `instrumentation.ts`, `next.config.ts`, `agent/env.ts` validate production URLs/secrets and selected providers | Missing/unsafe URLs, missing provider keys, public secret variables, agent startup rejection |
| Public endpoints had unbounded abuse and raw failure exposure | `rate-limit.ts` uses shared atomic Postgres budgets. `http.ts` bounds bodies and returns controlled errors; candidate/public/internal routes and expensive actions use these. | Concurrent rate budget, oversized body, sanitized errors, unauthorized internal APIs |
| Recording access/attachment and invite updates raced | Recording access is scoped before signing and checks session-owned keys. Webhook writes use SID/egress CAS. Invite rotation uses CAS and transactional email outbox. Template replacement locks the template. Existing quota transaction retained. | Cross-tenant/cross-session key rejection, signature tampering, duplicate webhooks, quota single winner/rollback |
| Agent transcript flush could lose a batch on thrown transport error | `agent/flush-queue.ts` retains failed batches and serializes final drain | Transport failure/retry, concurrent final drain, delayed Q1 transcript after Q2, follow-up attribution, one shutdown owner |

Tests are in `tests/security.test.ts`, `tests/postgres.test.ts`, and
`agent/reliability.test.ts`. Only external provider/LiveKit transport is replaced
where needed; transaction, SQL, SDK parsing, JWT signing and signature checks run
for real. This does not substitute for a live microphone/browser/vendor test.

## Test and CI operation

Use Node 22.15+ (CI uses Node 22). Run `npm ci`, `npm ci --prefix agent`,
`npm test`, and `npm test --prefix agent`.

`npm test` generates Prisma, deploys migrations, and runs unit/integration tests.
Without `TEST_DATABASE_URL`, it creates an isolated temporary Postgres instance,
bound to localhost, then removes that test data. It never uses the application's
DATABASE_URL. With an explicit test URL, the database name must end in `_test`;
the runner creates and removes only a unique schema for that invocation.
Do not supply a production database under a misleading test name.

CI uses a Postgres 16 service and runs clean installs, full dependency audits,
lint, app/agent typechecks, app/agent tests, Prisma validate/generate and a
production-mode build with non-secret fixture configuration. Remote CI has not
been run by this change (no push or PR was performed).

## Coordinated deployment

1. Back up the database and deploy the additive migration with
   `npx prisma migrate deploy`. No application database migration is run by tests.
2. Drain existing interviews before switching app and agent versions. Old live
   rooms may still contain private metadata; deleting/draining those rooms and
   rotating previously exposed invite links requires an operator decision.
   New joins scrub existing room metadata, but cannot undo prior disclosure.
3. Configure real HTTPS `NEXT_PUBLIC_APP_URL`, `APP_INTERNAL_URL`, LiveKit URLs,
   Clerk keys/webhook secret, token/internal/cron secrets and selected provider
   keys. Never place secrets in `NEXT_PUBLIC_*`. The agent must reach the internal
   endpoints with the same service secret; deployment protection must not redirect
   it to a login page. Do not weaken endpoint authentication to bypass protection.
4. Configure signed Clerk/LiveKit webhooks. Configure a durable scheduler for
   `/api/cron/jobs` every minute with `Authorization: Bearer CRON_SECRET`.
   `vercel.json` declares this schedule; the hosting plan must support it and a
   300-second function duration. Each request processes one job. Capacity must be
   sized and queue age monitored. Enqueue intentionally does not launch detached
   work inside serverless requests.
5. Keep S3 private, with public access blocked, TLS, least-privilege egress upload
   and application read credentials, encryption, and an approved lifecycle policy.
   Authorized playback uses short-lived signed URLs (10 minutes). No legacy public
   recording URL fallback is used. Audit historical public objects separately.
6. On non-Vercel hosts, strip user-supplied forwarded-IP headers and set them at
   the trusted ingress. Otherwise IP limits can be bypassed. Session/token budgets
   still apply. Bound request size and connection rates at ingress as well.

## Remaining release checks / risks

- Run a real-browser interview for each enabled voice provider: thinking pauses,
  interruptions, follow-ups, delayed ASR, reconnects, final transcript flush,
  recording and report delivery. Automated tests prove ownership/queue primitives,
  not perceptual conversational quality or vendor timing behavior.
- A crashed/replaced agent cannot silently resume the same room under another job
  identity. Graceful same-room candidate reconnect preserves state; agent-process
  recovery needs an operational restart/review policy. Missing finalization fails
  closed rather than scoring potentially incomplete speech.
- Prompt separation and known-attack detection reduce injection risk, but cannot
  prove an LLM's numeric judgment is unaffected by every possible adversarial
  utterance. Exact quotes prove provenance, not semantic relevance or fairness.
  Require recruiter review and representative adversarial/fairness evaluations;
  never automate hiring decisions solely from these reports.
- Word-count thresholds need language/role calibration (especially languages
  without whitespace segmentation). They detect trivial transcripts, not all
  low-information or repetitive answers.
- `retentionUntil` and its index are a foundation, not an automatic erasure system.
  Approve retention/deletion/legal-hold policy for transcripts, recordings, provider
  data, webhook payloads, logs, backups and existing sessions. No destructive
  retention job was enabled without such policy.
- Verify provider data-processing terms and enabled fallback providers before
  sending candidate data. No paid-provider calls were made by these tests.
- Baseline CSP blocks framing/objects and constrains forms/base URLs; nonce-based
  script CSP remains a separate browser-tested rollout with Clerk and Next.js.
- LiveKit creation/egress occurs while holding a session row lock. Join calls are
  serialized, but network failure or database rollback after an external success
  can still leave an orphan room/egress requiring reconciliation. Provider email
  idempotency has a bounded retention window; it is not an unlimited exactly-once
  delivery guarantee.
- Review legacy sessions without snapshots/finalization markers and historical
  private metadata exposure. Do not backfill a trusted finalization marker blindly.

The release verdict remains NOT PRODUCTION READY until deployment configuration,
live integration checks and the above operating policies are resolved.
