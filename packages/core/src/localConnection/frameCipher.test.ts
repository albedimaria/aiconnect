import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createPageKeys, deriveConnectionKeys, fromBase64url, helloProven, importPrivateKey, openFrame, originProof,
  publicPointOf, sealFrame, signHello, toBase64url,
} from './frameCipher.ts';

// Vectors computed apart from the SDK with node:crypto (createECDH, hkdfSync, createCipheriv): the page's and
// the app's private keys are SHA-256 of a label, the session id the first 16 bytes of another, the IV 0 to 11.
// PROOF is HMAC-SHA256, under the hello key HKDF gives with `tensorpass local connection v2 hello` as info, of the
// challenge, the bytes 16 to 31, followed by the port 47761 on two bytes. ORIGIN_PROOF is HMAC-SHA256, under the
// secret of the bytes 32 to 63, of `tensorpass local connection v2 origin`, the session id's bytes and the app's
// point.
const PAGE_JWK: JsonWebKey = {
  kty: 'EC', crv: 'P-256',
  d: 'KXfJRAPvARk0xo91EzUE9IVi_MD4ejin9k7zVLXBsmQ',
  x: 'sHThHZxeYpRMZxHEOfHDn6L5SdbxQTstnOHT2x9RYT8',
  y: 'JTs_UOm3TcPWTFhmfT2BIassTwEaw1BIvnNvP3rs850',
};
const APP_JWK: JsonWebKey = {
  kty: 'EC', crv: 'P-256',
  d: 'm4ObAlVRcItf2wY6i_w5dML3kLpv5pVHVDTYxgnqIhY',
  x: '2rwocUdOcMXRnuWk7ODHnqP6XwBAcVjzWtHstfqVteY',
  y: 'EpDnRG8znYUtDCkxH9Ac7FEH3qv35ySSWWcjHZ3VTSE',
};
const PAGE_POINT = 'BLB04R2cXmKUTGcRxDnxw5-i-UnW8UE7LZzh09sfUWE_'
  + 'JTs_UOm3TcPWTFhmfT2BIassTwEaw1BIvnNvP3rs850';
const APP_POINT = 'BNq8KHFHTnDF0Z7lpOzgx56j-l8AQHFY81rR7LX6lbXm'
  + 'EpDnRG8znYUtDCkxH9Ac7FEH3qv35ySSWWcjHZ3VTSE';
const SESSION = 'VNhhrDurK0Ze3cG8M045RQ';
const IV = Uint8Array.from({ length: 12 }, (_, index) => index);
const STATUS = { request: { id: 'r1', method: 'status' } };
const FRAME_1 = 'AAECAwQFBgcICQoLFQBjZ-5416XiJKOJ1OXn8X6da05cKrA1-ojiVbyeydQQjrFraL3SES0ybszz69mkVNpOskVf3j'
  + 'Glt1orVKEJdF6a_hywpOcH9jLBwOE';
const FRAME_2 = 'AAECAwQFBgcICQoLFQBjZ-5416biJKOJ1OXn8X6da05cPaMh4ZmzG-WG25Jb0LEje-3PEWp5bc2luZSyE5MZrUUchmak8'
  + 'FQjRUYkOOXGn0oT-GJqAjIM4m2BU2srGvErMcajsHI3qI4DcRCsyVMAscYm';

const CHALLENGE = fromBase64url('EBESExQVFhcYGRobHB0eHw');
const PORT = 47761;
const PROOF = 'ePSardcM1tKuxW3sD01UJTlQH2-OEMD4HAw1fFpZ5Lo';
const ORIGIN_SECRET = fromBase64url('ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8');
const ORIGIN_PROOF = '31iXtm9IMK2D_rhLCumrUJ3TTf1HmDCqHRHgy1AHdzg';

const pageKeys = async () => deriveConnectionKeys(
  await importPrivateKey(PAGE_JWK), fromBase64url(APP_POINT), fromBase64url(SESSION),
);
const pageKey = async () => (await pageKeys()).frame;
const appKeys = async () => deriveConnectionKeys(
  await importPrivateKey(APP_JWK), fromBase64url(PAGE_POINT), fromBase64url(SESSION),
);

test('the page derives the vectors\' key and seals the vectors\' frames byte for byte', async () => {
  const key = await pageKey();
  assert.equal(await sealFrame(key, { seq: 1, message: STATUS }, IV), FRAME_1);
  const result = { event: { id: 'r1', kind: 'result', result: { connected: false } } };
  assert.equal(await sealFrame(key, { seq: 2, message: result }, IV), FRAME_2);
});

test('the app\'s side derives the same key from its own private key and the page\'s point', async () => {
  assert.deepEqual(await openFrame((await appKeys()).frame, FRAME_1), { seq: 1, message: STATUS });
});

test('the app signs the vectors\' hello proof byte for byte, and the page checks it', async () => {
  assert.equal(await signHello((await appKeys()).hello, CHALLENGE, PORT), PROOF);
  assert.equal(await helloProven((await pageKeys()).hello, CHALLENGE, PORT, PROOF), true);
});

test('a hello proof made for another port, another challenge or another session does not prove the hello', async () => {
  const { hello } = await pageKeys();
  assert.equal(await helloProven(hello, CHALLENGE, PORT - 1, PROOF), false);
  assert.equal(await helloProven(hello, CHALLENGE.map((byte) => byte ^ 1), PORT, PROOF), false);
  const otherSession = await deriveConnectionKeys(
    await importPrivateKey(PAGE_JWK), fromBase64url(APP_POINT), fromBase64url('AAAAAAAAAAAAAAAAAAAAAA'),
  );
  assert.equal(await helloProven(otherSession.hello, CHALLENGE, PORT, PROOF), false);
  assert.equal(await helloProven(hello, CHALLENGE, PORT, 'not base64url!'), false);
});

test('a tampered frame, a frame under another key or a cut frame does not open', async () => {
  const key = await pageKey();
  const bytes = fromBase64url(FRAME_1);
  bytes[20] ^= 0x01;
  await assert.rejects(openFrame(key, toBase64url(bytes)));
  const otherSession = await deriveConnectionKeys(
    await importPrivateKey(PAGE_JWK), fromBase64url(APP_POINT), fromBase64url('AAAAAAAAAAAAAAAAAAAAAA'),
  );
  await assert.rejects(openFrame(otherSession.frame, FRAME_1));
  await assert.rejects(openFrame(key, FRAME_1.slice(0, 30)));
  await assert.rejects(openFrame(key, `${FRAME_1}!`));
});

test('a frame without a numbered message does not open', async () => {
  const key = await pageKey();
  const unnumbered = await sealFrame(key, { seq: 'one' as unknown as number, message: STATUS });
  await assert.rejects(openFrame(key, unnumbered));
});

test('a new key pair gives a raw uncompressed point and a private key the page cannot read back', async () => {
  const { keys, privateJwk } = await createPageKeys();
  assert.equal(keys.publicKey.length, 65);
  assert.equal(keys.publicKey[0], 0x04);
  assert.equal(keys.privateKey.extractable, false);
  assert.equal(privateJwk.kty, 'EC');
  assert.ok(publicPointOf(toBase64url(keys.publicKey)));
  assert.equal(publicPointOf(SESSION), null);
  assert.equal(publicPointOf(42), null);
  assert.equal(fromBase64url(`${SESSION}==`).length, 16);
});

test('the page proves the vectors\' origin byte for byte, for its session and the app\'s key alone', async () => {
  const [session, app] = [fromBase64url(SESSION), fromBase64url(APP_POINT)];
  assert.equal(await originProof(ORIGIN_SECRET, session, app), ORIGIN_PROOF);
  assert.notEqual(await originProof(ORIGIN_SECRET, session, fromBase64url(PAGE_POINT)), ORIGIN_PROOF);
  assert.notEqual(await originProof(ORIGIN_SECRET, fromBase64url('AAAAAAAAAAAAAAAAAAAAAA'), app), ORIGIN_PROOF);
});
