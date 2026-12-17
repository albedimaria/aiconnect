// The pull requests the scheduled run of the peer review workflow recomputes: the open ones whose newest review or
// comment is newer than the Peer review status of their head commit, or whose head commit has no such status. A
// review of a pull request from a fork starts no run this workflow can rely on, so this sweep is what finds it. One
// GraphQL query reads the times of every open pull request, so a pull request with nothing new costs no other call.

import { STATUS_CONTEXT } from './peerReviewGitHub.mjs';

const PULLS_PER_PAGE = 50;
const ITEMS_PER_PULL = 100;

const QUERY = `query($owner: String!, $name: String!, $after: String, $context: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: ${PULLS_PER_PAGE}, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number
        reviews(last: ${ITEMS_PER_PULL}) { nodes { updatedAt } }
        comments(last: ${ITEMS_PER_PULL}) { nodes { updatedAt } }
        commits(last: 1) { nodes { commit { status { context(name: $context) { createdAt } } } } }
      }
    }
  }
}`;

// pull: { number, statusAt, activityAt }, each time an ISO string or null.
export function needsRecompute({ statusAt, activityAt }) {
  if (statusAt === null) {
    return true;
  }
  return activityAt !== null && Date.parse(activityAt) > Date.parse(statusAt);
}

function newest(times) {
  const later = (latest, time) => (latest === null || Date.parse(time) > Date.parse(latest) ? time : latest);
  return times.reduce(later, null);
}

function sweepPull(node) {
  const activity = [...node.reviews.nodes, ...node.comments.nodes].map((item) => item.updatedAt);
  return {
    number: node.number,
    statusAt: node.commits.nodes[0]?.commit.status?.context?.createdAt ?? null,
    activityAt: newest(activity),
  };
}

export async function stalePullNumbers(client, repository) {
  const [owner, name] = repository.split('/');
  const numbers = [];
  for (let after = null; ;) {
    const data = await client.graphql(QUERY, { owner, name, after, context: STATUS_CONTEXT });
    const { nodes, pageInfo } = data.repository.pullRequests;
    numbers.push(...nodes.map(sweepPull).filter(needsRecompute).map((pull) => pull.number));
    if (!pageInfo.hasNextPage) {
      return numbers;
    }
    after = pageInfo.endCursor;
  }
}
