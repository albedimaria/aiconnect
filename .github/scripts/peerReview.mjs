// The peer review rule of CONTRIBUTING.md as a pure function: a pull request from outside the maintainers is taken
// into consideration once two people other than its author and other than the maintainers reviewed its head commit,
// one with a technical review and the other with a direction review. A review is an Approve review, a review left as
// a comment, or a comment on the pull request, whose text starts with the heading of one of the notice's two blocks.
// The workflow reads GitHub and writes the label; this file decides only from the data it gives.

export const PEER_APPROVED_LABEL = 'peer-approved';
export const TECHNICAL_HEADING = 'Technical review';
export const DIRECTION_HEADING = 'Direction review';

const KINDS = [
  { kind: 'technical', heading: TECHNICAL_HEADING },
  { kind: 'direction', heading: DIRECTION_HEADING },
];

// The review states that count a review starting with a block, and the states that withdraw the reviewer's count.
const COUNTING_STATES = new Set(['APPROVED', 'COMMENTED']);
const WITHDRAWING_STATES = new Set(['CHANGES_REQUESTED', 'DISMISSED']);

// The text under a "## <heading>" line of a review body, up to the next heading of level one or two. HTML comments
// are dropped first, so the template's guidance left in place counts as empty.
export function sectionText(body, heading) {
  const lines = (body ?? '').replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/);
  const title = new RegExp(`^##\\s+${heading}\\s*$`, 'i');
  const start = lines.findIndex((line) => title.test(line.trim()));
  if (start < 0) {
    return '';
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^#{1,2}\s/.test(line.trim()));
  return rest.slice(0, end < 0 ? rest.length : end).join('\n').trim();
}

// The kind of review a text holds: 'technical' or 'direction' when its first line is the heading of that block and
// the reviewer wrote their own text under it, null otherwise.
export function reviewKind(body) {
  const firstLine = (body ?? '').trimStart().split(/\r?\n/, 1)[0].trim();
  const match = KINDS.find(({ heading }) => new RegExp(`^##\\s+${heading}$`, 'i').test(firstLine));
  if (!match || sectionText(body, match.heading) === '') {
    return null;
  }
  return match.kind;
}

// Whether an entry can change a peer's count, so the workflow looks up whether its author is a maintainer only for
// those entries.
export function isPeerVerdict(entry) {
  return WITHDRAWING_STATES.has(entry.state) || reviewKind(entry.body) !== null;
}

// Whether a review or a comment is about the head commit. A review names its commit; a comment names none, so it is
// about the head commit when it was written after that commit reached the pull request.
function onHead(entry, { headSha, pushedAt }) {
  if (entry.source === 'review') {
    return COUNTING_STATES.has(entry.state) && entry.commitId === headSha;
  }
  return pushedAt !== null && Date.parse(entry.at) > Date.parse(pushedAt);
}

// Reviews and comments in the order they were written. The sort is stable, so reviews come first on a tie.
function timeline({ reviews, comments }) {
  return [
    ...reviews.map((review) => ({ ...review, source: 'review' })),
    ...comments.map((comment) => ({ ...comment, source: 'comment' })),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

// Each peer's standing count, one kind per person: their latest review of the head commit, unless a later request
// for changes or a dismissal withdrew it.
function standingCounts({ author, headSha, pushedAt, reviews, comments }) {
  const counts = new Map();
  for (const entry of timeline({ reviews, comments })) {
    if (entry.login === author || entry.maintainer) {
      continue;
    }
    if (WITHDRAWING_STATES.has(entry.state)) {
      counts.delete(entry.login);
      continue;
    }
    const kind = reviewKind(entry.body);
    if (kind && onHead(entry, { headSha, pushedAt })) {
      counts.set(entry.login, { login: entry.login, kind, source: entry.source });
    }
  }
  return [...counts.values()];
}

// reviews: [{ login, maintainer, state, commitId, at, body }] and comments: [{ login, maintainer, at, body }], each in
// the order GitHub lists them. `maintainer` is true for a person who holds the repository, as the workflow found from
// author_association and the collaborator permission. pushedAt is when the head commit reached the pull request, or
// null when unknown, in which case no comment counts.
export function peerApproval({ author, headSha, pushedAt, reviews, comments }) {
  const counts = standingCounts({ author, headSha, pushedAt, reviews, comments });
  const technical = counts.find((count) => count.kind === 'technical')?.login ?? null;
  const direction = counts.find((count) => count.kind === 'direction')?.login ?? null;
  return {
    approved: technical !== null && direction !== null,
    reviewers: counts.map(({ login, kind, source }) => ({ login, kind, source })),
    technical,
    direction,
  };
}

// GitHub cuts a commit status description at 140 characters.
const STATUS_DESCRIPTION_LIMIT = 140;

// The commit status the pull request's checks show under the name Peer review: success once the rule holds or for a
// maintainer's pull request, pending with what is missing otherwise.
export function peerReviewStatus(result, { maintainerPull }) {
  if (maintainerPull) {
    return { state: 'success', description: 'A maintainer\'s pull request needs no peer review.' };
  }
  if (result.approved) {
    const done = `2 of 2 peer approvals: technical by ${result.technical}, direction by ${result.direction}.`;
    const description = `${done} A maintainer reviews it next.`;
    return { state: 'success', description: description.slice(0, STATUS_DESCRIPTION_LIMIT) };
  }
  const missing = [];
  if (result.technical === null) {
    missing.push('a technical review');
  }
  if (result.direction === null) {
    missing.push('a direction review');
  }
  const count = 2 - missing.length;
  const description = `${count} of 2 peer approvals on the latest commit. Missing: ${missing.join(' and ')}.`;
  return { state: 'pending', description: description.slice(0, STATUS_DESCRIPTION_LIMIT) };
}
