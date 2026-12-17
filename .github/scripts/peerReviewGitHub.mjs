// The GitHub REST calls of the peer review workflow that only it uses: the open pull requests, their reviews and
// comments, when the head commit reached the pull request, the label and the status. The client and the maintainer
// check live in gitHub.mjs.

import { isMaintainer } from './gitHub.mjs';
import { isPeerVerdict } from './peerReview.mjs';

// The name the pull request's checks show for the status of the rule.
export const STATUS_CONTEXT = 'Peer review';

// The numbers of every open pull request.
export async function openPullNumbers(client) {
  const pulls = await client.all('/pulls?state=open');
  return pulls.map((pull) => pull.number);
}

// A review or a comment by a person, in the shape peerApproval reads. A bot is no peer, and a pending review is
// visible to its author alone.
function personal(item) {
  return item.user?.login && item.user.type !== 'Bot';
}

function reviewEntry(review) {
  return {
    login: review.user.login,
    association: review.author_association,
    state: review.state,
    commitId: review.commit_id,
    at: review.submitted_at,
    body: review.body ?? '',
  };
}

function commentEntry(comment) {
  return {
    login: comment.user.login,
    association: comment.author_association,
    at: comment.created_at,
    body: comment.body ?? '',
  };
}

// Whether each person whose entry can change a count holds the repository, looked up once per person.
async function maintainersAmong(client, entries) {
  const maintainers = new Map();
  for (const { login, association } of entries.filter(isPeerVerdict)) {
    if (!maintainers.has(login)) {
      maintainers.set(login, await isMaintainer(client, { login, association }));
    }
  }
  return maintainers;
}

// The reviews and the comments of a pull request in the shape peerApproval reads. An entry that cannot change a count
// is left out, so its author's maintainer status is never looked up.
export async function peerEntriesOf(client, number) {
  const reviews = (await client.all(`/pulls/${number}/reviews`))
    .filter((review) => personal(review) && review.state !== 'PENDING')
    .map(reviewEntry);
  const comments = (await client.all(`/issues/${number}/comments`)).filter(personal).map(commentEntry);
  const maintainers = await maintainersAmong(client, [...reviews, ...comments]);
  const withMaintainer = (entries) => entries
    .filter(isPeerVerdict)
    .map((entry) => ({ ...entry, maintainer: maintainers.get(entry.login) }));
  return { reviews: withMaintainer(reviews), comments: withMaintainer(comments) };
}

// When the head commit reached the pull request: the time of the first Peer review status on that commit, which the
// workflow sets when the commit is pushed. Only a person with push access to this repository can set a status, so a
// pull request's author cannot move it, as they can move a commit's own dates. GitHub lists the statuses newest
// first, so the first one is the last listed. Null when the commit has none yet.
export async function headPushedAt(client, sha) {
  const statuses = await client.all(`/commits/${sha}/statuses`);
  return statuses.findLast((status) => status.context === STATUS_CONTEXT)?.created_at ?? null;
}

export async function ensureLabel(client, { name, color, description }) {
  try {
    await client.call('GET', `/labels/${encodeURIComponent(name)}`);
  } catch (error) {
    if (error.status !== 404) {
      throw error;
    }
    await client.call('POST', '/labels', { name, color, description });
  }
}

export async function setLabel(client, { number, labels, name, wanted }) {
  const present = labels.some((label) => label.name === name);
  if (wanted && !present) {
    await client.call('POST', `/issues/${number}/labels`, { labels: [name] });
  }
  if (!wanted && present) {
    await client.call('DELETE', `/issues/${number}/labels/${encodeURIComponent(name)}`);
  }
}

// The commit status of the rule on the pull request's head commit, under the name the checks show.
export async function setPeerReviewStatus(client, { sha, status, targetUrl }) {
  await client.call('POST', `/statuses/${sha}`, { ...status, context: STATUS_CONTEXT, target_url: targetUrl });
}
