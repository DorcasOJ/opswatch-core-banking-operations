import type { User } from './types.ts';

/** Fictional demo staff. A real deployment would read these from the bank's identity provider. */
export const USERS: User[] = [
  { id: 'ada', name: 'Ada (Ops Analyst)', role: 'OPS_ANALYST' },
  { id: 'tunde', name: 'Tunde (Ops Supervisor)', role: 'OPS_SUPERVISOR' },
  { id: 'chidi', name: 'Chidi (Ops Manager)', role: 'OPS_MANAGER' },
  { id: 'ngozi', name: 'Ngozi (Platform Engineer)', role: 'ENGINEER' },
  { id: 'femi', name: 'Femi (Internal Auditor)', role: 'AUDITOR' },
];
export const findUser = (id: string): User | undefined => USERS.find((u) => u.id === id);
