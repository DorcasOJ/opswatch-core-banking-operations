// Reference data: what each payment channel and service is, and how to investigate it.
// All providers and services are fictional.
import type { ExceptionType, TxnType } from './types.ts';

export interface Failure {
  code: string;
  reason: string;
  debit: 'DEBITED' | 'NOT_DEBITED';
  value: 'NOT_RECEIVED' | 'UNKNOWN' | 'PARTIAL';
}

export interface Channel {
  label: string;
  /** The service that talks to the outside provider for this channel. */
  provider: string;
  /** Services a payment passes through, in order. */
  path: string[];
  /** What "value delivered" means here. */
  valueLabel: string;
  stages: string[];
  checklist: string[];
  failures: Failure[];
}

const fail = (code: string, reason: string, debit: Failure['debit'], value: Failure['value'] = 'NOT_RECEIVED'): Failure =>
  ({ code, reason, debit, value });

const ATM: Omit<Channel, 'label'> = {
  provider: 'atm-switch',
  path: ['atm-switch', 'core-ledger'],
  valueLabel: 'Cash dispensed',
  stages: ['Card authorised', 'Account debited', 'Cash dispensed', 'Settled'],
  checklist: [
    'Check the ATM journal for the dispense result.',
    'Compare the amount requested with the amount dispensed.',
    'For a partial dispense, refund only the cash not received.',
    'Check cash reconciliation for that ATM.',
  ],
  failures: [
    fail('DNS', 'Account debited, no cash dispensed', 'DEBITED'),
    fail('PART', 'Partial cash dispense', 'DEBITED', 'PARTIAL'),
    fail('OOC', 'ATM out of cash', 'NOT_DEBITED'),
  ],
};

const BILL_STAGES = ['Account debited', 'Sent to aggregator', 'Value delivered', 'Settled'];

export const CHANNELS: Record<TxnType, Channel> = {
  NIP_TRANSFER: {
    label: 'NIP transfer',
    provider: 'switch-gateway',
    path: ['banking-api', 'core-ledger', 'switch-gateway'],
    valueLabel: 'Beneficiary credited',
    stages: ['Account debited', 'Sent to switch', 'Beneficiary credited', 'Settled'],
    checklist: [
      'Requery the switch for the final status. A timeout is not a failure.',
      'Confirm the debit on the core ledger.',
      'Confirm whether the beneficiary bank credited the account.',
      'Look for a retry that created a second transfer.',
    ],
    failures: [
      fail('91', 'Beneficiary bank unavailable', 'DEBITED'),
      fail('96', 'Switch system error', 'DEBITED', 'UNKNOWN'),
      fail('51', 'Insufficient funds', 'NOT_DEBITED'),
    ],
  },
  POS_PURCHASE: {
    label: 'POS purchase',
    provider: 'card-processor',
    path: ['card-processor', 'core-ledger'],
    valueLabel: 'Merchant credited',
    stages: ['Authorised', 'Captured', 'Cleared', 'Settled'],
    checklist: [
      'Match the retrieval reference number (RRN) with the acquirer.',
      'Check whether the terminal printed an approval.',
      'Confirm merchant credit on the settlement report.',
      'Look for a duplicate debit on the same terminal.',
    ],
    failures: [
      fail('96', 'Customer debited, merchant not credited', 'DEBITED'),
      fail('68', 'Terminal lost connection before confirmation', 'DEBITED', 'UNKNOWN'),
      fail('51', 'Declined: insufficient funds', 'NOT_DEBITED'),
    ],
  },
  ATM_ON_US: { label: 'ATM (own bank)', ...ATM },
  ATM_NOT_ON_US: { label: 'ATM (other bank)', ...ATM },
  CARD_ONLINE: {
    label: 'Online card payment',
    provider: 'card-processor',
    path: ['card-processor', 'core-ledger'],
    valueLabel: 'Merchant confirmed',
    stages: ['Authorised', 'Captured', 'Cleared', 'Settled'],
    checklist: [
      'Separate the authorisation result from capture.',
      'Check whether the merchant received confirmation.',
      'Look for a second authorisation for the same order.',
      'Check clearing and settlement before refunding.',
    ],
    failures: [
      fail('96', 'Capture failed after authorisation', 'DEBITED'),
      fail('68', 'Merchant did not receive confirmation', 'DEBITED', 'UNKNOWN'),
      fail('05', 'Declined by issuer', 'NOT_DEBITED'),
    ],
  },
  USSD_TRANSFER: {
    label: 'USSD transfer',
    provider: 'switch-gateway',
    path: ['ussd-gateway', 'core-ledger', 'switch-gateway'],
    valueLabel: 'Beneficiary credited',
    stages: ['Account debited', 'Sent to switch', 'Beneficiary credited', 'Settled'],
    checklist: [
      'Check whether the session ended before the request was submitted.',
      'Look for a duplicate created when the customer dialled again.',
      'Requery the switch for the final status.',
      'Confirm beneficiary credit.',
    ],
    failures: [
      fail('SESS', 'USSD session ended before confirmation', 'DEBITED', 'UNKNOWN'),
      fail('91', 'Beneficiary bank unavailable', 'DEBITED'),
      fail('51', 'Insufficient funds', 'NOT_DEBITED'),
    ],
  },
  BILL_PAYMENT: {
    label: 'Bill payment',
    provider: 'bill-aggregator',
    path: ['banking-api', 'core-ledger', 'bill-aggregator'],
    valueLabel: 'Biller delivered value',
    stages: BILL_STAGES,
    checklist: [
      'Ask the aggregator whether the biller delivered value, such as a power token.',
      'Check the customer reference given to the biller.',
      'Do not refund while delivery is still pending.',
    ],
    failures: [
      fail('BLR', 'Biller did not deliver value', 'DEBITED'),
      fail('06', 'Invalid customer reference', 'NOT_DEBITED'),
    ],
  },
  AIRTIME: {
    label: 'Airtime',
    provider: 'bill-aggregator',
    path: ['banking-api', 'core-ledger', 'bill-aggregator'],
    valueLabel: 'Airtime delivered',
    stages: BILL_STAGES,
    checklist: ['Ask the aggregator whether the network delivered the airtime.', 'Check for a repeated purchase.'],
    failures: [
      fail('BLR', 'Network did not deliver airtime', 'DEBITED'),
      fail('51', 'Insufficient funds', 'NOT_DEBITED'),
    ],
  },
};

export const CHANNEL_TYPES = Object.keys(CHANNELS) as TxnType[];

export interface ServiceInfo { name: string; does: string; monitored: string; ifItFails: string }

export const SERVICE_CATALOG: ServiceInfo[] = [
  { name: 'banking-api', does: 'Receives requests from the mobile and web apps.', monitored: 'Request errors, response time, reachability', ifItFails: 'Customers cannot start transfers or bill payments.' },
  { name: 'ussd-gateway', does: 'Runs USSD banking sessions with mobile networks.', monitored: 'Session errors, response time, reachability', ifItFails: 'USSD sessions drop and customers may retry, creating duplicates.' },
  { name: 'core-ledger', does: 'Holds balances and posts debits and credits.', monitored: 'Posting errors, response time, reachability', ifItFails: 'Debits and reversals stall across every channel.' },
  { name: 'switch-gateway', does: 'Sends instant transfers to the national switch.', monitored: 'Switch errors, timeouts, response time', ifItFails: 'Transfers time out with money debited and outcome unknown.' },
  { name: 'card-processor', does: 'Authorises and captures POS and online card payments.', monitored: 'Authorisation errors, response time', ifItFails: 'Card payments decline, or debit without merchant credit.' },
  { name: 'atm-switch', does: 'Connects ATMs to account authorisation.', monitored: 'Withdrawal errors, response time', ifItFails: 'Withdrawals fail and some debits dispense no cash.' },
  { name: 'bill-aggregator', does: 'Delivers bill payments and airtime through billers.', monitored: 'Delivery errors, response time', ifItFails: 'Customers are debited without receiving tokens or airtime.' },
  { name: 'notification-service', does: 'Sends SMS, email and push messages.', monitored: 'Send errors, response time', ifItFails: 'Customers get no alerts, so they retry or complain. Money movement is unaffected.' },
];
export const SERVICES = SERVICE_CATALOG.map((s) => s.name);

export const EXCEPTION_GUIDE: Record<ExceptionType, { meaning: string; steps: string[] }> = {
  STATUS_MISMATCH: {
    meaning: 'Our record and the provider disagree about success or failure. Reconciliation does not decide who is right.',
    steps: ['Requery the provider.', 'Confirm the customer debit.', 'Confirm whether value reached the other side.', 'Propose the correct outcome for approval.'],
  },
  AMOUNT_MISMATCH: {
    meaning: 'Both sides know the transaction but record different amounts.',
    steps: ['Compare the original request with the provider report.', 'Check fees, partial approval or currency conversion.', 'Escalate with evidence, or close with the explanation.'],
  },
  MISSING_AT_PROVIDER: {
    meaning: 'We have the transaction but the provider has no record of it.',
    steps: ['Requery the provider.', 'Check that the request actually left our systems.', 'Escalate to the provider before any refund.'],
  },
  MISSING_INTERNALLY: {
    meaning: 'The provider reports a transaction we have not recorded.',
    steps: ['Search the core ledger by amount and time.', 'Check for a failed write after the provider call.', 'Escalate and agree how to book or reject it.'],
  },
  DUPLICATE_RECORD: {
    meaning: 'The provider reports the same reference more than once. The customer or merchant may be charged twice.',
    steps: ['Compare the provider references.', 'Check the ledger for a second debit or credit.', 'Ask the provider to void the extra record.'],
  },
  SETTLEMENT_MISMATCH: {
    meaning: 'The settlement report does not agree with the transaction: money moved differently from the record.',
    steps: ['Compare the settlement line with the transaction.', 'Check fees and the settlement date.', 'Raise a settlement query with the provider.'],
  },
};
