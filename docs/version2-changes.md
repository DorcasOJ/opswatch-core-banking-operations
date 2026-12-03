# Core Ops / OpsWatch — Version 2 Changes

## 1. Overview

Version 2 expands Core Ops from transaction visibility into a more complete banking operations monitoring and control application.

The release focuses on safer transaction investigation, provider requery, reconciliation exception handling, reversal verification and approval, operational alerting, simulation, auditability, and performance metrics.

This document describes the Version 2 capabilities represented by the supplied implementation and automated test results. It does not claim that the prototype is connected to live banking or payment-provider systems.

## 2. Version 2 Objectives

- Improve visibility into transaction status, debit outcomes, reversal requirements, and next actions.
- Provide controlled provider requery scenarios and preserve transaction-state integrity.
- Manage reconciliation mismatches through traceable exception workflows.
- Enforce evidence-based reversal decisions and maker-checker controls.
- Improve service-health visibility and operational alert escalation.
- Provide a configurable simulator for testing operational scenarios.
- Strengthen audit logging, access control, and operational metrics.
- Support automated notification delivery through service-protected automation endpoints.

## 3. Functional Changes

### 3.1 Transaction Monitoring and Investigation

- Transaction records expose debit status, reversal requirement, and recommended next action.
- Users can search by transaction reference without case sensitivity.
- Users can filter transactions by payment channel and action required.
- Page size is capped to prevent unbounded result requests.
- Failed status alone does not make a transaction automatically eligible for reversal.
- Customer funds owed are determined using debit and value-received information.

### 3.2 Provider Requery

- Supports controlled requery scenarios including pending, successful, failed, not found, and timeout outcomes.
- Records provider responses and makes requery activity visible for investigation.
- Audits requery actions.
- A timeout is treated as inconclusive, not as proof of transaction failure.
- A `not found` response raises an exception and blocks reversal.
- Final transaction status is protected from contradictory requery responses.
- Unknown debit status can be resolved using ledger information.
- Forced scenarios and simulation controls remain disabled unless explicitly enabled.
- Auditors are prevented from performing provider requery actions.

### 3.3 Reconciliation and Exception Management

- Classifies reconciliation mismatch types.
- Allows exception details to be retrieved by reference and by ID.
- Supports provider-only records where no internal transaction exists.
- Supports a proposal followed by approval from a different person.
- Restricts accepting provider status to applicable status-mismatch cases.
- Cancels a live reversal request when provider success is accepted.
- Automatically closes exceptions when the mismatch clears.
- Prevents a closed exception with a recorded note from being raised again.

### 3.4 Reversal Verification and Approval

- Produces a verification report listing each required check.
- Stores verification results with the reversal request.
- Blocks reversal when the transaction is not failed.
- Blocks reversal when provider evidence indicates success.
- Treats unproven beneficiary credit as conditional evidence.
- Requires a reason for manager override and records the override in the audit log.
- Allows recorded evidence to move a conditional verification report to eligible when the required conditions are satisfied.
- Enforces maker-checker separation:
  - A requester cannot approve their own request.
  - The person who recorded evidence cannot approve the reversal.
- Requires written reasons for rejection and requests for further investigation.
- Parks requests while further investigation is outstanding.
- Returns rejected requests to the required state.
- Prevents multiple live reversal requests and duplicate refunds.
- Flags closely repeated identical payments as possible duplicates.
- Enforces role permissions for analysts, supervisors/managers, and auditors.

### 3.5 Payment Channel Support

- Supports channel-specific transaction fields and lifecycles.
- Distinguishes card lifecycle stages from transfer lifecycle stages.
- Supports ATM cash-not-dispensed scenarios.
- Supports partial ATM dispense, with reversal limited to the amount not received.
- Requires amount and attribution details for partial delivery.
- Applies channel-specific reversal deadlines.

### 3.6 API Health and Payment-Chain Visibility

- Displays what each monitored service does and what is monitored.
- Shows ongoing incidents for degraded services.
- Associates incidents with affected payments and alerts.
- Records incident end times for historical incidents.
- Shows payment-chain impact.
- Raises critical alerts and marks the payment chain as affected during an outage.

### 3.7 Alerts and Escalation

- Raises alerts for unreversed failures, delays, reconciliation mismatches, and API problems.
- Supports alert acknowledgement with:
  - Acknowledging user.
  - Timestamp.
  - Comment.
  - Assigned owner.
- Keeps acknowledgement separate from resolution.
- Stops supervisor escalation when an alert is acknowledged.
- Sends critical alerts immediately.
- Escalates unacknowledged critical alerts to a supervisor after 5 minutes.
- Escalates unresolved critical alerts to an operations manager after 30 minutes.
- Avoids duplicate notifications when the alert list is refreshed repeatedly.
- Sends a resolution notification when a critical alert is resolved.
- Removes stale escalation notifications from the pending list.
- Restricts alert ownership to users authorised to work alerts.
- Automatically resolves alerts when the underlying cause is removed.

### 3.8 Simulator

- Generates transactions at a configurable rate.
- Supports pause and resume.
- Allows selected payment types to be generated.
- Validates configured amount ranges and simulator settings.
- Supports failure-spike scenarios.
- Supports timeout incidents that affect service availability and leave payments pending.
- Supports recovery to normal service.
- Generates reconciliation and duplicate-payment scenarios.
- Supports automatic reversal only when all required checks pass.
- Attributes automated reversals to the system in the audit log.
- Supports delayed-reversal scenarios that stop automatic reversal.
- Audits settings changes with before-and-after values.

### 3.9 Audit, Security, and Metrics

- Protects REST API routes with authentication and role checks.
- Protects automation notification routes with a service key.
- Returns only unsent notifications from the tested automation listing route.
- Records who performed an action, what changed, and before-and-after values.
- Restricts audit-log access to supervisors in the tested permission model.
- Prevents modification of audit-log records.
- Provides metrics for:
  - Money owed.
  - SLA status.
  - Payment-channel breakdown.
  - Outstanding operational work.

## 4. Automation Integration

The tested automation API supports retrieving pending/unsent notification records using a service-key-protected endpoint.

The n8n workflow design uses this sequence:

1. Schedule a polling run.
2. Retrieve pending notifications from Core Ops.
3. Deliver each notification to the configured alert destination.
4. Mark the individual notification as sent only after successful delivery.

The notification delivery and mark-as-sent sequence should preserve the notification record ID. A delivery failure must not be followed by a successful-send acknowledgement.

The following routes have been identified from the application code/context:

- `GET /api/automation/notifications`
- `POST /api/automation/notifications/:id/sent`

The exact request/response schema and error contract for the mark-as-sent endpoint should be confirmed against the current implementation before treating this document as a complete integration contract.

## 5. Automated Test Evidence

The supplied automated test run reported:

| Metric | Result |
|---|---:|
| Test suites | 10 |
| Tests | 81 |
| Passed | 81 |
| Failed | 0 |
| Cancelled | 0 |
| Skipped | 0 |
| Todo | 0 |
| Duration | 14,115.0658 ms |

The test coverage includes REST API security, transaction investigation, provider requery, reconciliation, API health, alert escalation, reversal verification, payment channels, simulator behaviour, monitoring, audit logging, and metrics.

See `test-report.md` for the detailed test report.

## 6. Scope Boundaries and Limitations

- The test results demonstrate the behaviours exercised by the supplied automated test suite; they are not proof of production readiness.
- The current prototype uses simulated transaction/provider scenarios unless a real integration is separately configured and verified.
- No live connection to Finacle, Mifos, Interswitch, Afrigo, MFISA, or another bank/provider platform is established by this document.
- Live provider connectivity, production credentials, infrastructure hardening, load testing, disaster recovery, and operational acceptance require separate validation.
- n8n-to-Telegram delivery should be validated through an end-to-end integration test; it is not established solely by the supplied application test output.

## 7. Version 2 Acceptance Summary

Based on the supplied automated test output, all 81 tests passed. Version 2's tested application behaviours therefore meet the assertions represented by that test suite.

**Overall automated test result: PASS — 81/81.**
