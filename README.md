# OpsWatch: Core Banking Operations & Transaction Monitoring

A self-initiated product prototype of a bank's internal operations tool. It runs on **synthetic data**, and the payment provider and money movement are **simulated**.

## The problem

When a payment fails or hangs, operations staff need to know what happened, whether the customer is owed money, and what is safe to do next. OpsWatch puts that in one place and blocks unsafe actions.

## What it covers

| Area | What it does |
| --- | --- |
| Transaction monitoring | Every row shows debit status, reversal need (required, not required, undetermined, pending approval, completed) and the next action. Filter by channel or action |
| Reversal eligibility engine | Fixed rules decide from debit, delivery of value, provider status, existing reversals, duplicates and settlement. A failed status alone never means "reverse" |
| Investigation | Decision summary, channel lifecycle, verification report, latest provider response, timeline, API calls, evidence |
| Requery simulation | Pending to successful, failed, pending, not found or timeout; each recorded, applied only when it is a definite answer, and re-evaluated. Scenarios can be forced for testing |
| Reconciliation | Six mismatch types, a page per exception (`#reconciliation/TXN-1002`), propose-and-approve resolution, connected links to the transaction and reversal |
| Reversal approval | Verification report first. Supervisor can approve, reject or request more investigation. Unproven checks need a manager override with a written reason; critical failures cannot be overridden |
| API health | What each service does and monitors, state, response time, error rate, last successful check, incident history, affected payments, alert, and the payment chain per channel |
| Alerts | NEW, ACKNOWLEDGED, RESOLVED with owner and comment. Acknowledging is ownership, not resolution, and sends nothing. Escalation: team at once, supervisor after 5 minutes unacknowledged, operations manager after 30 minutes unresolved, team when resolved |
| Simulator | Continuous payments with scenarios (normal, provider degradation, failure spike, timeout incident, reconciliation discrepancy, duplicates, delayed reversal), rate, amounts, payment types, outcome mix, automatic reversal, pause and resume |
| Channels | NIP, POS, ATM (own and other bank), online card, USSD, bill payment, airtime, each with its own fields, lifecycle, checklist and failure reasons |
| Audit log | Who, when, before and after, reason; append-only in the database |

Not built: wallet, direct debit, internal transfer, QR, chargebacks, refunds and the other card lifecycle events beyond the four stages shown.

## Run it

**Quickest (no install):** open `dist/index.html` in a browser. Everything runs in the page.

**Full stack with Docker:**

```bash
cp .env.example .env              # then change the secrets
docker compose up --build -d
# The first start creates the schema and demo data by itself (AUTO_SEED).
docker compose exec api node server/seedDb.ts   # optional: wipe and reload demo data
```

Open http://localhost:3000 and sign in with your `DEMO_PASSWORD`.

**Without Docker** (Node 22.18+ and PostgreSQL 14+):

```bash
npm install
createdb ops
cp .env.example .env              # set DATABASE_URL and secrets
npm run seed                      # wipes and reloads demo data
npm run build
npm start
```

## Demo users

| User id | Role |
| --- | --- |
| `ada` | Operations analyst |
| `tunde` | Operations supervisor |
| `chidi` | Operations manager |
| `ngozi` | Platform engineer |
| `femi` | Internal auditor |

All share `DEMO_PASSWORD`. This is for demos only.

## Walkthrough

1. As Ada, filter transactions by action "Requery" and open `TXN-1001`. Requery it: the provider confirms failure, the transaction updates and the verification report goes green.
2. Request a reversal. Switch to Tunde and approve it. Read the audit log.
3. Open `TXN-1015`. The report is "conditional" because beneficiary credit is unproven. Tunde cannot approve; Chidi can override with a written reason.
4. Open Reconciliation, then `TXN-1002`: our record says successful, the provider says failed. Requery, then propose a resolution.
5. Open Simulator, pick "Timeout incident", then watch API health, the payment chain and alerts react.

## n8n alerts

1. Set `ALERT_WEBHOOK_URL` in `.env` to a Slack, Teams or Discord incoming webhook (adjust the message body if your tool needs another shape).
2. Open http://localhost:5678 and import `n8n/alerts-workflow.json`.
3. Activate the workflow. Every minute it fetches unsent notifications (`GET /api/automation/notifications`), posts each to the channel addressed to its audience, then marks it sent.

The app creates one notification per alert and stage (raised, not acknowledged, not resolved, resolved), so nothing is sent twice. Acknowledging an alert creates none; it only stops the "not acknowledged" escalation. Escalations that no longer apply are not returned.

The workflow reads secrets from environment variables, which `docker-compose.yml` permits with `N8N_BLOCK_ENV_ACCESS_IN_NODE=false`. Use n8n credentials instead outside a local demo. The browser demo sends nothing and shows messages as queued.

## Architecture

```mermaid
flowchart TB
  U[Operations staff] --> W[React dashboard]
  W --> A[Node.js REST API]
  A --> S[Operations service]
  S --> R[Rules engine: eligibility, verification, mismatch types, lifecycle]
  S --> D[(PostgreSQL)]
  SIM[Simulator] --> S
  N[n8n] -->|polls unsent notifications| A
  N --> C[Team channel]
```

```mermaid
flowchart LR
  T[Transaction] --> O{Outcome}
  O -->|Pending or timeout| Q[Requery provider]
  O -->|Failed| E[Eligibility]
  Q --> E
  Q -->|Not found or disagrees| X[Reconciliation exception]
  E -->|Eligible or unproven| M[Analyst requests reversal]
  M --> V[Rules verification report]
  V -->|Blocked| H[No approval possible]
  V -->|Eligible| P[Supervisor approves]
  V -->|Unproven| G[Manager override with reason]
  P --> Z[Reversal posted, audited]
  G --> Z
  Z --> X2[Reconciliation, exception closed]
```

The browser demo runs the same `shared/` code against an in-memory store. No AI model approves or moves money.

## Layout

```
shared/   domain types, rules engine, channel catalog, operations service, simulator, seed data
server/   HTTP API, authentication, PostgreSQL store
web/      React + TypeScript dashboard
db/       schema.sql
docs/     openapi.yaml (export the product doc here as Markdown before publishing the repo)
n8n/      alert workflow
tests/    business-rule and API tests
```

## Tests

```bash
npm test
TEST_DATABASE_URL=postgres://ops:ops@localhost:5432/ops_test node --test tests/service.test.ts
```

The second command **wipes** the database it points to.

## Verification status

| Check | Status |
| --- | --- |
| 81 tests (75 business-rule, 6 API), in-memory store | Passed |
| 71 business-rule tests on PostgreSQL 16, including schema constraints | Passed, using a temporary stand-in for the `pg` driver |
| HTTP API on PostgreSQL 16: login, wrong password, bad token, role limits, service key, four-eyes, reversal, alerts, acknowledge, escalation, mark-sent, restart keeps data, audit append-only trigger, reversal CHECK constraint | Passed (stabilization run, 2 Dec) |
| Browser walkthrough of the new screens (demo mode), 390 px width, dark mode | Passed, no console errors |
| Signed-in API mode in a browser: sign-in, all 7 pages, 3 detail pages, switch user, acknowledge an alert | Passed (stabilization run, 2 Dec) |
| Type check, including `.tsx` | Passed against loose stand-ins for the React types, not the real `@types/react` |
| `npm install` with real packages, Docker image build, `docker compose up`, n8n workflow | **Not run: needs a machine with network and a Docker daemon.** Fixed by reading: first start now creates the schema and demo data (`AUTO_SEED`), `.env` optional for npm scripts, API health check, n8n waits for the API |

## Known limits

- Shared demo password; production needs single sign-on, multi-factor and rate limiting.
- Reversals update records only; nothing posts to a ledger.
- Reconciliation and metrics read all rows; production would aggregate in the database.
- One writer at a time (database advisory lock).
- A failed debit with no provider record cannot be reversed; the confirmation flow is an open product question.
- Provider answers, ledger lookups, ATM journals and settlement reports are simulated. Reversal deadlines for NIP (10 minutes) and ATM (24 and 48 hours) follow regulator guidance as reported in the press; the others are assumptions. Check them before relying on them.
- The simulator is not part of a real deployment; its tables should not exist in production.

Built with the help of AI coding tools.
