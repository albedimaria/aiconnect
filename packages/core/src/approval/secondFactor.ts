// The two checks a rule of the site may ask beyond a card (U9). `verify` holds a call until the visitor passes the
// site's second factor: the card shows the factor's step in place of Approve, the visitor confirms with a passkey or
// types a code, and the site's `verifyAction` checks it on its own server, which answers with a one time approval
// token bound to the call (@tensorpass/aiconnect/approval-token). The call then runs with that token, which the
// tool's endpoint verifies before it writes. A wrong code or a closed passkey prompt counts as declined. `cosign`
// hands the call to the site through `requestCosign`, the site asks the second person it names through its own
// channels, and the model reads that the action waits for that person while the conversation goes on. The site's
// server runs the call once the second person approves, and the chat shows the outcome (cosignWatch.ts of the React
// package). A rule may ask for both: the factor first, then the second person, who sees the visitor's token.

import { toolError } from '../toolError.ts';
import type { ToolCall, ToolDefinition } from '../types.ts';

// What the card asks for the factor: a passkey prompt, or a code the visitor types, from an authenticator app or sent
// by email or text message.
export type SecondFactorKind = 'passkey' | 'code';

// The call a `verify` rule holds back, with the code the visitor typed for a factor of kind `code`. `signal` aborts
// when the card's delay ends before the factor settled, with a `TimeoutError`, or when the visitor stops the answer:
// pass it to `navigator.credentials.get` and to the request to the site's server, so the prompt closes.
export interface VerifyRequest {
  call: ToolCall;
  tool: ToolDefinition;
  code?: string;
  signal: AbortSignal;
}

// The call a `cosign` rule hands to the site, and when the request expires. `approvalToken` is the visitor's token
// when the rule asked for the factor first.
export interface CosignRequest {
  call: ToolCall;
  tool: ToolDefinition;
  expiresAt: number;
  approvalToken?: string;
  signal?: AbortSignal;
}

// The request the site holds for the second person: its own id, the person asked as the visitor reads it, and when
// the request expires, in milliseconds since the epoch. The chat keeps it with the conversation.
export interface CosignTicket {
  id: string;
  approver: string;
  expiresAt: number;
}

// What became of a request: the second person approved it and the site's server ran the call, with the result the
// chat shows, or refused it, or the site let it expire.
export type CosignOutcome = { status: 'approved'; result?: string } | { status: 'refused' } | { status: 'expired' };

// The site's side of the two checks, which a policy carries beside its rules.
export interface SecondFactorPolicy {
  // The factor of a `verify` rule's card. A policy with `verifyAction` names it.
  factor?: SecondFactorKind;
  // Runs the factor for the call, a passkey through WebAuthn or the typed code, has the site's server check it, and
  // resolves to the approval token the server issued. It rejects when the factor failed. It settles within the card's
  // delay, `timeoutMs`, counted from when the card appeared; a factor still open then, or a token that is not a non
  // empty string, counts as declined.
  verifyAction?: (request: VerifyRequest) => Promise<string>;
  // Hands the call to the site, which asks the second person, and resolves to the site's id and that person's name,
  // two non empty texts. Any other shape counts as a request that could not be sent: the call does not run, the model
  // reads so, and a ticket whose id is a non empty text is withdrawn.
  requestCosign?: (request: CosignRequest) => Promise<Pick<CosignTicket, 'id' | 'approver'>>;
  // Withdraws a request the visitor no longer wants, a request that came back after the visitor stopped the answer,
  // and a request whose ticket had a shape the chat cannot follow.
  withdrawCosign?: (ticket: CosignTicket) => Promise<void>;
  // Resolves once the second person decided or the request expired, for the chat to show. Aborting `signal` stops
  // the wait, as when the visitor leaves the page; the chat asks again when the visitor comes back.
  cosignOutcome?: (ticket: CosignTicket, signal: AbortSignal) => Promise<CosignOutcome>;
  // How long a request waits for the second person, 24 hours when left out.
  cosignTimeoutMs?: number;
}

export const DEFAULT_COSIGN_TIMEOUT_MS = 24 * 60 * 60 * 1000;

// Refuses a policy whose checks could not run, where the site sets it.
export function checkSecondFactor(policy: SecondFactorPolicy): void {
  if (policy.verifyAction && policy.factor !== 'passkey' && policy.factor !== 'code') {
    throw new TypeError('A policy with verifyAction names its factor: \'passkey\' or \'code\'');
  }
  const { cosignTimeoutMs } = policy;
  if (cosignTimeoutMs !== undefined && !(cosignTimeoutMs > 0 && Number.isFinite(cosignTimeoutMs))) {
    throw new RangeError(`cosignTimeoutMs must be a number of milliseconds above 0, not ${String(cosignTimeoutMs)}`);
  }
}

export const NO_FACTOR = toolError('this site asks for a second factor for this action and offers none, so it did not '
  + 'run');
export const NO_COSIGN = toolError('this site asks for a second person\'s approval for this action and offers no way '
  + 'to ask, so it did not run');
export const UNSENT_COSIGN = toolError('the request for a second person\'s approval could not be sent, so the action '
  + 'did not run. Tell the visitor, who may try again later.');

// The tool result the model reads for a call that waits for the second person. It is no error: the call did not run
// yet, and the conversation goes on.
export function waitingForApproval(approver: string): string {
  return `This action is waiting for approval by ${approver}. It runs once ${approver} approves it, and the visitor `
    + 'sees the outcome in this chat. Tell the visitor that it waits for that approval.';
}

const nonEmptyText = (value: unknown): value is string => typeof value === 'string' && value !== '';

// The ticket `requestCosign` resolved to, as the chat keeps it, or null for a shape it cannot follow: an id and a
// person's name that are not both non empty texts.
export function cosignTicketOf(asked: unknown, expiresAt: number): CosignTicket | null {
  const { id, approver } = (asked ?? {}) as Partial<Record<'id' | 'approver', unknown>>;
  return nonEmptyText(id) && nonEmptyText(approver) ? { id, approver, expiresAt } : null;
}

// Withdraws a request the gate does not hand on, so the second person cannot approve a call the model read as not
// sent. A ticket whose id is not a non empty text names no request to withdraw. The site's failure to withdraw changes
// nothing the visitor reads.
export function withdrawDropped(policy: SecondFactorPolicy, asked: unknown, expiresAt: number): void {
  const { withdrawCosign } = policy;
  const { id, approver } = (asked ?? {}) as Partial<Record<'id' | 'approver', unknown>>;
  if (!withdrawCosign || !nonEmptyText(id)) {
    return;
  }
  const ticket = { id, approver: nonEmptyText(approver) ? approver : '', expiresAt };
  (async () => withdrawCosign(ticket))().catch(() => undefined);
}
