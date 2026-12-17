// The scheduled sweep: which open pull requests it recomputes.

import assert from 'node:assert/strict';
import test from 'node:test';
import { needsRecompute } from './peerReviewSweep.mjs';

const STATUS_AT = '2026-12-15T06:00:54Z';

test('a pull request with a review or a comment newer than its status is recomputed', () => {
  assert.equal(needsRecompute({ statusAt: STATUS_AT, activityAt: '2026-12-15T12:37:47Z' }), true);
});

test('a pull request with nothing newer than its status costs nothing more', () => {
  assert.equal(needsRecompute({ statusAt: STATUS_AT, activityAt: '2026-12-15T06:00:54Z' }), false);
  assert.equal(needsRecompute({ statusAt: STATUS_AT, activityAt: null }), false);
});

test('a head commit with no Peer review status yet is recomputed', () => {
  assert.equal(needsRecompute({ statusAt: null, activityAt: null }), true);
});
