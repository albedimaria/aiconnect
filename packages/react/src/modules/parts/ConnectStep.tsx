// A module's connection step with the web accounts: the wallet's step of ConnectNote, with the sign ins
// under it in the same card while the wallet is missing, or the step of a sign in in progress in its place. On a site
// with a site key, the empty conversation says the first questions are answered for free, and once the free answers
// ended, the invitation to sign in takes the step's place (FreeAnswers.tsx).

import { useAiConnect } from '../../AiConnectProvider.tsx';
import { WebSignIns, WebSigningIn } from '../../WebAccountStep.tsx';
import { ConnectNote } from './ConnectNote.tsx';
import { answersFree, freeEnded, FreeIntro, FreeInvitation } from './FreeAnswers.tsx';

export function ConnectStep({ pending, compact = false }: { pending: boolean; compact?: boolean }) {
  const { state } = useAiConnect();
  if (state.status === 'signingIn') {
    return <WebSigningIn account={state.account} placement="note" />;
  }
  if (state.status !== 'noWallet') {
    return <ConnectNote pending={pending} compact={compact} />;
  }
  if (freeEnded(state)) {
    return <FreeInvitation />;
  }
  if (answersFree(state)) {
    return pending ? null : <FreeIntro />;
  }
  return (
    <div className="aic-connect-card">
      <ConnectNote pending={pending} compact={compact} />
      <WebSignIns placement="note" />
    </div>
  );
}
