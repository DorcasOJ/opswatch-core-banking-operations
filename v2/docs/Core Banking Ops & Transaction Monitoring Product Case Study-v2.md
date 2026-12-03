Core Banking Ops & Transaction Monitoring: Product Case Study

Nov 30, 2026 ·

Version 2 (1 December 2026). The prototype was upgraded after an 11-point review. Sections below describe version 1 unless the Version 2 section says otherwise; where they differ, version 2 applies. The test cases table still lists the original 33 cases.

Problem statement

When a payment fails or hangs, operations staff cannot quickly answer three questions: what happened, whether the customer is owed money, and what is safe to do next. This case study proposes OpsWatch, an internal console that answers them in one place. It is a self-initiated prototype running on synthetic data.

The working hypothesis is that evidence sits in separate places: core ledger records, provider reports, API logs and chat threads. That leads to four risks:

A timeout is treated as a failure, and money is returned for a payment that actually went through.

A failed debit waits past its refund deadline because nobody owns it.

Mismatches surface late, during end-of-day checks.

Manual corrections leave no reliable record of who changed what.

Deadlines make this urgent in Nigeria:

The ATM figures come from press coverage, not the circular itself. Confirm both rules are current with a compliance contact before relying on them.

Opportunity: give operations one queue of customer-affecting problems, with the evidence attached and unsafe actions blocked.

User personas

These are proto-personas built from assumptions. No user interviews have been done yet.

Validate before presenting these as research

Talk to two or three people who work in bank or fintech operations. Ask:

☐ Walk me through the last failed transaction you investigated. Which tools did you open?

☐ How do you decide that a timed-out payment is safe to reverse?

☐ Who approves a reversal, and how is that recorded?

☐ How and when do you find out that records disagree with a provider?

☐ Which alert do you ignore, and why?

Product requirements (PRD)

Version 1 lets an operations team detect, investigate and safely resolve payment problems, with every action recorded.

Goals and non-goals

Functional requirements

All items are built in the code. The n8n workflow (FR-10) has not been run yet.

Business rules

A timeout is pending, never failed. Requery before any money action.

Reversal conditions are checked again at approval, because facts can change.

A pending transaction raises an alert after 10 minutes. Reconciliation waits 5 minutes before comparing.

A service is degraded above 5% errors or 2,000 ms p95 over 15 minutes.

A failure spike is 25% or more failures for a type in one hour, with at least 8 transactions.

An unreversed failure is a warning until its deadline, then critical.

Deadlines: instant transfer 10 minutes; ATM 24 or 48 hours; card, bill and airtime 24 hours (an assumed internal target).

Thresholds other than the regulatory deadlines are starting assumptions to tune with real data.

Non-functional requirements

Key decisions and trade-offs

Risks and open questions

☐ Can a policy-based automatic reversal meet the 10-minute transfer deadline without a human approver?

☐ Does each deadline start at debit or at confirmed failure? The prototype uses the latest status change.

☐ How should a failed debit with no provider record be confirmed and refunded? Version 1 blocks it.

☐ Who owns escalated exceptions, and what is their deadline?

Release plan

Now: prototype on synthetic data; validate with operations staff.

Pilot: read-only connection to one provider's report; measure detection time.

Controlled actions: requery and reversal requests against a test core system.

Scale: more providers, policy-based auto-reversal, ownership and shift handover.

Product metrics

The north star is the share of failed debits reversed within their deadline. Targets below are proposals; real baselines do not exist yet.

Guardrails

Numbers shown on the dashboard come from synthetic data. Do not quote them as results.

Architecture

architecture · components and calls

The API and the browser demo share one set of business rules, so the demo behaves like the backend.

Database schema

database schema · 9 tables

The full definition is db/schema.sql. Money is stored as whole kobo, and account numbers are masked.

API documentation

The REST API has 19 endpoints; the full OpenAPI 3 spec is docs/openapi.yaml in the code package. Send Authorization: Bearer <token>. Money is in kobo.

Errors share one shape:

{ "error": { "code": "FOUR_EYES", "message": "You cannot approve or reject your own request." } }

Test cases

Version 1: all 33 automated tests passed on 30 November 2026 using the in-memory store, and the 26 business-rule tests also passed on PostgreSQL 16. Version 2 has 81 tests, listed under Version 2 below. The PostgreSQL runs used a temporary stand-in for the pg driver, which could not be installed.

Other checks

Direct SQL attempts to edit or delete audit rows, add a second live reversal, or self-approve were rejected by the database.

Scripted browser runs completed the reversal journey in the demo, and sign-in, reconciliation and reversal against the live API.

The main screens showed no sideways page scroll at 390 px width; the audit log was not checked at that width.

Not yet run: Docker Compose, the n8n workflow, npm install with the real packages, and type checking of the React files.

Demo video script

The demo runs about three minutes on the prototype. Press Reset demo first, and do one silent rehearsal.

Interview talking points

Hardest trade-off: two-person approval protects money but competes with the 10-minute transfer deadline. Propose a tested auto-reversal policy for clear cases.

What I would cut: API health could rely on an existing monitoring tool; investigation and safe reversal are the core.

What I have not proven: personas, thresholds and targets are assumptions until interviews and a pilot.

How I built it: say that AI coding tools helped, then explain the rules and decisions in your own words.

Version 2: upgrade after review

Version 2 turns the prototype from a status viewer into a decision tool: every transaction says whether the customer is owed money and what to do next, and money only moves after fixed rules have checked the facts.

What changed

Not built: wallet, direct debit, internal transfer, QR, chargebacks and refunds. Provider answers, ledger lookups and settlement reports are simulated.

New personas and permissions

Operations manager (Chidi) is a fifth role. Managers can do everything supervisors can, plus override unproven verification with a reason. Supervisors and managers can both decide reversals and exceptions; nobody can decide their own request.

New business rules

A customer is owed money only if the payment failed, the debit is confirmed, value was not received, and no reversal is complete.

A timeout is pending, never failed. Requery before anything else.

Partial delivery (for example an ATM that dispensed part of the cash) refunds only the undelivered amount.

A look-alike payment (same account, amount and channel within 3 minutes) makes the report unproven.

Reversal deadlines: NIP and USSD 10 minutes, ATM own bank 24 hours, ATM other bank 48 hours, others 24 hours. The NIP and ATM figures follow regulator guidance as reported in the press; the rest are assumptions to verify.

New and changed API routes

26 routes in total, documented in docs/openapi.yaml. New: POST /api/transactions/{id}/evidence, POST /api/reversals/{id}/response, GET /api/reconciliation/{id}, POST /api/alerts/{id}/assign, GET /api/notifications, GET and POST /api/simulator, GET /api/automation/notifications, POST /api/automation/notifications/{id}/sent. Changed: reversal decisions take decision (APPROVE, REJECT, REQUEST_INFO) and optional override; acknowledge takes a comment and owner; requery takes an optional scenario (simulation only). Removed: the two automation routes that polled alerts.

Database changes

Twelve tables (was nine): added notifications, sim_scripts, sim_settings. Transactions gain debit status, value status, delivered amount and channel details. Provider records allow several rows per reference and carry settlement. Reversals store the verification report; the database refuses completion unless the report was eligible, or conditional with a written override. Alerts gain owner, comment and escalation timer. Four-eyes constraints and the append-only audit log are unchanged.

Version 2 test results

81 automated tests passed on 1 December 2026 in memory (75 business-rule, 6 API). The 71 service tests also passed on PostgreSQL 16 through a temporary stand-in for the pg driver. The browser walkthrough of the new screens passed at desktop and 390 px width and in dark mode, with no console errors.

Not yet run: npm install with real packages, Docker Compose, the n8n workflow, API tests on PostgreSQL, and signed-in API mode in a browser after the upgrade. The React files were type-checked against loose stand-ins, not the real React types.

Demo video script changes

Replace the original five steps with: (1) filter by action "Requery", requery TXN-1001, watch it update; (2) request and approve the reversal, then show the audit log; (3) open TXN-1015, show the conditional report, supervisor blocked, manager override with a reason; (4) open TXN-1002 from Reconciliation; (5) pick "Timeout incident" in the Simulator and watch API health, the payment chain and alerts react.

| Case | Deadline | Source |

| Failed instant transfer returned to the sending institution | Refund within 10 minutes; ₦10,000 penalty per failed transaction not reversed within 24 hours | CBN Regulation on Instant Inter-bank Transfers, 2018 |

| Failed ATM withdrawal, own bank's ATM | Instant; manual reversal within 24 hours | Nairametrics on CBN ATM guidelines, March 2026 |

| Failed ATM withdrawal, another bank's ATM | Within 48 hours | Same report |

| Persona | Job to be done | Pain today (assumed) | What they need here | Can act on |

| Ada, operations analyst | Clear failed and stuck payments before customers complain | Switches between tools to piece one transaction together | One investigation view and a safe next step | Requery, request reversal, propose resolution, acknowledge |

| Tunde, operations supervisor | Control money movements and meet deadlines | Approvals happen in chat with thin evidence | Approval queue, deadline countdown, audit log | Everything Ada can, plus approve or reject |

| Ngozi, platform engineer | Spot provider and service faults early | Hears about outages from operations | Error rate, latency, failed requests, linked transactions | Acknowledge alerts |

| Femi, internal auditor | Prove controls were followed | Reconstructs history from several sources | Append-only log with before and after values | Read only |

| Goals | Non-goals for version 1 |

| Show every customer-affecting problem in one queue | Posting real money to a core banking system |

| Block unsafe reversals | Live provider or switch integrations |

| Require two people for reversals and reconciliation decisions | Customer-facing screens or complaint handling |

| Record who did what, when, before and after | Fraud scoring and chargebacks |

| ID | Module | Requirement and acceptance criteria | Priority | Tests |

| FR-01 | Monitoring | List reference, masked account, amount, type, status, time and failure reason; filter, search, newest first, paged | Must | TC-01, TC-02, TC-30 |

| FR-02 | Investigation | Show timeline, status changes, API responses, errors, reversal status, and our record beside the provider's | Must | TC-03 |

| FR-03 | Requery | A pending transaction changes only on a definite provider answer | Must | TC-05 |

| FR-04 | Reversal | Allowed only for a failed, debited transaction the provider confirms failed | Must | TC-04, TC-11 |

| FR-05 | Approval | A different supervisor approves or rejects; one reversal per transaction | Must | TC-06 to TC-10 |

| FR-06 | Reconciliation | Detect status, amount, missing-at-provider and missing-internally mismatches, with no duplicates | Must | TC-12, TC-13 |

| FR-07 | Exception review | Propose with a note, then a second person decides; escalate, accept provider status or close | Must | TC-14 to TC-18 |

| FR-08 | API health | Show uptime, p95 latency, error rate, failed requests and service state | Should | TC-19 |

| FR-09 | Alerts | Raise, deduplicate, escalate and auto-clear alerts for failures, delays, mismatches and API faults | Must | TC-20, TC-21 |

| FR-10 | Automation | n8n sends each critical alert once | Should | TC-22, TC-32 |

| FR-11 | Audit log | Append-only; actor, time, action, before, after, reason | Must | TC-23 to TC-26 |

| FR-12 | Access | Signed tokens and role checks on the server | Must | TC-27 to TC-31 |

| Area | Version 1 | Needed before production |

| Security | Signed tokens, role checks, masked accounts | Bank single sign-on with multi-factor, rate limits, secret management |

| Integrity | Database transactions, unique and four-eyes constraints | Ledger-level idempotency keys with the core system |

| Scale | One writer at a time; summaries read all rows | Database aggregation, queues, retention policy |

| Availability | Single instance | Redundant instances and monitored background jobs |

| Decision | Why | Cost accepted |

| No automatic reversal on timeout | Avoids refunding a successful payment | Some customers wait for a requery |

| Two-person approval | Controls errors and insider misuse | Slower, against a 10-minute transfer deadline |

| Alert on unreversed debits, not every failure | Keeps the queue actionable | Undebited failures show only in lists and spike alerts |

| Provider status needs approval to overwrite ours | The provider can also be wrong | Extra step per mismatch |

| Metric | Definition | Proposed target | In prototype |

| Reversals on time (north star) | On-time reversals ÷ (completed + overdue) | 98% or more | Yes |

| Money owed to customers | Value of failed debits not yet reversed | Trending down; none overdue | Yes (value and count) |

| Time to acknowledge | Median, alert raised to acknowledged | Under 5 minutes | Yes |

| Time to resolve an exception | Median, raised to approved resolution | Under 4 hours | Calculated by the API, not on screen |

| Oldest open exception | Age of the oldest unresolved mismatch | Under 24 hours | Yes |

| Match rate | References with no unresolved mismatch ÷ compared | 99.5% or more | Yes |

| Investigation time | Opening a transaction to choosing an action | Halve the pilot baseline | No; needs usage tracking |

| Guardrail | Limit |

| Duplicate reversals | Zero |

| Reversals later found to be successful payments | Zero |

| Critical alerts closed with no action needed | Under 10% |

| Approval wait, request to decision | Under 5 minutes for instant transfers |

| Choice | Reason |

| Node.js and TypeScript | One language and one rule set across server and demo |

| No web framework; pg is the only server dependency | Small enough to read end to end; Spring Boot or NestJS would suit a larger build |

| Provider records stored separately | Reconciliation compares two independent views |

| n8n pulls alerts | Alerts remain in the database if n8n is down |

| Provider and money movement simulated | No real bank systems or customer data |

| Table | Key columns | Safeguard |

| transactions | reference, account_ref, amount_kobo, type, status, customer_debited, reversal_status, failure_code, failure_reason | Unique reference; positive amount; fixed statuses |

| txn_events | transaction_id, at, kind, from_status, to_status, message, actor | Foreign key to transaction |

| api_calls | transaction_id, service, endpoint, http_status, response_code, latency_ms, response_body, error | Foreign key when linked |

| provider_records | reference, provider_ref, status, amount_kobo, received_at | Unique reference |

| recon_exceptions | reference, type, state, both statuses and amounts, proposal, proposed_by, decided_by | One unresolved per reference; no self-approval |

| reversals | transaction_id, state, reason, requested_by, decided_by | One live reversal; no self-approval |

| health_samples | service, at, requests, errors, p95_ms, up | Errors cannot exceed requests |

| alerts | type, severity, dedupe_key, state, acknowledged_by, notified_at | One active alert per condition |

| audit_log | at, actor_id, actor_role, action, entity_id, before, after, reason | Update, delete and truncate rejected by trigger |

| Method and path | Purpose | Access |

| GET /api/health | Liveness check | Public |

| POST /api/auth/login | Get a token (userId, password) | Public |

| GET /api/metrics | Product metrics | Signed in |

| GET /api/transactions | List; status, type, search, limit, offset | Signed in |

| GET /api/transactions/{id} | Investigation view | Signed in |

| POST /api/transactions/{id}/requery | Ask the provider for status | Analyst, supervisor |

| POST /api/transactions/{id}/reversals | Request reversal (reason) | Analyst, supervisor |

| POST /api/reversals/{id}/decision | approve, note | Supervisor, not the requester |

| GET /api/reconciliation | Summary and exceptions | Signed in |

| POST /api/reconciliation/run | Compare records now | Not auditor |

| POST /api/exceptions/{id}/proposal | resolution, note | Analyst, supervisor |

| POST /api/exceptions/{id}/decision | approve, note | Supervisor, not the proposer |

| GET /api/api-health | Service health and failed requests | Signed in |

| GET /api/alerts | includeResolved | Signed in |

| POST /api/alerts/{id}/acknowledge | Acknowledge | Analyst, supervisor, engineer |

| GET /api/audit | entityId, actorId, limit | Supervisor, auditor |

| POST /api/simulate/incident | Demo outage, if enabled | Analyst, supervisor, engineer |

| GET /api/automation/alerts | Unsent critical alerts | x-service-key |

| POST /api/automation/alerts/{id}/notified | Mark as sent | x-service-key |

| Status | Meaning |

| 400 | Invalid input, such as a reason under 5 characters |

| 401 | Missing or invalid token or service key |

| 403 | Role not allowed, or four-eyes rule |

| 404 | Record or endpoint not found |

| 409 | Not allowed in the current state, such as reversing a pending transaction |

| 413 | Request body too large |

| ID | Scenario | Expected result |

| TC-01 | Filter pending transactions | Only pending, newest first |

| TC-02 | Search; oversized page request | Match found; page capped at 100 |

| TC-03 | Investigate a timeout | Timeline, 504 response, reversal blocker |

| TC-04 | Reverse a pending transaction | Blocked |

| TC-05 | Requery a timeout confirmed failed | Failed, reversal required, mismatch cleared |

| TC-06 | Approve own reversal | Refused |

| TC-07 | Analyst approves | Refused |

| TC-08 | Supervisor approves | Completed once; alert cleared |

| TC-09 | Two approvals at once | Only one succeeds |

| TC-10 | Reject without, then with, a reason | Reason required; can be requested again |

| TC-11 | Reverse while provider reports success | Blocked |

| TC-12 | Reconcile seeded data | All four mismatch types found |

| TC-13 | Reconcile twice | No duplicates |

| TC-14 | Accept provider status | Changes only after approval |

| TC-15 | Accept status on an amount mismatch | Refused |

| TC-16 | Approve an escalation | Stays unresolved |

| TC-17 | Close with note, reconcile again | Not raised again |

| TC-18 | Approve own proposal | Refused |

| TC-19 | Slow service | Degraded, alert raised |

| TC-20 | Simulated outage | Service-down and spike alerts |

| TC-21 | Warning passes its deadline | Critical, reopened, queued to send |

| TC-22 | Alert already sent | Not sent again |

| TC-23 | Approve and read audit | Actor, time, before and after recorded |

| TC-24 | Analyst reads audit; auditor acts | Both refused |

| TC-25 | Edit an audit entry | Refused |

| TC-26 | Action fails | No partial change |

| TC-27 | No or bad token | 401 |

| TC-28 | Wrong password | 401 |

| TC-29 | Expired or tampered token | Rejected |

| TC-30 | List and open a transaction | Correct data; 404 for unknown |

| TC-31 | Wrong role or bad body | 403 or 400 |

| TC-32 | Automation route without key | 401; with key, critical only |

| TC-33 | Simulation disabled | 404 |

| Time | On screen | Say |

| 0:00 | Overview | "When a payment hangs, operations needs to know what happened, who is owed, and what is safe to do. This prototype uses synthetic data." |

| 0:20 | Transactions, filter Pending, open TXN-1001 | "This transfer timed out after the customer was debited. We say pending, the provider says failed." |

| 0:45 | Point to the blocker, press Requery provider | "A timeout is not a failure. Reversal stays blocked until the provider confirms." |

| 1:05 | Type a reason, press Request reversal | "Ada can request. She cannot approve. The refund clock is visible." |

| 1:20 | Switch to Tunde, press Approve | "A second person releases the money, and the facts are checked again." |

| 1:35 | Audit log | "Who, when, before and after, and why. Entries cannot be edited." |

| 1:50 | Reconciliation, open TXN-1003 | "We say failed, the provider says success. Refunding now could pay twice, so the tool blocks it." |

| 2:10 | Simulate outage, then API health | "The switch goes down. Error rate and latency cross their limits." |

| 2:30 | Alerts, acknowledge one | "Alerts are deduplicated and ranked. Automation is designed to send critical ones to the team." |

| 2:45 | Overview | "My north star is the share of failed debits reversed on time. Next, I would validate this with operations staff." |

| Review point | What was built |

| 1. Reversal at a glance | Transaction table shows debit status, reversal need (required, not required, undetermined, needs evidence, on hold, pending approval, completed) and next action. A rules engine decides; status == FAILED alone never means reverse. Filter by channel or action |

| 2. Requery scenarios | Requery covers pending to successful, failed, pending, not found, and timeout. The response (provider, reference, status, code, message, time) is recorded and shown. Only a definite answer changes a pending payment; a timeout changes nothing; a final status is never overwritten, a disagreement becomes an exception. Scenarios can be forced for testing |

| 3. Exception detail pages | #reconciliation/TXN-1002 opens one exception: side-by-side records, the difference in words, age, requery, link to the transaction, propose and approve resolution, case history |

| 4. API health | Each service shows what it does, what is monitored, state, p95, error rate, last successful check, incident history, affected payments and alert. Each channel shows its chain of services |

| 5. Mismatch types | Six types: status, amount, missing internal, missing provider, duplicate, settlement, each with a plain-language meaning and investigation steps |

| 6. Acknowledge | Ownership, not resolution: records who, when, comment and owner (NEW, ACKNOWLEDGED, RESOLVED). It sends nothing. In version 1 it only changed the alert state and wrote an audit entry. Escalation: team at once, supervisor if unacknowledged after 5 minutes, operations manager if unresolved after 30 minutes, team when resolved; n8n polls and sends |

| 7. Verification before approval | Nine-check report. Supervisor can approve, reject or request further investigation. Critical failures block everyone. Unproven checks need an operations manager override with a written reason, audited. Whoever recorded the evidence cannot approve. No AI decides |

| 8. Simulator | Continuous payments with seven scenarios, rate, amount range, payment types, outcome mix, automatic reversal, pause and resume, and instant outage injection |

| 9. Channels | NIP, POS, ATM (own and other bank, with partial dispense), online card, USSD, bill payment, airtime, each with its own fields, lifecycle, checklist and failure reasons |

| Area | Cases covered |

| Transaction table | TC-01 to TC-04: reversal need and action per row, failures not automatically reversible, filters |

| Requery | TC-05 to TC-15: scenarios A to F, timeout changes nothing, response recorded and audited, final status never overwritten, unknown debit resolved |

| Reconciliation | TC-16 to TC-23: all six types, detail by reference and id, proposal and approval, four-eyes, auto-clear, closed-with-note not re-raised |

| API health | TC-24 to TC-27: service explanations, ongoing and past incidents, affected payments, payment chain impact, critical alert on outage |

| Alerts | TC-28 to TC-33: acknowledge records owner and does not resolve, sends nothing, 5 and 30 minute escalation, no duplicate messages, resolution notice |

| Verification | TC-34 to TC-46: report contents, blocked cases, conditional report, manager override audited, evidence, requester and recorder cannot approve, request more investigation, no double refund |

| Channels | TC-47 to TC-52: fields per channel, ATM no dispense and partial, lifecycle stages, deadlines |

| Simulator | TC-53 to TC-64: rate, pause, payment types, amount range, validation, each scenario, automatic reversal only when eligible, audited settings |

| Monitoring and API | TC-65 to TC-76: alerts, audit, metrics, route protection, automation key, simulation off by default |
