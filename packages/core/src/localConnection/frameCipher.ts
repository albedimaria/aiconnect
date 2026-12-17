// The cryptography of the local connection between a page in an Android browser and the TensorPass app on the
// same phone, as LOCAL_CONNECTION.md of the app specifies it: the page's ECDH P-256 key pair, and two keys both
// sides derive from their shared secret with HKDF-SHA256 and the session id's bytes as salt. The AES-GCM key of
// 256 bits, with `tensorpass local connection v1` as info, seals the frames. The HMAC-SHA256 key, with
// `tensorpass local connection v2 hello` as info, signs the app's hello over the page's challenge and the port
// the app listens on. A frame is base64url of a 12 byte random IV followed by the AES-GCM ciphertext of the
// JSON object `{ seq, message }`. The page's ready frame proves the site's origin with HMAC-SHA256, under a secret
// that only a page loaded at that origin in the browser holds (originBinding.ts), of
// `tensorpass local connection v2 origin`, the session id's bytes and the app's public key for the socket.

const CURVE = { name: 'ECDH', namedCurve: 'P-256' } as const;
const FRAME_INFO = new TextEncoder().encode('tensorpass local connection v1');
const HELLO_INFO = new TextEncoder().encode('tensorpass local connection v2 hello');
const ORIGIN_INFO = new TextEncoder().encode('tensorpass local connection v2 origin');
const IV_BYTES = 12;
// AES-GCM's tag of 16 bytes ends every ciphertext.
const TAG_BYTES = 16;
// The raw uncompressed point of a P-256 public key: 0x04, then its two coordinates.
const POINT_BYTES = 65;
const BASE64URL = /^[A-Za-z0-9_-]*={0,2}$/;

export const SESSION_BYTES = 16;
// The page draws a challenge of 16 random bytes for each socket.
export const CHALLENGE_BYTES = 16;
// The app's one time code of a landing, and the secret of an origin binding, are 32 random bytes.
export const SECRET_BYTES = 32;

// The keys of one socket: `frame` seals the frames, `hello` signs the app's hello.
export interface ConnectionKeys {
  frame: CryptoKey;
  hello: CryptoKey;
}

// What one side sends in a frame: its number, from 1, and a message of the wallet's window protocol.
export interface Frame {
  seq: number;
  message: unknown;
}

// The page's key pair: the private key, which the page cannot read back, and the public key's raw point.
export interface PageKeys {
  privateKey: CryptoKey;
  publicKey: Uint8Array<ArrayBuffer>;
}

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/** Base64url without padding, as the session id, the keys and the frames travel. */
export function toBase64url(bytes: Uint8Array): string {
  return toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The bytes of base64url text, with or without its padding; throws on any other text. */
export function fromBase64url(text: string): Uint8Array<ArrayBuffer> {
  if (!BASE64URL.test(text)) {
    throw new Error('The text is not base64url');
  }
  const binary = atob(text.replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(length));
}

/** A private key the page can use and never read back. */
export function importPrivateKey(jwk: JsonWebKey): Promise<CryptoKey> {
  return crypto.subtle.importKey('jwk', jwk, CURVE, false, ['deriveBits']);
}

/**
 * A new key pair for a session. The private key is made extractable once, only to give its JWK to the tab's
 * storage, then taken back as a key the page can use and never read.
 */
export async function createPageKeys(): Promise<{ keys: PageKeys; privateJwk: JsonWebKey }> {
  const pair = await crypto.subtle.generateKey(CURVE, true, ['deriveBits']);
  const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  return { keys: { privateKey: await importPrivateKey(privateJwk), publicKey }, privateJwk };
}

/** The raw point of a public key in base64url, or null for anything that is not one. */
export function publicPointOf(text: unknown): Uint8Array<ArrayBuffer> | null {
  if (typeof text !== 'string') {
    return null;
  }
  try {
    const point = fromBase64url(text);
    return point.length === POINT_BYTES && point[0] === 0x04 ? point : null;
  } catch {
    return null;
  }
}

/** The keys both sides derive from the page's private key, the app's public key and the session id. */
export async function deriveConnectionKeys(
  privateKey: CryptoKey, appPoint: Uint8Array<ArrayBuffer>, sessionId: Uint8Array<ArrayBuffer>,
): Promise<ConnectionKeys> {
  const appKey = await crypto.subtle.importKey('raw', appPoint, CURVE, false, []);
  const secret = await crypto.subtle.deriveBits({ name: 'ECDH', public: appKey }, privateKey, 256);
  const hkdf = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  const params = (info: Uint8Array<ArrayBuffer>) => ({ name: 'HKDF', hash: 'SHA-256', salt: sessionId, info });
  const [frame, hello] = await Promise.all([
    crypto.subtle.deriveKey(params(FRAME_INFO), hkdf, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
    crypto.subtle.deriveKey(params(HELLO_INFO), hkdf, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false,
      ['sign', 'verify']),
  ]);
  return { frame, hello };
}

// What the hello's proof signs: the socket's challenge, then the app's port on two bytes, most significant first.
function helloSigned(challenge: Uint8Array<ArrayBuffer>, port: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(CHALLENGE_BYTES + 2);
  bytes.set(challenge);
  new DataView(bytes.buffer).setUint16(CHALLENGE_BYTES, port);
  return bytes;
}

/** The proof the app's hello carries for a socket's challenge on its port, as the tests play the app. */
export async function signHello(key: CryptoKey, challenge: Uint8Array<ArrayBuffer>, port: number): Promise<string> {
  return toBase64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, helloSigned(challenge, port))));
}

/**
 * Whether a hello's proof signs the socket's challenge and the port the page reached. Only a holder of the
 * session's keys can make it, and a proof made on another port, or for another socket, fails.
 */
export async function helloProven(
  key: CryptoKey, challenge: Uint8Array<ArrayBuffer>, port: number, proof: string,
): Promise<boolean> {
  try {
    return await crypto.subtle.verify('HMAC', key, fromBase64url(proof), helloSigned(challenge, port));
  } catch {
    return false;
  }
}

/**
 * The ready frame's proof that the page holds `secret`, a landing's code or its origin binding's secret, for this
 * session and the app's key of this socket, which the app draws for each socket, so a proof serves one socket.
 */
export async function originProof(
  secret: Uint8Array<ArrayBuffer>, sessionId: Uint8Array<ArrayBuffer>, appPoint: Uint8Array<ArrayBuffer>,
): Promise<string> {
  const key = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signed = new Uint8Array(ORIGIN_INFO.length + sessionId.length + appPoint.length);
  signed.set(ORIGIN_INFO);
  signed.set(sessionId, ORIGIN_INFO.length);
  signed.set(appPoint, ORIGIN_INFO.length + sessionId.length);
  return toBase64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, signed)));
}

/** A frame's text: a fresh IV unless one is given, as the tests give theirs. */
export async function sealFrame(
  key: CryptoKey, frame: Frame, iv: Uint8Array<ArrayBuffer> = randomBytes(IV_BYTES),
): Promise<string> {
  const plain = new TextEncoder().encode(JSON.stringify(frame));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain));
  const bytes = new Uint8Array(IV_BYTES + sealed.length);
  bytes.set(iv);
  bytes.set(sealed, IV_BYTES);
  return toBase64url(bytes);
}

/** The frame a text holds; throws when it is not base64url, fails to decrypt or holds no numbered message. */
export async function openFrame(key: CryptoKey, text: string): Promise<Frame> {
  const bytes = fromBase64url(text);
  if (bytes.length < IV_BYTES + TAG_BYTES) {
    throw new Error('The frame is too short');
  }
  const iv = bytes.slice(0, IV_BYTES);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, bytes.slice(IV_BYTES));
  const frame = JSON.parse(new TextDecoder().decode(plain)) as Partial<Frame> | null;
  if (!frame || !Number.isSafeInteger(frame.seq) || !('message' in frame)) {
    throw new Error('The frame holds no numbered message');
  }
  return { seq: frame.seq as number, message: frame.message };
}
