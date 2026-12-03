# OpsWatch V2.1 --- Changes

## Overview

OpsWatch V2.1 strengthens the operational controls, transaction-handling
workflows and monitoring capabilities introduced in V2.

This release focuses on more reliable transaction investigation, safer
reversal decisions, clearer reconciliation handling, controlled alert
escalation, simulator safeguards and auditability.

**Version:** 2.1\
**Release line:** V2\
**Status:** Automated test suite passed

> V2.1 is a V2 enhancement release. It is not Version 3. V3 remains a
> separate future development milestone.

## 1. REST API and Access Controls

-   Strengthened automated validation of authentication behaviour.
-   Rejects requests with missing or invalid authentication tokens.
-   Rejects incorrect passwords and expired or tampered tokens.
-   Enforces role-based access restrictions.
-   Validates request bodies.
-   Requires the service key for automation notification endpoints.
-   Limits automation notification retrieval to unsent messages.
-   Returns HTTP `409 Conflict` with a reason when reversal blockers
    prevent an action.
-   Supports reconciliation detail lookup by reference.

## 2. Transaction Monitoring and Reversal Decisions

-   Improves transaction-table visibility of debit status, reversal
    requirement and next action.
-   Ensures a failed payment is not automatically treated as eligible
    for reversal.
-   Supports filtering by payment channel and required action.
-   Supports case-insensitive transaction-reference search.
-   Caps transaction-table page size.

## 3. Provider Requery Handling

-   Covers pending, successful, failed, not-found and timeout provider
    responses.
-   Runs reversal checks when a pending transaction is subsequently
    confirmed failed.
-   Avoids changing transaction state when a provider response remains
    pending or times out.
-   Raises an exception and blocks reversal when a transaction cannot be
    found.
-   Records provider responses and audits requery activity.
-   Prevents a requery response from overwriting an already-final
    transaction status with a conflicting result.
-   Rejects unknown requery scenarios.
-   Prevents auditors from performing provider requery.
-   Supports resolving an unknown debit status using ledger information.
-   Keeps forced requery scenarios and simulation controls disabled
    unless explicitly enabled.

## 4. Reconciliation Exception Handling

-   Classifies reconciliation mismatch types.
-   Makes exception details accessible by reference and by ID.
-   Explains the difference between the internal and provider records.
-   Handles provider-only records where no internal transaction exists.
-   Requires a separate user to approve a proposed correction.
-   Restricts acceptance of provider status to status-mismatch cases.
-   Cancels a live reversal request when reconciliation confirms
    provider success.
-   Automatically closes exceptions when the mismatch clears.
-   Prevents an exception closed with a note from being raised again.

## 5. API Health and Incident Visibility

-   Provides service descriptions and details of what each service
    monitors.
-   Associates degraded services with ongoing incidents, affected
    payments and alerts.
-   Retains incident end times for historical incidents.
-   Shows payment-chain impact.
-   Raises a critical alert and marks the payment chain as critical when
    an outage affects the chain.

## 6. Alert Ownership and Escalation

-   Records the acknowledging user, timestamp, comment and assigned
    owner.
-   Keeps acknowledgement separate from resolution.
-   Stops supervisor escalation after acknowledgement without treating
    the alert as resolved.
-   Sends critical alerts immediately, with escalation to a supervisor
    after five minutes and a manager after 30 minutes.
-   Prevents duplicate notifications when the alert list is refreshed
    repeatedly.
-   Sends a resolution notification when a critical alert is resolved.
-   Removes stale escalations from the pending list.
-   Restricts alert ownership to users authorised to work alerts.

## 7. Reversal Verification and Approval Controls

-   Produces a verification report listing the checks performed and
    stores it with the reversal request.
-   Blocks reversal of payments that are not failed.
-   Blocks reversal when the provider reports that the payment
    succeeded.
-   Treats unproven beneficiary credit as conditional and prevents
    supervisor approval in that state.
-   Requires a reason for manager overrides and records the override in
    the audit trail.
-   Allows recorded evidence to change a conditional verification result
    to eligible when the required checks pass.
-   Prevents request creators from approving their own requests.
-   Prevents evidence recorders from approving the related reversal.
-   Requires written reasons for rejection and requests for further
    investigation.
-   Parks a request while further investigation is outstanding.
-   Returns rejected requests to the required state.
-   Prevents multiple live requests and duplicate refunds.
-   Flags identical payments occurring seconds apart as possible
    duplicates.
-   Enforces role restrictions: analysts cannot make approval decisions,
    only managers can perform overrides, and auditors have read-only
    access.

## 8. Payment Channel Handling

-   Validates channel-specific transaction fields.
-   Supports full reversal eligibility for ATM transactions debited
    without cash being dispensed.
-   Supports partial ATM dispense handling, limiting the refund to the
    amount not received.
-   Requires an amount and records the person providing the information
    for partial delivery cases.
-   Applies channel-specific transaction lifecycles, including card
    stages that differ from transfer stages.
-   Applies reversal deadlines according to payment channel.

## 9. Simulator Improvements and Safeguards

-   Validates configured transaction generation rates and keeps
    generated data consistent.
-   Supports pausing and resuming transaction generation.
-   Restricts generated transactions to selected payment types.
-   Enforces configured transaction amount ranges.
-   Validates simulator settings.
-   Generates critical alerts for failure-spike scenarios.
-   Simulates timeout incidents that take a service down and leave
    affected payments pending.
-   Restores service status when the simulated incident returns to
    normal.
-   Generates reconciliation and duplicate-payment exceptions for
    testing.
-   Posts an automatic reversal only when all required checks pass.
-   Audits automatic reversals as system actions.
-   Prevents automatic reversal during delayed-reversal scenarios.
-   Records simulator setting changes with before-and-after values.

## 10. Monitoring, Audit and Metrics

-   Raises alerts for unreversed failures, delays, reconciliation
    mismatches and API problems.
-   Resolves alerts when their underlying causes are removed.
-   Records the actor, action and before-and-after values in the audit
    log.
-   Restricts audit-log access to supervisors.
-   Protects audit records from modification.
-   Includes money owed, SLA, channel breakdown and outstanding work in
    operational metrics.
-   Calculates customer money owed only where the transaction was
    debited and value was not received.

## 11. Automated Test Results

The supplied V2.1 automated test run completed successfully:

  Metric                                                   Result
  ---------------- ----------------------------------------------
  Test suites                                                  10
  Tests executed                                               81
  Passed                                                       81
  Failed                                                        0
  Cancelled                                                     0
  Skipped                                                       0
  Todo                                                          0
  Duration           11,376.6929 ms (approximately 11.38 seconds)

See [`test-report.md`](./test-report.md) for the detailed test report.

## 12. Scope Notes and Limitations

-   This change log describes behaviours covered by the V2.1
    implementation and supplied test run. It does not establish that
    every item is newly introduced compared with V2.0.
-   OpsWatch remains a portfolio prototype using simulated transaction
    and provider scenarios.
-   It is not currently connected to live banking infrastructure or
    production payment providers.
-   Potential future integrations with Finacle, Mifos, Interswitch,
    Afrigo, MFISA and other systems are not represented as completed
    integrations.
-   V3 is a separate future development milestone.

------------------------------------------------------------------------

**OpsWatch V2.1 --- Enhanced operational controls, transaction
monitoring and automation.**
