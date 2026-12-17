// The calls of a chat that wait for a second person (U9). The conversation loop hands such a call to the site and
// leaves its card `cosigning` with the site's ticket (approval/secondFactor.ts of the core). From then on the chat
// follows each ticket while it is on the page: it asks the site's `cosignOutcome` for the second person's decision,
// offers the visitor to withdraw the request through `withdrawCosign`, and marks the card expired when the ticket's
// time passes. The ticket is kept with the conversation, so a visitor who comes back on another page sees the
// outcome as soon as the site gives it. Leaving the page stops the waits; nothing is asked in a loop.

import { useEffect, useRef } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { approvalPolicyOf } from '@tensorpass/aiconnect';
import type { ApprovalPolicy, ApprovalSetting, ApprovalStatus, CosignTicket } from '@tensorpass/aiconnect';
import type { ToolApproval } from './chatApproval.ts';
import type { ChatTurn, ToolActivity } from './useAiChat.ts';

// Browsers keep a timer's delay in a 32 bit signed integer, so a longer wait is chained.
const MAX_TIMER_MS = 2_147_483_647;

type SetTurns = Dispatch<SetStateAction<ChatTurn[]>>;

// The tickets of the calls still waiting for the second person.
export function waitingTickets(turns: ChatTurn[]): CosignTicket[] {
  return turns.flatMap((turn) => turn.tools)
    .flatMap(({ approval }) => (approval?.status === 'cosigning' && approval.ticket ? [approval.ticket] : []));
}

// Whether the activity holds `ticket`: the ticket itself, or a ticket with the same id. An id that is not a non empty
// text, as a kept conversation changed by hand may hold, matches no other card, so the ticket's outcome settles its own
// card alone.
function holdsTicket(activity: ToolActivity, ticket: CosignTicket): boolean {
  const held = activity.approval?.ticket;
  if (held === undefined) {
    return false;
  }
  return held === ticket || (typeof ticket.id === 'string' && ticket.id !== '' && held.id === ticket.id);
}

// The turns with the activity of `ticket` changed.
function withTicket(turns: ChatTurn[], ticket: CosignTicket, change: (activity: ToolActivity) => ToolActivity) {
  return turns.map((turn) => ({
    ...turn,
    tools: turn.tools.map((activity) => (holdsTicket(activity, ticket) ? change(activity) : activity)),
  }));
}

// Calls `fire` at `time`, in milliseconds since the epoch, unless `signal` aborts first.
function atTime(time: number, signal: AbortSignal, fire: () => void): void {
  const remaining = time - Date.now();
  if (remaining <= 0) {
    fire();
    return;
  }
  const timer = setTimeout(() => atTime(time, signal, fire), Math.min(remaining, MAX_TIMER_MS));
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
}

export interface Follow {
  ticket: CosignTicket;
  policy: ApprovalPolicy;
  setTurns: SetTurns;
  controller: AbortController;
}

// Follows one ticket until it is settled: the site's outcome, the visitor's withdrawal or the ticket's expiry, the
// first one that comes.
export function followTicket({ ticket, policy, setTurns, controller }: Follow): void {
  const { signal } = controller;
  const settle = (status: ApprovalStatus, result?: string) => {
    if (signal.aborted) {
      return;
    }
    controller.abort();
    setTurns((turns) => withTicket(turns, ticket, (activity) => ({
      ...activity,
      approval: { ...activity.approval, status, ...(result === undefined ? {} : { result }) } as ToolApproval,
      withdraw: undefined,
    })));
  };
  const { withdrawCosign, cosignOutcome } = policy;
  if (withdrawCosign) {
    const withdraw = () => {
      void withdrawCosign(ticket).then(() => settle('withdrawn'));
    };
    setTurns((turns) => withTicket(turns, ticket, (activity) => ({ ...activity, withdraw })));
  }
  atTime(ticket.expiresAt, signal, () => settle('expired'));
  cosignOutcome?.(ticket, signal).then((outcome) => {
    const status = { approved: 'cosigned', refused: 'refused', expired: 'expired' } as const;
    settle(status[outcome.status], outcome.status === 'approved' ? outcome.result : undefined);
  }, () => undefined);
}

// Follows the tickets of the chat's turns while the chat is on the page.
export function useCosignWatch(turns: ChatTurn[], setTurns: SetTurns, setting: ApprovalSetting | undefined): void {
  const followed = useRef(new Map<string, AbortController>());
  useEffect(() => {
    if (!setting) {
      return;
    }
    const policy = approvalPolicyOf(setting);
    for (const ticket of waitingTickets(turns)) {
      if (!followed.current.has(ticket.id)) {
        const controller = new AbortController();
        followed.current.set(ticket.id, controller);
        followTicket({ ticket, policy, setTurns, controller });
      }
    }
  }, [turns, setTurns, setting]);
  useEffect(() => {
    const current = followed.current;
    return () => {
      current.forEach((controller) => controller.abort());
      current.clear();
    };
  }, []);
}
