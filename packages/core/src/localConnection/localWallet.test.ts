// The wallet over the app's socket: an event of a kind the page does not know leaves its request waiting for the
// result, and a closed socket still ends it. On a socket whose app declared `liveness: 1`, a request fails 60
// seconds after the app's last event, an app that sends `alive` every 15 seconds keeps a request that waits for
// minutes, and the page that wakes gives each request its whole window again (requestLiveness.ts). A dictation's
// frames and end reach the app after its request, also when they were sent while the socket opened.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LocalWallet } from './localWallet.ts';

// A wallet whose socket is always open, what it sent, the id of the request it sent last and how often it closed
// the socket.
function openWallet() {
  const sent: { request?: { id: string }; cancel?: string }[] = [];
  let closes = 0;
  const wallet = new LocalWallet({
    open: async () => true,
    send: (message) => {
      sent.push(message);
      return true;
    },
    close: () => {
      closes += 1;
    },
  });
  const lastId = () => sent.findLast((message) => message.request)?.request?.id ?? '';
  return { wallet, sent, lastId, closes: () => closes };
}

// A wallet on a socket whose app declared the liveness events, with the chat it sent and whether it settled.
async function chatOnLiveSocket() {
  const opened = openWallet();
  opened.wallet.connected(true);
  const events: unknown[] = [];
  let settled = false;
  const answer = opened.wallet.provider.request('chat', {}, (event) => events.push(event));
  answer.then(() => undefined, () => undefined).finally(() => {
    settled = true;
  });
  await new Promise(setImmediate);
  const id = opened.lastId();
  const event = (kind: string, more: object = {}) => opened.wallet.receive({ event: { id, kind, ...more } });
  return { ...opened, id, answer, events, event, settled: async () => {
    await new Promise(setImmediate);
    return settled;
  } };
}

// Whether the request settled by the time the queued work ran.
async function stateOf(answer: Promise<unknown>): Promise<string> {
  const state = answer.then(() => 'resolved', () => 'rejected');
  return Promise.race([state, new Promise<string>((done) => setTimeout(() => done('pending'), 20))]);
}

test('an event of a kind the page does not know leaves the request waiting for its result', async () => {
  const { wallet, lastId } = openWallet();
  const answer = wallet.provider.request('chat', {});
  await new Promise((done) => setTimeout(done, 0));
  wallet.receive({ event: { id: lastId(), kind: 'usage', tokens: 12 } });
  wallet.receive({ event: { id: lastId(), kind: 'result', result: { text: 'Hi!' } } });
  // Read through stateOf, so a request left waiting fails the test instead of hanging the run.
  assert.equal(await stateOf(answer), 'resolved');
  assert.deepEqual(await answer, { text: 'Hi!' });
});

test('a closed socket ends a request that got an event of a kind the page does not know', async () => {
  const { wallet, lastId } = openWallet();
  const answer = wallet.provider.request('chat', {});
  await new Promise((done) => setTimeout(done, 0));
  wallet.receive({ event: { id: lastId(), kind: 'usage', tokens: 12 } });
  wallet.disconnected();
  assert.equal(await stateOf(answer), 'rejected');
  await assert.rejects(answer, { code: 'wallet_stopped' });
});

test('a request whose app sent alive and then stopped fails 60 seconds after its last event', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { answer, event, settled, sent, id, closes } = await chatOnLiveSocket();
  event('alive');
  t.mock.timers.tick(30_000);
  event('alive');
  t.mock.timers.tick(59_999);
  assert.equal(await settled(), false);
  t.mock.timers.tick(1);
  await assert.rejects(answer, { status: 503, reason: 'interrupted', code: 'wallet_stopped' });
  assert.deepEqual(sent.at(-1), { cancel: id });
  // No event of any request came in that last window, so the socket closes for the next request to scan again.
  assert.equal(closes(), 1);
});

test('an app that sends alive every 15 seconds while it thinks for 3 minutes keeps the request', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { answer, event, settled, events } = await chatOnLiveSocket();
  event('alive');
  for (let second = 15; second <= 180; second += 15) {
    t.mock.timers.tick(15_000);
    event('alive');
  }
  assert.equal(await settled(), false);
  event('start', { providerName: 'Claude', model: 'claude-sonnet-4-5' });
  event('text', { delta: 'Piranesi.' });
  event('result', { result: { text: 'Piranesi.' } });
  assert.deepEqual(await answer, { text: 'Piranesi.' });
  // The site's listener receives the answer's events and none of the keepalives.
  assert.deepEqual(events.map((one) => (one as { kind: string }).kind), ['start', 'text']);
});

test('a page that wakes gives each request its whole window again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { wallet, answer, event, settled, closes } = await chatOnLiveSocket();
  t.mock.timers.tick(9_000);
  wallet.awake();
  t.mock.timers.tick(9_000);
  assert.equal(await settled(), false);
  event('alive');
  t.mock.timers.tick(50_000);
  wallet.awake();
  t.mock.timers.tick(59_999);
  assert.equal(await settled(), false);
  t.mock.timers.tick(1);
  await assert.rejects(answer, { code: 'wallet_stopped' });
  assert.equal(closes(), 1);
});

test('a request on a socket whose app declared no liveness waits in silence for its result', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { wallet, lastId } = openWallet();
  wallet.connected(false);
  const answer = wallet.provider.request('chat', {});
  await new Promise(setImmediate);
  t.mock.timers.tick(30 * 60_000);
  wallet.receive({ event: { id: lastId(), kind: 'result', result: { text: 'Hi!' } } });
  assert.deepEqual(await answer, { text: 'Hi!' });
});

// A wallet whose socket opens when the test says, as when the page reconnects to the app after Chrome froze the tab,
// and what reached the app. A closed socket takes nothing.
function reconnectingWallet(connected = false) {
  const state = { connected };
  const opening = Promise.withResolvers<boolean>();
  const sent: Record<string, unknown>[] = [];
  const wallet = new LocalWallet({
    open: () => (state.connected ? Promise.resolve(true) : opening.promise),
    send: (message) => {
      if (state.connected) {
        sent.push(message as Record<string, unknown>);
      }
      return state.connected;
    },
    close: () => undefined,
  });
  const opened = async (open: boolean) => {
    state.connected = open;
    opening.resolve(open);
    await new Promise(setImmediate);
  };
  const kinds = () => sent.map((message) => Object.keys(message)[0]);
  return { wallet, sent, state, opened, kinds };
}

const dictationId = (sent: Record<string, unknown>[]) => (sent[0].request as { id: string }).id;

test('a dictation\'s frames and end sent while the socket opens follow its request in order', async () => {
  const { wallet, sent, opened, kinds } = reconnectingWallet();
  const session = wallet.provider.dictate!({ language: 'en-US' }, () => undefined);
  session.sendFrame(Int16Array.of(1, -1));
  session.sendFrame(Int16Array.of(2, -2));
  const transcript = session.finish();
  await opened(true);
  assert.deepEqual(kinds(), ['request', 'frame', 'frame', 'finish']);
  const id = dictationId(sent);
  assert.deepEqual(sent.slice(1), [{ frame: id, pcm: 'AQD//w==' }, { frame: id, pcm: 'AgD+/w==' }, { finish: id }]);
  wallet.receive({ event: { id, kind: 'result', result: { text: 'hello' } } });
  assert.equal(await transcript, 'hello');
});

test('frames sent with the dictation on an open socket follow its request, and later frames go at once', async () => {
  const { wallet, sent, kinds } = reconnectingWallet(true);
  const session = wallet.provider.dictate!({ language: 'en-US' }, () => undefined);
  session.sendFrame(Int16Array.of(1, -1));
  await new Promise(setImmediate);
  session.sendFrame(Int16Array.of(2, -2));
  assert.deepEqual(kinds(), ['request', 'frame', 'frame']);
  assert.deepEqual(sent[2], { frame: dictationId(sent), pcm: 'AgD+/w==' });
});

test('a dictation whose socket fails to open drops its frames and end, and the next socket carries none', async () => {
  const { wallet, state, opened, kinds } = reconnectingWallet();
  const events: string[] = [];
  const session = wallet.provider.dictate!({ language: 'en-US' }, (event) => events.push(event.kind));
  session.sendFrame(Int16Array.of(1, -1));
  const failed = assert.rejects(session.finish(), { code: 'wallet_stopped' });
  await opened(false);
  await failed;
  assert.deepEqual(events, ['error']);
  state.connected = true;
  void wallet.provider.request('chat', {}).catch(() => undefined);
  await new Promise(setImmediate);
  assert.deepEqual(kinds(), ['request']);
});

test('a dictation stopped while the socket opens sends nothing once it opens', async () => {
  const { wallet, sent, opened } = reconnectingWallet();
  const controller = new AbortController();
  const session = wallet.provider.dictate!({ language: 'en-US' }, () => undefined, controller.signal);
  session.sendFrame(Int16Array.of(1, -1));
  controller.abort(new Error('stopped'));
  const failed = assert.rejects(session.finish(), /stopped/);
  await opened(true);
  await failed;
  assert.deepEqual(sent, []);
});
