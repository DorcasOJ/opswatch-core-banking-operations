# OpsWatch: Core Banking Operations & Transaction Monitoring

A self-initiated product prototype of a bank's internal operations tool. It runs on **synthetic data**, and the payment provider and money movement are **simulated**.

## The problem

When a payment fails or hangs, operations staff need to know what happened, whether the customer is owed money, and what is safe to do next. OpsWatch puts that in one place and blocks unsafe actions.

## Modules

| Module                 | What it does                                                          |
| ---------------------- | --------------------------------------------------------------------- |
| Transaction monitoring | Filter and search transactions with status and failure reason         |
| Investigation          | Timeline, API responses, internal vs provider record, reversal status |
| Reconciliation         | Four mismatch types, with propose-and-approve review                  |
| API health             | Uptime, p95 latency, error rate, failed requests                      |
| Audit log              | Who, when, before and after, reason; append-only                      |
| Alerts                 | Unreversed failures, delays, mismatches, failure spikes, API faults   |

## Run it

**Quickest (no install):** open `dist/index.html` in a browser. Everything runs in the page.

**Full stack with Docker:**

```bash
cp .env.example .env              # then change the secrets
docker compose up --build -d
docker compose exec api node server/seedDb.ts   # wipes and reloads demo data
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

| User id | Role                  |
| ------- | --------------------- |
| `ada`   | Operations analyst    |
| `tunde` | Operations supervisor |
| `ngozi` | Platform engineer     |
| `femi`  | Internal auditor      |

All share `DEMO_PASSWORD`. This is for demos only.

## Five-step walkthrough

1. As Ada, open `TXN-1001` (timed out, customer debited).
2. Requery the provider. It confirms failure.
3. Request a reversal.
4. Switch to Tunde and approve it.
5. Read the audit log.

## n8n alerts

1. Set `ALERT_WEBHOOK_URL` in `.env` to a Slack, Teams or Discord incoming webhook (adjust the message body if your tool needs another shape).
2. Open http://localhost:5678 and import `n8n/alerts-workflow.json`.
3. Activate the workflow. It sends each unsent critical alert, then marks it as notified.

The workflow reads secrets from environment variables, which `docker-compose.yml` permits with `N8N_BLOCK_ENV_ACCESS_IN_NODE=false`. Use n8n credentials instead outside a local demo.

## Architecture

```mermaid
flowchart LR
  U[Operations staff] --> W[React dashboard]
  W --> A[Node.js REST API]
  A --> S[Operations service]
  S --> D[(PostgreSQL)]
  N[n8n] -->|polls critical alerts| A
  N --> C[Team channel]
```

The browser demo runs the same `shared/service.ts` against an in-memory store.

## Layout

```
shared/   domain types, business rules, operations service, synthetic data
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

| Check                                                          | Status                                                 |
| -------------------------------------------------------------- | ------------------------------------------------------ |
| 33 tests, in-memory store                                      | Passed                                                 |
| 26 business-rule tests on PostgreSQL 16                        | Passed, using a temporary stand-in for the `pg` driver |
| Browser walkthrough (demo and signed-in API mode)              | Passed                                                 |
| `npm install` with real packages, Docker Compose, n8n workflow | **Not yet run**                                        |
| Type check of shared, server, test and web client code         | Passed with TypeScript 6                               |
| Type check of React `.tsx` files                               | **Not yet run**                                        |

## Known limits

- Shared demo password; production needs single sign-on, multi-factor and rate limiting.
- Reversals update records only; nothing posts to a ledger.
- Reconciliation and metrics read all rows; production would aggregate in the database.
- One writer at a time (database advisory lock).
- A failed debit with no provider record cannot be reversed; the confirmation flow is an open product question.

Built with the help of AI coding tools.
