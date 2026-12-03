# Core Ops / OpsWatch — API Documentation

> **Document status:** Working API reference.  
> **Scope:** Routes and behaviours confirmed by the supplied application context and test output.  
> **Important:** This is not a complete OpenAPI specification. Only route paths explicitly identified in the project context are presented as confirmed. Other route groups are described by capability, without inventing endpoint paths or payload schemas.

## 1. Overview

Core Ops exposes a REST API for transaction operations, provider requery, reconciliation, reversal controls, alerts, service health, simulator controls, audit records, metrics, and automation notifications.

The local API instance used in the current n8n integration has been reachable at:

```text
http://localhost:3010
```

From the n8n Docker container, the tested host address is:

```text
http://host.docker.internal:3010
```

The Core Ops health endpoint was tested successfully and returned HTTP `200` with:

```json
{
  "status": "ok"
}
```

## 2. Authentication and Authorisation

### 2.1 User authentication

The automated tests verify that the API:

- Rejects requests without a valid token.
- Rejects an incorrect password.
- Rejects expired tokens.
- Rejects tampered tokens.
- Enforces role-based permissions.
- Validates request bodies.

The exact login route, token format, expiry duration, and response schema are not included in the supplied route inventory. Confirm these from the current source before publishing a full authentication contract.

### 2.2 Service authentication

Automation routes use a service key supplied in the request header:

```http
x-service-key: <SERVICE_KEY>
```

Requests without the correct service key are rejected by the service-authentication middleware.

Keep the service key in n8n credentials or protected environment configuration. Do not commit it to source control or include a real key in documentation.

## 3. Confirmed Automation Endpoints

### 3.1 Get pending notifications

Retrieves notifications waiting to be delivered by an automation worker.

**Request**

```http
GET /api/automation/notifications
x-service-key: <SERVICE_KEY>
```

**Local example**

```bash
curl -i "http://localhost:3010/api/automation/notifications" \
  -H "x-service-key: YOUR_SERVICE_KEY"
```

**n8n Docker URL**

```text
http://host.docker.internal:3010/api/automation/notifications
```

**Authentication:** Service key required.

**Behaviour confirmed by tests:**

- The route requires the service key.
- The route returns unsent notifications only.

**Notification fields observed in the current workflow input:**

| Field       | Description                                                            |
| ----------- | ---------------------------------------------------------------------- |
| `id`        | Unique notification record ID. Used to mark this notification as sent. |
| `alertId`   | ID of the parent alert.                                                |
| `stage`     | Notification stage, e.g. `RAISED`.                                     |
| `audience`  | Intended recipient group, e.g. `Operations team`.                      |
| `message`   | Human-readable notification message.                                   |
| `createdAt` | Notification creation timestamp.                                       |
| `sentAt`    | Delivery timestamp; observed as `null` while pending.                  |

**Observed example response item**

```json
{
  "id": "54d6dac8-a031-4294-8209-1d604dd4f99c-RAISED",
  "alertId": "54d6dac8-a031-4294-8209-1d604dd4f99c",
  "stage": "RAISED",
  "audience": "Operations team",
  "message": "[CRITICAL] TXN-1005 failed after debit and is not yet reversed (past reversal deadline)",
  "createdAt": "2026-12-01T22:25:04.543Z",
  "sentAt": null
}
```

The example is based on observed workflow data. It should not be interpreted as an exhaustive schema for every notification type.

### 3.2 Mark a notification as sent

Marks one notification record as sent after the downstream notification destination has accepted it.

**Request**

```http
POST /api/automation/notifications/{id}/sent
x-service-key: <SERVICE_KEY>
```

**Example**

```bash
curl -i -X POST \
  "http://localhost:3010/api/automation/notifications/54d6dac8-a031-4294-8209-1d604dd4f99c-RAISED/sent" \
  -H "x-service-key: YOUR_SERVICE_KEY"
```

**Authentication:** Service key required.

**Path parameter**

| Parameter | Required | Description                                               |
| --------- | -------- | --------------------------------------------------------- |
| `id`      | Yes      | The notification record's `id`, not its parent `alertId`. |

**Implementation reference:** The application route invokes `ops.markSent(params[0]!)`.

**Integration guidance:**

1. Retrieve pending notifications.
2. Process each notification individually.
3. Send the notification to the configured destination.
4. Only after successful delivery, call this endpoint with that notification's `id`.
5. If delivery fails, do not mark the notification as sent; leave it available for retry.

The exact success response, duplicate-call behaviour, and error response schema should be confirmed from the current implementation.

## 4. Health Endpoint

A local health check was successfully tested:

```http
GET /api/health
```

**Example**

```bash
curl -i "http://localhost:3010/api/health"
```

**Observed successful response**

```json
{
  "status": "ok"
}
```

This confirms that the tested local API process responded to the health request. It does not by itself prove that all dependent services or external providers are healthy.

## 5. Other API Capability Areas

The automated test output confirms behaviours in the following areas. Their exact route paths, HTTP methods, query parameters, and schemas were not supplied in the route inventory, so they are intentionally not guessed here.

| Capability       | Tested behaviour                                                                                                              |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Transactions     | List transactions, investigate a transaction, filter and search, show debit and reversal decisions.                           |
| Provider requery | Requery provider status, record responses, handle pending/success/failed/not-found/timeout outcomes, audit requery activity.  |
| Reconciliation   | Retrieve exception details by reference, classify mismatches, propose and approve corrections, close cleared exceptions.      |
| Reversals        | Verify eligibility, record evidence, create and decide requests, enforce maker-checker separation, prevent duplicate refunds. |
| Alerts           | List alerts, acknowledge with comment and owner, escalate, resolve, and notify intended audiences.                            |
| API health       | Show monitored services, incidents, affected payments, and payment-chain impact.                                              |
| Simulator        | Configure generation, pause/resume, select payment types, set amount ranges, and trigger test scenarios.                      |
| Audit            | Record immutable audit events and enforce role restrictions.                                                                  |
| Metrics          | Show money owed, SLA, channel breakdown, and outstanding work.                                                                |

## 6. n8n Integration Pattern

The current polling design uses n8n to retrieve pending notifications from Core Ops.

```mermaid
flowchart TD
    A[Schedule Trigger] --> B[Get pending notifications]
    B --> C{Notifications returned?}
    C -- No --> D[Wait for next polling interval]
    C -- Yes --> E[Process one notification]
    E --> F[Send to alert destination]
    F --> G{Delivery successful?}
    G -- Yes --> H[POST mark as sent using notification id]
    G -- No --> I[Leave notification pending for retry]
    H --> J{More notifications?}
    J -- Yes --> E
    J -- No --> D
```

### 6.1 Important implementation notes

- Use the service key in the `x-service-key` header for both automation endpoints.
- From n8n running in Docker, use `host.docker.internal` to reach the tested Windows-hosted API on port `3010`.
- Do not use `localhost` inside the n8n container to reach the Windows-hosted Core Ops API.
- n8n processes each incoming item through connected nodes; ensure the HTTP Request nodes preserve item linking so the correct notification ID is marked as sent.
- Do not mark a notification as sent before downstream delivery succeeds.
- Configure retries and error handling so temporary destination failures do not silently discard notifications.

## 7. Error Handling

The automated tests confirm some API error behaviours:

- Invalid or missing user tokens are rejected.
- Incorrect passwords are rejected.
- Expired and tampered tokens are rejected.
- Reversal blockers return HTTP `409` with a reason.
- Automation routes require a valid service key.
- Request bodies and role permissions are validated.

The supplied information does not define a complete standard error envelope or all status codes. Consult the implementation before relying on a particular error JSON structure.

## 8. Security Guidance

- Store user tokens and service keys securely.
- Do not hard-code secrets in workflow exports, source code, or committed Markdown files.
- Restrict service-key access to trusted automation components.
- Use HTTPS when deployed beyond a local development environment.
- Apply least-privilege role assignments.
- Preserve maker-checker separation for reversal approval.
- Keep audit records protected from modification.
- Do not expose the local development API or PostgreSQL service directly to the public internet.

## 9. Known Documentation Gaps

To produce a complete API reference or OpenAPI specification, verify and add:

- Full route inventory from the current server route registration.
- Authentication and token issuance endpoint details.
- Request and response schemas for transaction, requery, reconciliation, reversal, alert, simulator, audit, and metrics endpoints.
- Query parameters, pagination, filtering, and sorting rules.
- All success and error status codes.
- Validation error format.
- Rate limits, idempotency behaviour, and retry semantics.
- Versioning and production base URLs.

## 10. Test Evidence

The supplied automated run reported 81 tests passed, 0 failed, across 10 suites. Relevant API tests verified token rejection, role enforcement, body validation, reconciliation lookup, reversal conflict responses, alert acknowledgement, and service-key-protected notification automation.

See `test-report.md` for the full test summary and coverage details.
