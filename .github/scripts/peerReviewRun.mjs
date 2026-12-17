// The step of the peer review workflow. It posts the notice of the rule once on a pull request a contributor opens,
// then sets or removes the label peer-approved and sets the commit status Peer review on each pull request the event
// names. It reads the pull request, its reviews and its comments through the API and never reads the pull request's
// code.
// Environment: GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_SERVER_URL, DEFAULT_BRANCH, ACTION, and one of: NUMBER, the
// pull request of a pull_request_target or issue_comment event; SCOPE set to all, which a maintainer's manual run
// uses with ACTION opened to post the notice on every pull request opened before the rule; or SCOPE set to stale, the
// scheduled run, which recomputes the pull requests with a review or a comment newer than their status.

import { PEER_APPROVED_LABEL, peerApproval, peerReviewStatus } from './peerReview.mjs';
import { commentWith, gitHubClient, isMaintainer } from './gitHub.mjs';
import { NOTICE_MARKER, noticeText } from './peerReviewNotice.mjs';
import {
  ensureLabel, headPushedAt, openPullNumbers, peerEntriesOf, setLabel, setPeerReviewStatus,
} from './peerReviewGitHub.mjs';
import { stalePullNumbers } from './peerReviewSweep.mjs';

const NOTICE_ACTIONS = new Set(['opened', 'reopened']);
const LABEL = {
  name: PEER_APPROVED_LABEL,
  color: '1D76DB',
  description: 'Two peers approved the latest commit: one technical review and one direction review',
};

function ruleUrl(env) {
  return `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/blob/${env.DEFAULT_BRANCH}/CONTRIBUTING.md`
    + '#how-a-pull-request-gets-considered';
}

// The page where a reviewer clicks Review changes, which the Peer review check's Details link opens.
function filesUrl(env, number) {
  return `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/pull/${number}/files`;
}

// Posts the notice once, and brings a notice posted by an earlier version of this script up to date in place.
async function postNotice(client, { pull, env }) {
  const body = noticeText({ ruleUrl: ruleUrl(env) });
  const existing = await commentWith(client, pull.number, NOTICE_MARKER);
  if (existing?.body === body) {
    console.log(`#${pull.number} already carries the notice.`);
    return;
  }
  if (existing) {
    await client.call('PATCH', `/issues/comments/${existing.id}`, { body });
    console.log(`#${pull.number}: notice updated.`);
    return;
  }
  await client.call('POST', `/issues/${pull.number}/comments`, { body });
  console.log(`#${pull.number}: notice posted.`);
}

// The label and the Peer review status of the head commit, from the reviews of that commit and the comments written
// since it was pushed. The push time is read before this run sets its own status.
async function updateLabel(client, { pull, maintainerPull, env }) {
  const { reviews, comments } = await peerEntriesOf(client, pull.number);
  const pushedAt = await headPushedAt(client, pull.head.sha);
  const result = peerApproval({ author: pull.user.login, headSha: pull.head.sha, pushedAt, reviews, comments });
  console.log(`#${pull.number} at ${pull.head.sha}: ${JSON.stringify(result)}`);
  const status = peerReviewStatus(result, { maintainerPull });
  await setPeerReviewStatus(client, { sha: pull.head.sha, status, targetUrl: filesUrl(env, pull.number) });
  if (result.approved) {
    await ensureLabel(client, LABEL);
  }
  await setLabel(client, { number: pull.number, labels: pull.labels, name: LABEL.name, wanted: result.approved });
}

async function handle(client, { number, env }) {
  const pull = await client.call('GET', `/pulls/${number}`);
  if (pull.state !== 'open') {
    return;
  }
  const author = { login: pull.user.login, association: pull.author_association };
  const maintainerPull = await isMaintainer(client, author);
  if (NOTICE_ACTIONS.has(env.ACTION) && !maintainerPull) {
    await postNotice(client, { pull, env });
  }
  await updateLabel(client, { pull, maintainerPull, env });
}

const env = process.env;
const client = gitHubClient({ token: env.GITHUB_TOKEN, repository: env.GITHUB_REPOSITORY });
async function pullsToHandle() {
  if (env.NUMBER) {
    return [Number(env.NUMBER)];
  }
  if (env.SCOPE === 'all') {
    return openPullNumbers(client);
  }
  if (env.SCOPE === 'stale') {
    return stalePullNumbers(client, env.GITHUB_REPOSITORY);
  }
  throw new Error('Set NUMBER, or SCOPE to all or stale.');
}

const numbers = await pullsToHandle();
for (const number of numbers) {
  await handle(client, { number, env });
}
