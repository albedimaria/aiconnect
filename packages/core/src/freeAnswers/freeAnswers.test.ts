import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { answeringState } from '../connectionState.ts';
import { refusalCodeOf } from '../failures.ts';
import type { KeyValueStorage } from '../webAccounts/webAccountStore.ts';
import { looksAutomated } from './automation.ts';
import { FINGERPRINT_HEADER, FREE_ANSWERS_KEY, FreeAnswers } from './freeAnswers.ts';
import { solveProof } from './proofOfWork.ts';

const GATEWAY = 'https://plan.tensorpass.app';
const SITE_KEY = 'tpk_aaaaaaaaaaaaaaaaaaaaaaaa';
const NUMBER = 1234;

function mapStorage(): KeyValueStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

function challengeOf(number: number, maxNumber = 5000) {
  const salt = `abc?expires=9999999999&b=visitor`;
  return { algorithm: 'SHA-256', salt, challenge: sha256(`${salt}${number}`), maxNumber, signature: 'signed' };
}

interface Played {
  left: number;
  calls: { path: string; headers: Headers; body: unknown }[];
  // Refuses each pass the gateway gave once, as after a restart of the gateway.
  passEnded?: boolean;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(
  JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const streamed = (text: string, left: number) => new Response(
  `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
  { headers: { 'content-type': 'text/event-stream', 'x-tensorpass-free-left': String(left) } });

const used = () => json(429, { error: { code: 'plan_free_used', message: 'used' } }, { 'retry-after': '7200' });

// TensorPass's gateway as the page reaches it: the proof, the pass, and `left` answers.
function gateway(played: Played) {
  let passes = 0;
  return async (input: string, init: RequestInit): Promise<Response> => {
    const path = new URL(input).pathname;
    const body = init.body ? JSON.parse(String(init.body)) : null;
    played.calls.push({ path, headers: new Headers(init.headers), body });
    if (path === '/_plan/free/challenge') {
      return played.left > 0 ? json(200, { ...challengeOf(NUMBER), left: played.left }) : used();
    }
    if (path === '/_plan/free/pass') {
      passes += 1;
      return body.solution.number === NUMBER
        ? json(200, { pass: `tpf_${passes}`, expiresAt: Date.now() + 900_000, left: played.left })
        : json(401, { error: { code: 'plan_free_pass_required' } });
    }
    if (played.passEnded) {
      played.passEnded = false;
      return json(401, { error: { code: 'plan_free_pass_required' } });
    }
    if (played.left <= 0) {
      return used();
    }
    played.left -= 1;
    return streamed('Try Piranesi.', played.left);
  };
}

function freeAnswers(played: Played, storage = mapStorage()) {
  let changes = 0;
  const free = new FreeAnswers({ gateway: GATEWAY, siteKey: SITE_KEY, onChange: () => void (changes += 1),
    fetch: gateway(played), storage });
  return { free, storage, changes: () => changes };
}

const question = { messages: [{ role: 'user' as const, content: 'A calm book' }] };

test('the proof of work finds the number, and finds none past maxNumber', async () => {
  const found = await solveProof(challengeOf(777));
  assert.equal(found?.number, 777);
  assert.equal(await solveProof(challengeOf(777, 500)), null);
  const stopped = new AbortController();
  stopped.abort();
  assert.equal(await solveProof(challengeOf(777), stopped.signal), null);
});

test('a browser that says a program drives it is read as automated', () => {
  const nav = (fields: Record<string, unknown>) => ({ userAgent: 'Mozilla/5.0 Chrome/143', ...fields }) as Navigator;
  assert.equal(looksAutomated(nav({})), false);
  assert.equal(looksAutomated(nav({ webdriver: true })), true);
  assert.equal(looksAutomated(nav({ userAgent: 'Mozilla/5.0 HeadlessChrome/143' })), true);
  assert.equal(looksAutomated(nav({ userAgentData: { brands: [{ brand: 'HeadlessChrome' }] } })), true);
});

test('the free answers solve the proof once, answer with the pass and the fingerprint, and follow the count',
  async () => {
    const played: Played = { left: 3, calls: [] };
    const { free } = freeAnswers(played);
    const state = free.state();
    assert.equal(state?.left, null);
    assert.ok(state?.session);

    const answer = await state.session.chat(question);
    assert.equal(answer.message.content, 'Try Piranesi.');
    assert.deepEqual(played.calls.map((call) => call.path),
      ['/_plan/free/challenge', '/_plan/free/pass', '/_plan/free/chat']);
    const chat = played.calls[2];
    assert.equal(chat.headers.get('authorization'), 'Bearer tpf_1');
    assert.match(chat.headers.get(FINGERPRINT_HEADER) ?? '', /^[A-Za-z0-9_-]{43}$/);
    assert.equal(played.calls[0].headers.get('authorization'), null);
    assert.deepEqual(played.calls[0].body, { siteKey: SITE_KEY, fp: chat.headers.get(FINGERPRINT_HEADER) });
    assert.equal((chat.body as { model: string }).model, 'free');
    assert.equal(free.state()?.left, 2);

    await state.session.chat(question);
    assert.equal(played.calls.filter((call) => call.path === '/_plan/free/pass').length, 1);
    assert.equal(free.state()?.left, 1);
  });

test('the last answer ends the free answers, and a page opened later knows it without asking', async () => {
  const played: Played = { left: 1, calls: [] };
  const { free, storage } = freeAnswers(played);
  await free.state()!.session!.chat(question);
  assert.deepEqual(free.state(), { left: 0, ended: 'free_used' });
  assert.equal(answeringState({ status: 'noWallet', free: free.state() }), null);

  const later = freeAnswers({ left: 3, calls: [] }, storage);
  assert.deepEqual(later.free.state(), { left: 0, ended: 'free_used' });
});

test('a refusal of the gateway ends the free answers with its code until its retry-after', async () => {
  const played: Played = { left: 0, calls: [] };
  const storage = mapStorage();
  const { free } = freeAnswers(played, storage);
  await assert.rejects(free.state()!.session!.chat(question), { code: 'free_used' });
  assert.deepEqual(free.state(), { left: 0, ended: 'free_used' });
  const kept = JSON.parse(storage.getItem(FREE_ANSWERS_KEY)!) as { until: number };
  assert.ok(Math.abs(kept.until - (Date.now() + 7_200_000)) < 5_000);

  storage.setItem(FREE_ANSWERS_KEY, JSON.stringify({ ...kept, siteKey: SITE_KEY, until: Date.now() - 1 }));
  assert.equal(free.state()?.left, null);
  assert.ok(free.state()?.session);
});

test('a pass the gateway no longer takes is replaced once', async () => {
  const played: Played = { left: 3, calls: [] };
  const { free } = freeAnswers(played);
  const { session } = free.state()!;
  await session!.chat(question);
  played.passEnded = true;
  await session!.chat(question);
  const chats = played.calls.filter((call) => call.path === '/_plan/free/chat');
  assert.deepEqual(chats.map((call) => call.headers.get('authorization')),
    ['Bearer tpf_1', 'Bearer tpf_1', 'Bearer tpf_2']);
});

test('the gateway codes of the free answers read as the free failures', () => {
  assert.equal(refusalCodeOf(429, 'plan_free_used'), 'free_used');
  assert.equal(refusalCodeOf(429, 'plan_free_busy'), 'free_busy');
  assert.equal(refusalCodeOf(403, 'plan_free_refused'), 'free_refused');
  assert.equal(refusalCodeOf(401, 'plan_free_pass_required'), 'free_refused');
  assert.equal(refusalCodeOf(402, 'plan_free_week_used'), 'free_week_used');
});

test('the free answers answer the page only without a wallet or an account', () => {
  const { free } = freeAnswers({ left: 3, calls: [] });
  const answering = answeringState({ status: 'noWallet', free: free.state() });
  assert.equal(answering?.providerName, 'TensorPass');
  assert.deepEqual(answering?.reads, { image: false, pdf: false });
  assert.equal(answeringState({ status: 'noWallet' }), null);
  assert.equal(answeringState({ status: 'disconnected' }), null);
});
