// The peer review rule: which reviews and comments count toward the label peer-approved and which the rule ignores.

import assert from 'node:assert/strict';
import test from 'node:test';
import { isMaintainerAssociation } from './gitHub.mjs';
import { peerApproval, peerReviewStatus, reviewKind, sectionText } from './peerReview.mjs';

const AUTHOR = 'author';
const HEAD = 'head-sha';
const OLD = 'old-sha';
const PUSHED_AT = '2026-12-15T06:00:00Z';
const BEFORE_PUSH = '2026-12-15T05:00:00Z';
const TECHNICAL = '## Technical review\n\nRan npm test and the demo on the panel module, no regression.';
const DIRECTION = '## Direction review\r\n\r\nFollows rule 3: the fix sits where the value is produced.';

let clock = Date.parse(PUSHED_AT);
function nextTime() {
  clock += 60_000;
  return new Date(clock).toISOString();
}

function review(login, body, overrides = {}) {
  return { login, maintainer: false, state: 'APPROVED', commitId: HEAD, at: nextTime(), body, ...overrides };
}

function comment(login, body, overrides = {}) {
  return { login, maintainer: false, at: nextTime(), body, ...overrides };
}

function verdict({ reviews = [], comments = [], pushedAt = PUSHED_AT }) {
  return peerApproval({ author: AUTHOR, headSha: HEAD, pushedAt, reviews, comments });
}

test('a technical and a direction Approve review by two peers on the head commit pass', () => {
  const result = verdict({ reviews: [review('ana', TECHNICAL), review('ben', DIRECTION)] });
  assert.deepEqual(result, {
    approved: true,
    reviewers: [
      { login: 'ana', kind: 'technical', source: 'review' },
      { login: 'ben', kind: 'direction', source: 'review' },
    ],
    technical: 'ana',
    direction: 'ben',
  });
});

test('a review left as a comment on the head commit counts like an approval', () => {
  const result = verdict({ reviews: [review('ana', TECHNICAL), review('ben', DIRECTION, { state: 'COMMENTED' })] });
  assert.equal(result.approved, true);
});

test('a comment on the pull request counts when it was written after the head commit was pushed', () => {
  const after = verdict({ reviews: [review('ana', TECHNICAL)], comments: [comment('ben', DIRECTION)] });
  assert.equal(after.approved, true);
  assert.deepEqual(after.reviewers[1], { login: 'ben', kind: 'direction', source: 'comment' });
  const before = verdict({
    reviews: [review('ana', TECHNICAL)],
    comments: [comment('ben', DIRECTION, { at: BEFORE_PUSH })],
  });
  assert.equal(before.approved, false);
});

test('no comment counts while the push time of the head commit is unknown', () => {
  const result = verdict({
    reviews: [review('ana', TECHNICAL)],
    comments: [comment('ben', DIRECTION)],
    pushedAt: null,
  });
  assert.equal(result.approved, false);
});

test('a review counts only when its text starts with a block and holds the reviewer\'s text', () => {
  assert.equal(reviewKind(TECHNICAL), 'technical');
  assert.equal(reviewKind(`\n  ${DIRECTION}`), 'direction');
  assert.equal(reviewKind(`I left a review.\n\n${TECHNICAL}`), null);
  assert.equal(reviewKind('## Technical review\n\n<!-- Write your text below this line. -->\n'), null);
  assert.equal(reviewKind('```markdown\n## Technical review\n\nRan npm test.\n```'), null);
  const quoted = verdict({ reviews: [review('ana', TECHNICAL)], comments: [comment('ben', `> ${DIRECTION}`)] });
  assert.equal(quoted.approved, false);
});

test("the author's own review and comment are ignored", () => {
  const result = verdict({ reviews: [review(AUTHOR, TECHNICAL)], comments: [comment(AUTHOR, DIRECTION)] });
  assert.deepEqual(result.reviewers, []);
});

test("a maintainer's review and comment are ignored", () => {
  const result = verdict({
    reviews: [review('ana', TECHNICAL, { maintainer: true }), review('ben', DIRECTION)],
    comments: [comment('max', TECHNICAL, { maintainer: true })],
  });
  assert.equal(result.approved, false);
  assert.deepEqual(result.reviewers.map((reviewer) => reviewer.login), ['ben']);
});

test('a review of an older commit is ignored', () => {
  const result = verdict({ reviews: [review('ana', TECHNICAL, { commitId: OLD }), review('ben', DIRECTION)] });
  assert.equal(result.approved, false);
  assert.equal(result.technical, null);
});

test('two technical reviews do not pass', () => {
  const result = verdict({ reviews: [review('ana', TECHNICAL)], comments: [comment('ben', TECHNICAL)] });
  assert.equal(result.approved, false);
});

test('one person counts once, for the kind of their latest review', () => {
  const both = verdict({ reviews: [review('ana', TECHNICAL)], comments: [comment('ana', DIRECTION)] });
  assert.equal(both.approved, false);
  assert.deepEqual(both.reviewers, [{ login: 'ana', kind: 'direction', source: 'comment' }]);
  const twice = verdict({ reviews: [review('ana', TECHNICAL)], comments: [comment('ana', TECHNICAL)] });
  assert.deepEqual(twice.reviewers, [{ login: 'ana', kind: 'technical', source: 'comment' }]);
});

test('the reviews and the comments are read in the order they were written', () => {
  const comments = [comment('ana', DIRECTION)];
  const reviews = [review('ana', TECHNICAL)];
  assert.equal(verdict({ reviews, comments }).technical, 'ana');
});

test('a later request for changes or a dismissal withdraws the count', () => {
  const changes = verdict({
    comments: [comment('ana', TECHNICAL)],
    reviews: [review('ana', 'Fails on Safari.', { state: 'CHANGES_REQUESTED' }), review('ben', DIRECTION)],
  });
  assert.equal(changes.technical, null);
  const dismissed = verdict({ reviews: [review('ana', TECHNICAL, { state: 'DISMISSED' }), review('ben', DIRECTION)] });
  assert.equal(dismissed.approved, false);
  const reapproved = verdict({
    reviews: [
      review('ana', 'Fails.', { state: 'CHANGES_REQUESTED' }),
      review('ana', TECHNICAL),
      review('ben', DIRECTION),
    ],
  });
  assert.equal(reapproved.approved, true);
  const remark = verdict({
    reviews: [review('ana', TECHNICAL), review('ana', 'Looks fine.', { state: 'COMMENTED' }), review('ben', DIRECTION)],
    comments: [comment('ana', 'Thanks for the fix.')],
  });
  assert.equal(remark.approved, true);
});

test('a heading left with only the template guidance counts as empty', () => {
  const body = '## Technical review\n\n<!-- What you ran and what you checked. -->\n\n## Direction review\n\nRule 1.';
  assert.equal(sectionText(body, 'Technical review'), '');
  assert.equal(sectionText(body, 'Direction review'), 'Rule 1.');
  assert.equal(reviewKind(body), null);
});

test('the owner, members and collaborators are maintainers', () => {
  assert.deepEqual(
    ['OWNER', 'MEMBER', 'COLLABORATOR', 'CONTRIBUTOR', 'NONE'].map(isMaintainerAssociation),
    [true, true, true, false, false],
  );
});

test('the Peer review status says how many peer approvals the latest commit has and what is missing', () => {
  assert.deepEqual(peerReviewStatus(verdict({}), { maintainerPull: false }), {
    state: 'pending',
    description: '0 of 2 peer approvals on the latest commit. Missing: a technical review and a direction review.',
  });
  assert.deepEqual(peerReviewStatus(verdict({ comments: [comment('ana', TECHNICAL)] }), { maintainerPull: false }), {
    state: 'pending',
    description: '1 of 2 peer approvals on the latest commit. Missing: a direction review.',
  });
  const done = peerReviewStatus(verdict({ reviews: [review('ana', TECHNICAL), review('ben', DIRECTION)] }), {
    maintainerPull: false,
  });
  assert.equal(done.state, 'success');
  assert.match(done.description, /^2 of 2 peer approvals: technical by ana, direction by ben\./);
  assert.equal(peerReviewStatus(verdict({}), { maintainerPull: true }).state, 'success');
});
