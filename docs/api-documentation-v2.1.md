# OpsWatch V2.1 — API Documentation

**Project:** Core Banking Operations & Transaction Monitoring  
**Version:** 2.1  
**API type:** REST  
**Document status:** Working API reference

> **Scope note:** This document records routes and behaviours confirmed by the available V2.1 project context and test evidence. It does not invent route paths or payload contracts for modules whose complete route definitions have not yet been verified in the source.

## 1. Overview

OpsWatch provides API capabilities for transaction monitoring and investigation, provider requery, reconciliation, reversal controls, alerts and escalations, service health, transaction simulation, audit records, operational metrics, and automation notifications.

The tested local API base URL is:

```text
http://localhost:3010
```

For n8n running inside Docker on the same host, use:

```text
http://host.docker.internal:3010
```

OpsWatch V2.1 is a self-initiated prototype using simulated transaction and provider data. It is not connected to live banking infrastructure.

## 2. Authentication and authorization

### 2.1 User authentication

V2.1 tests verify that the API rejects requests with missing, invalid, expired, or tampered authentication tokens. Tests also cover incorrect passwords, role-based permissions, and request-body validation.

The exact login route, token format, token lifetime, and authentication response schema must be confirmed from the current server implementation before being documented as a formal contract.

### 2.2 Service authentication

The automation endpoints require a service key in this header:

```http
x-service-key: <SERVICE_KEY>
```

Keep the service key in protected environment configuration or n8n credentials. Never commit real credentials to source control.

## 3. Confirmed endpoints

The following route paths are confirmed by the available project context.

### 3.1 Health check

**Method:** `GET`  
**Path:** `/api/health`  
**Authentication:** A successful local health request was tested; confirm any deployment-specific access middleware in the source.

Example:

```bash
curl -i http://localhost:3010/api/health
```

Observed successful response:

```json
{
  "status": "ok"
}
```

Expected successful status: `200 OK`.

This confirms that the API process responded. It does not establish that every dependency or external provider is healthy.

### 3.2 Retrieve pending automation notifications

**Method:** `GET`  
**Path:** `/api/automation/notifications`  
**Authentication:** Service key required.

Example:

```bash
curl -i http://localhost:3010/api/automation/notifications \
  -H "x-service-key: YOUR_SERVICE_KEY"
```

The endpoint returns unsent notifications for downstream delivery.

An observed notification item has the following shape:

```json
{
  "id": "notification-record-id",
  "alertId": "parent-alert-id",
  "stage": "RAISED",
  "audience": "Operations team",
  "message": "[CRITICAL] TXN-1005 failed after debit",
  "createdAt": "2026-12-01T22:25:04.543Z",
  "sentAt": null
}
```

| Field | Description |
|---|---|
| `id` | Unique notification record ID. Use this value when marking the notification as sent. |
| `alertId` | ID of the parent alert. |
| `stage` | Notification stage, such as `RAISED`. |
| `audience` | Intended recipient group. |
| `message` | Human-readable notification message. |
| `createdAt` | Notification creation timestamp. |
| `sentAt` | Delivery timestamp; observed as `null` while pending. |

This is an observed example, not a guarantee that every notification type has exactly the same fields.

### 3.3 Mark a notification as sent

**Method:** `POST`  
**Path:** `/api/automation/notifications/{id}/sent`  
**Authentication:** Service key required.

Example:

```bash
curl -i -X POST \
  "http://localhost:3010/api/automation/notifications/NOTIFICATION_ID/sent" \
  -H "x-service-key: YOUR_SERVICE_KEY"
```

The `{id}` path parameter is the notification record's `id`, **not** its parent `alertId`.

Call this endpoint only after the downstream destination confirms successful delivery. If delivery fails, leave the notification pending so it can be retried. Confirm the exact success and error response bodies from the implementation before depending on them.

## 4. Functional API areas

The V2.1 automated tests cover the behaviours below. For modules without a confirmed route inventory in this document, consult the route registrations in `server/app.ts` for exact paths, methods, parameters, and schemas.

### 4.1 Transaction management

- Transaction listing, filtering, and search.
- Transaction investigation and status visibility.
- Debit and reversal decision support.
- Pagination limits.
- Identification of transactions requiring further operational action.

A failed transaction is not automatically eligible for reversal. Reversal decisions depend on verification and applicable controls.

### 4.2 Provider requery

- Requery scenarios for pending, successful, failed, not-found, and timeout outcomes.
- Recording and auditing provider responses.
- Protection against unsafe status changes.
- Resolution of uncertain debit status using available ledger information.

### 4.3 Reconciliation

- Exception lookup by reference or identifier.
- Classification of reconciliation mismatches.
- Proposal and approval of corrective actions.
- Maker-checker separation.
- Closure of cleared exceptions and suppression of inappropriate re-raised exceptions.

### 4.4 Reversal controls

- Reversal eligibility verification.
- Evidence capture.
- Approval controls and maker-checker separation.
- Prevention of duplicate reversal requests.
- Manager override with a documented reason and audit record.
- HTTP `409 Conflict` for tested reversal blockers.

### 4.5 Alerts and escalation

- Alert acknowledgement and ownership.
- Acknowledgement comments.
- Escalation and resolution workflows.
- Notification creation and delivery tracking.

The tested escalation configuration includes supervisor escalation after 5 minutes and manager escalation after 30 minutes. Confirm deployment configuration before treating these timings as universal.

### 4.6 API health and incidents

- Service and incident visibility.
- Affected-payment visibility.
- Payment-chain impact information.

### 4.7 Transaction simulator

- Start, pause, resume, and stop simulation.
- Payment-type and amount-range configuration.
- Failure spikes and timeout scenarios.
- Reconciliation and duplicate-transaction scenarios.
- Reversal scenario testing.
- Audit of simulation activity.

Simulation and forced test controls are subject to application configuration and authorization.

### 4.8 Audit and operational metrics

- Audit records for operational actions and decisions.
- Metrics covering money owed, SLA performance, payment channels, and outstanding work.

## 5. Error handling

The V2.1 tests verify the following behaviours:

| Condition | Tested behaviour |
|---|---|
| Missing or invalid user token | Request rejected |
| Incorrect password | Authentication rejected |
| Expired or tampered token | Request rejected |
| Insufficient role permission | Operation rejected |
| Invalid request body | Validation failure |
| Reversal blocker | `409 Conflict` with a reason |
| Missing or invalid automation service key | Automation request rejected |

The complete error response envelope and all status codes should be confirmed against the current implementation.

## 6. n8n notification integration

The current integration uses polling:

1. n8n requests pending notifications.
2. n8n processes each notification.
3. It sends the message to the configured destination.
4. After successful delivery, it calls the mark-as-sent endpoint using the notification `id`.
5. If delivery fails, the notification remains pending for retry.

```mermaid
flowchart TD
    A[Schedule Trigger] --> B[GET pending notifications]
    B --> C{Notifications available?}
    C -->|No| D[Wait for next poll]
    C -->|Yes| E[Process notification]
    E --> F[Send to destination]
    F --> G{Delivery successful?}
    G -->|Yes| H[POST mark as sent using notification id]
    G -->|No| I[Leave pending for retry]
    H --> J{More notifications?}
    J -->|Yes| E
    J -->|No| D
```

From inside the n8n Docker container, use `host.docker.internal` to reach the host API. Do not use `localhost:3010` inside the container to reach the host process.

## 7. Security guidance

- Store service keys and user credentials securely.
- Do not commit `.env` files, tokens, or real secrets.
- Use HTTPS outside local development.
- Apply least-privilege role assignments.
- Preserve maker-checker separation for controlled operations.
- Restrict service-key access to trusted automation components.
- Protect audit records from unauthorized modification.
- Do not expose development database services directly to the public internet.

## 8. Test evidence

The V2.1 automated test run reported:

| Measure | Result |
|---|---:|
| Test suites | 10 |
| Tests executed | 81 |
| Passed | 81 |
| Failed | 0 |
| Skipped | 0 |
| Cancelled | 0 |
| Duration | Approximately 11.38 seconds |

Coverage includes REST API authentication and authorization, transaction decisions, provider requery, reconciliation, API health, alert acknowledgement and escalation, reversal verification and approval, payment channels, simulator scenarios, audit, and metrics.

See `test-report-v2.1.md` for the detailed report.

## 9. Documentation limitations

This is a working API reference, not a complete OpenAPI specification. Before publishing a complete contract, extract and verify from the V2.1 source:

- All registered routes and HTTP methods.
- Login and token issuance details.
- Request and response schemas for each route.
- Query parameters, filters, and pagination behaviour.
- All success and error status codes.
- Validation error formats.
- Idempotency, retry, and rate-limit behaviour.
- Production base URL and deployment-specific security requirements.

Do not assume a capability name is also an endpoint path.

## 10. Version history

| Version | Description |
|---|---|
| V1.0 | Initial OpsWatch implementation |
| V2.0 | Enhanced operations and monitoring |
| V2.1 | Enhanced operational controls and monitoring |
| V3.0 | Planned future development |

V2.1 is an enhancement release in the V2 development line, not V3.
