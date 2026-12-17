// TensorPass's free answers in a chat module, on a site that set its site key: the line in the empty conversation
// that says the first questions are answered without a sign in, the count left under the last answer, and, once the
// free answers ended, the invitation to sign in. The invitation sits in the conversation under the last answer, or
// under the question that waits, and asks nothing before the visitor chooses: TensorPass's sign in comes first, then
// the visitor's own AI through AI Wallet, as the extension on a computer and the app on a phone (walletStep.ts),
// and the other accounts of the page.

import { useId } from 'react';
import { WEB_ACCOUNT_NAMES } from '@tensorpass/aiconnect';
import type { ConnectionState, FreeAnswersState } from '@tensorpass/aiconnect';
import { useAiConnect } from '../../AiConnectProvider.tsx';
import { BrandMark } from '../../BrandMark.tsx';
import { ProviderMarks } from '../../ProviderMarks.tsx';
import { AccountMark } from '../../WebAccountStep.tsx';
import { withAccount } from '../../webAccountMessages.ts';
import { linkTarget, useLocalAccess, walletStep } from '../../walletStep.ts';
import { useActionAttribute } from './moduleAnalytics.ts';

/** The free answers of the state, while no wallet or account answers the page. */
export function freeOf(state: ConnectionState): FreeAnswersState | null {
  return state.status === 'noWallet' ? state.free ?? null : null;
}

/** Whether the page answers for free now. */
export const answersFree = (state: ConnectionState): boolean => Boolean(freeOf(state)?.session);

/** Whether the free answers ended on this page, after which the chat invites the visitor to sign in. */
export const freeEnded = (state: ConnectionState): boolean => Boolean(freeOf(state)?.ended);

// The line of the empty conversation.
export function FreeIntro() {
  const { webMessages } = useAiConnect();
  return <p className="aic-free-intro">{webMessages.free.intro}</p>;
}

// The count left under the last answer, once the gateway sent it.
export function FreeLeft() {
  const { state, webMessages } = useAiConnect();
  const left = freeOf(state)?.left;
  if (!answersFree(state) || typeof left !== 'number' || left <= 0) {
    return null;
  }
  const copy = webMessages.free;
  return (
    <p className="aic-free-left" role="status">
      {left === 1 ? copy.leftOne : copy.left.replace('{count}', String(left))}
    </p>
  );
}

// The visitor's own AI: AI Wallet as the extension or the app for this device, then the page's other accounts.
function OwnAi() {
  const { client, messages, webMessages } = useAiConnect();
  const access = useLocalAccess(client);
  const step = walletStep(client.walletRoute, messages, access);
  const install = useActionAttribute('install');
  const others = client.webAccounts.filter((account) => account !== 'tensorpass');
  return (
    <div className="aic-invite-own">
      {step.links.map((walletLink) => (
        <a key={walletLink.href} className="aic-web-button" href={walletLink.href} {...linkTarget(walletLink)}
          {...install}>
          {walletLink.marks ? <ProviderMarks /> : null}
          {walletLink.label}
        </a>
      ))}
      {step.handOver ? (
        <button type="button" className="aic-web-button" onClick={() => client.handOverToApp()} {...install}>
          {step.handOver}
        </button>
      ) : null}
      {others.map((account) => (
        <button key={account} type="button" className="aic-web-button" onClick={() => void client.signIn(account)}>
          <AccountMark account={account} />
          {withAccount(webMessages.signInWith, WEB_ACCOUNT_NAMES[account])}
        </button>
      ))}
    </div>
  );
}

export function FreeInvitation() {
  const { client, state, webMessages } = useAiConnect();
  const titleId = useId();
  const free = freeOf(state);
  if (!free?.ended || state.status !== 'noWallet') {
    return null;
  }
  const copy = webMessages.free;
  const reason = free.ended === 'free_busy' ? copy.busy : free.ended === 'free_refused' ? copy.refused : copy.used;
  const failure = state.signInFailure;
  return (
    <section className="aic-invite" aria-labelledby={titleId}>
      <div className="aic-invite-copy">
        <p className="aic-invite-title" id={titleId}>{copy.title}</p>
        <p className="aic-invite-text">{reason}</p>
      </div>
      <button type="button" className="aic-button aic-invite-primary" onClick={() => void client.signIn('tensorpass')}>
        <BrandMark className="aic-web-mark" />
        {copy.continueWith}
      </button>
      {failure ? (
        <p className="aic-web-failure" role="alert">
          {withAccount(webMessages.failures[failure.reason], WEB_ACCOUNT_NAMES[failure.account])}
        </p>
      ) : null}
      <p className="aic-web-separator">{copy.ownAi}</p>
      <OwnAi />
    </section>
  );
}
