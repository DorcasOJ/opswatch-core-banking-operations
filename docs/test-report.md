# Core Ops / OpsWatch --- Test Report

## 1. Test Summary

  Metric                                                         Result
  ---------------------- ----------------------------------------------
  Total tests                                                        81
  Test suites                                                        10
  Passed                                                             81
  Failed                                                              0
  Cancelled                                                           0
  Skipped                                                             0
  Todo                                                                0
  Total execution time     14,115.0658 ms (approximately 14.12 seconds)
  Overall result                                               **PASS**

**Status:** All tests passed.

The test run covered the REST API, transaction investigation, provider
requery, reconciliation exceptions, API health, alert escalation and
acknowledgement, reversal verification and approval, payment channels,
simulator behaviour, monitoring, audit logging, and operational metrics.

## 2. Results by Test Area

  Test area                                  Tests Result       Reported suite duration
  --------------------------------------- -------- ---------- -------------------------
  REST API                                      10 PASS                       456.31 ms
  Transaction table: reversal decision           4 PASS                       521.71 ms
  Provider requery scenarios                    11 PASS                     1,496.89 ms
  Reconciliation exceptions                      8 PASS                     1,345.00 ms
  API health                                     3 PASS                       363.77 ms
  Alerts: acknowledgement and ownership          6 PASS                     1,236.66 ms
  Verification before approval                  15 PASS                     1,736.96 ms
  Payment channels                               6 PASS                       425.85 ms
  Simulator                                     12 PASS                     4,323.35 ms
  Monitoring, audit and metrics                  6 PASS                     1,579.94 ms
  **Total**                                 **81** **PASS**   

*Suite durations are reproduced from the test-run output. The overall
duration is the test runner's reported total.*

## 3. Detailed Coverage

### 3.1 REST API

All 10 REST API tests passed. Coverage included:

-   Authentication rejection for missing, invalid, expired, and tampered
    tokens.
-   Rejection of incorrect passwords.
-   Transaction listing and investigation.
-   Role enforcement and request-body validation.
-   Reconciliation detail lookup by reference.
-   Reversal blockers returning HTTP 409 with an explanatory reason.
-   Alert acknowledgement requirements, including comment and owner.
-   Notification listing.
-   Service-key protection for automation routes and filtering to unsent
    notifications.
-   Simulation controls and forced requery responses remaining disabled
    unless explicitly enabled.

### 3.2 Transaction Table and Reversal Decisions

All 4 tests passed. Coverage included:

-   At-a-glance debit status, reversal requirement, and next action.
-   Ensuring a failed payment is not automatically assumed to be
    reversible.
-   Filtering by payment channel and required action.
-   Case-insensitive reference search and capped page size.

### 3.3 Provider Requery Scenarios

All 11 tests passed. Coverage included:

-   Pending transactions subsequently confirmed as successful or failed.
-   Transactions that remain pending.
-   Repeated failed responses and reversal eligibility checks.
-   Forced scenario overrides.
-   Provider `not found` responses and resulting exceptions.
-   Timeouts being treated as inconclusive rather than failures.
-   Recording and displaying provider responses and audit events.
-   Protecting final transaction statuses from conflicting requery
    responses.
-   Rejecting unknown scenarios and preventing auditors from performing
    requeries.
-   Resolving unknown debit status using ledger information.

### 3.4 Reconciliation Exceptions

All 8 tests passed. Coverage included:

-   Classification of reconciliation mismatch types.
-   Exception detail lookup by reference and ID.
-   Provider-only records without an internal transaction.
-   Proposal and independent approval workflows.
-   Restricting provider-status acceptance to status mismatches.
-   Cancelling a live reversal request when success is accepted.
-   Automatically closing exceptions that clear.
-   Preventing closed exceptions with notes from being raised again.

### 3.5 API Health

All 3 tests passed. Coverage included:

-   Service descriptions and monitored components.
-   Degraded services showing active incidents, affected payments, and
    alerts.
-   Historical incident end times and payment-chain impact.
-   Critical alerts and payment-chain status during an outage.

### 3.6 Alert Acknowledgement and Ownership

All 6 tests passed. Coverage included:

-   Recording the acknowledging user, timestamp, comment, and owner.
-   Keeping acknowledgement separate from resolution.
-   Stopping supervisor escalation after acknowledgement without sending
    an acknowledgement notification.
-   Immediate critical-alert notification, supervisor escalation after 5
    minutes, and manager escalation after 30 minutes.
-   Preventing duplicate notifications across repeated refreshes.
-   Sending resolution notices and removing stale escalations.
-   Restricting alert ownership to users authorised to work alerts.

### 3.7 Verification Before Approval

All 15 tests passed. Coverage included:

-   Recording every verification check with the reversal request.
-   Preventing reversal of payments that are not failed.
-   Blocking reversal when provider evidence indicates success.
-   Conditional beneficiary-credit evidence and supervisor restrictions.
-   Audited manager overrides with mandatory reasons.
-   Evidence recording changing a conditional report to eligible.
-   Maker-checker separation, including preventing self-approval and
    approval by the evidence recorder.
-   Mandatory reasons for rejection and further investigation.
-   Parking requests while further investigation is pending.
-   Returning rejected requests to the required state.
-   Preventing duplicate live requests and duplicate refunds.
-   Detecting possible duplicate payments.
-   Enforcing analyst, manager, and auditor permissions.

### 3.8 Payment Channels

All 6 tests passed. Coverage included:

-   Channel-specific payment fields.
-   ATM cash-not-dispensed reversal eligibility.
-   Partial ATM dispense refunds limited to the amount not received.
-   Mandatory amount and attribution for partial delivery.
-   Channel-specific payment lifecycles, including card stages.
-   Channel-specific reversal deadlines.

### 3.9 Simulator

All 12 tests passed. Coverage included:

-   Configured transaction generation rate and data consistency.
-   Pause and resume controls.
-   Generating only selected payment types.
-   Enforcing configured transaction amount ranges.
-   Simulator settings validation.
-   Failure-spike alerts.
-   Timeout incidents, service outage, and pending payments.
-   Service recovery.
-   Reconciliation and duplicate-payment scenarios.
-   Automatic reversal only when all checks pass, with system
    attribution in the audit log.
-   Delayed-reversal scenarios preventing automatic reversal.
-   Auditing settings changes with before-and-after values.

### 3.10 Monitoring, Audit and Metrics

All 6 tests passed. Coverage included:

-   Alerts for unreversed failures, delays, mismatches, and API
    problems.
-   Automatic alert resolution when the underlying cause is removed.
-   Audit records showing who performed an action, what changed, and
    before-and-after values.
-   Supervisor-only audit-log access.
-   Audit-log immutability.
-   Metrics for money owed, SLA, channel breakdown, and outstanding
    work.
-   Correctly determining customer funds owed based on debit and
    value-received status.

## 4. Defects and Failed Tests

No failed, cancelled, skipped, or pending tests were reported.

-   Failed tests: **0**
-   Cancelled tests: **0**
-   Skipped tests: **0**
-   Todo tests: **0**

No test failure was reported by this run.

## 5. Overall Assessment

The test run provides passing automated evidence for the tested Core Ops
/ OpsWatch behaviours across API security, transaction operations,
provider requery, reconciliation, reversal controls, alert escalation,
simulation, monitoring, auditability, and metrics.

In particular, the results show that the tested workflows enforce
important operational safeguards, including role-based access,
service-key protection, reversal eligibility checks, maker-checker
separation, duplicate prevention, escalation timing, and audit logging.

**Overall test result: PASS --- 81 of 81 tests passed.**

## 6. Scope and Limitations

This report reflects only the automated test output supplied for this
run.

A passing automated test suite does not, by itself, establish that:

-   The application has been connected to a live bank core, payment
    switch, or external provider.
-   Production credentials, infrastructure, security controls, or
    operational procedures have been independently validated.
-   Real-world provider behaviour, production volumes, disaster
    recovery, or end-to-end deployment have been tested.
-   The n8n-to-Telegram delivery path has been fully validated by this
    particular test run.

Those areas require separate integration, security, performance,
deployment, and operational acceptance testing as applicable.

------------------------------------------------------------------------

**Report basis:** Supplied automated test-run output.\
**Application:** Core Ops / OpsWatch.\
**Execution outcome:** 81 passed, 0 failed.
