// The tab's session with the TensorPass app on Android, and the intent address that hands it over. The page
// makes a session id of 16 random bytes and an ECDH P-256 key pair, keeps them in `sessionStorage` for the tab
// as the protocol asks, and opens the app with the page's address, the id, its public key and the id of the
// site's origin binding, which the page makes at its first hand over (originBinding.ts). A page that reloads takes
// the session back from the tab's storage and connects again while the app keeps it.
// Another app on the phone can send the app the same intent with a key of its own, so the app trusts the session
// only once a page proves the site's origin. A page without a binding the app knows gets a one time code through
// the browser: the app opens the site's home page with `#tensorpass-bind=<session id>.<code>`, which only a page
// loaded at that origin in the browser reads (landing.ts). That page is a Custom Tab over the app or another tab,
// so the hand over also leaves the session in the site's `localStorage` for 5 minutes, where the landing page
// takes it with the code.
// Storage holds strings only, so the private key goes there as its JWK; the page itself uses it as a key it
// cannot read back (see frameCipher.ts).

import { createPageKeys, fromBase64url, importPrivateKey, publicPointOf, randomBytes, SECRET_BYTES, SESSION_BYTES,
  toBase64url } from './frameCipher.ts';
import type { Landing } from './landing.ts';

const STORAGE_KEY = 'tensorpass.localConnection';
const HANDED_KEY = 'tensorpass.localConnection.handed';
const APP_PACKAGE = 'app.tensorpass.aiwallet';
// The app ends a session no page connects to for 5 minutes, after its hand over or after its socket closed.
export const SESSION_LIFETIME_MS = 5 * 60_000;

export interface LocalSession {
  // The id in base64url, as the address and the socket's query carry it, and its bytes, the HKDF salt.
  id: string;
  idBytes: Uint8Array<ArrayBuffer>;
  // The page's public key in base64url, its raw uncompressed point.
  publicKey: string;
  privateKey: CryptoKey;
  // The one time code of the landing that brought the session to this tab, until the app took it.
  code: Uint8Array<ArrayBuffer> | null;
}

interface StoredSession {
  id: string;
  key: string;
  jwk: JsonWebKey;
  // When the app last showed it kept the session: its hand over, or the last time a socket was open.
  alive: number;
  code?: string;
}

/**
 * The address that opens the TensorPass app with this tab's session and the id of the site's origin binding, or
 * Google Play when the app is missing.
 */
export function handOverAddress(
  pageUrl: string, session: Pick<LocalSession, 'id' | 'publicKey'>, binding: string,
): string {
  const query = `url=${encodeURIComponent(pageUrl)}&session=${session.id}&key=${session.publicKey}&binding=${binding}`;
  return `intent://tensorpass.app/open?${query}#Intent;scheme=https;package=${APP_PACKAGE};end`;
}

function isStored(stored: Partial<StoredSession> | null): stored is StoredSession {
  const code = stored?.code === undefined
    || (typeof stored.code === 'string' && fromBase64url(stored.code).length === SECRET_BYTES);
  return typeof stored?.id === 'string' && fromBase64url(stored.id).length === SESSION_BYTES
    && publicPointOf(stored.key) !== null && typeof stored.jwk === 'object' && typeof stored.alive === 'number'
    && code;
}

/** The session stored as JSON, or null for anything else. */
function storedOf(text: string | null): StoredSession | null {
  if (!text) {
    return null;
  }
  try {
    const stored = JSON.parse(text) as Partial<StoredSession> | null;
    return isStored(stored) ? stored : null;
  } catch {
    return null;
  }
}

/** The sessions handed over less than a session's lifetime ago, by id, each one valid. */
function handedOf(text: string | null, now: number): Record<string, StoredSession> {
  try {
    const all = Object.values(JSON.parse(text ?? '{}') as Record<string, Partial<StoredSession> | null>);
    const valid = all.filter((handed): handed is StoredSession => isStored(handed)
      && now - handed.alive <= SESSION_LIFETIME_MS);
    return Object.fromEntries(valid.map((handed) => [handed.id, handed]));
  } catch {
    return {};
  }
}

/**
 * The tab's session in its storage, and the sessions handed over in the site's storage, injected so the tests give
 * their own. A browser that blocks the site's storage gives none, and its tab hands over sessions no landing takes.
 */
export class SessionStore {
  private readonly storage: Storage;
  private readonly siteStorage: Storage | null;

  constructor(storage: Storage, siteStorage: Storage | null) {
    this.storage = storage;
    this.siteStorage = siteStorage;
  }

  /** The session this tab holds, or null; a stored session that cannot be read is forgotten. */
  async load(): Promise<LocalSession | null> {
    const text = this.storage.getItem(STORAGE_KEY);
    if (!text) {
      return null;
    }
    const stored = storedOf(text);
    if (!stored) {
      this.forget();
      return null;
    }
    try {
      const privateKey = await importPrivateKey(stored.jwk);
      const code = stored.code ? fromBase64url(stored.code) : null;
      return { id: stored.id, idBytes: fromBase64url(stored.id), publicKey: stored.key, privateKey, code };
    } catch {
      this.forget();
      return null;
    }
  }

  /** A new session for a hand over, in place of any session the tab held. */
  async create(now: number): Promise<LocalSession> {
    const idBytes = randomBytes(SESSION_BYTES);
    const { keys, privateJwk } = await createPageKeys();
    const session: LocalSession = {
      id: toBase64url(idBytes), idBytes, publicKey: toBase64url(keys.publicKey), privateKey: keys.privateKey,
      code: null,
    };
    const stored: StoredSession = { id: session.id, key: session.publicKey, jwk: privateJwk, alive: now };
    this.storage.setItem(STORAGE_KEY, JSON.stringify(stored));
    this.writeHanded(now, (handed) => ({ ...handed, [session.id]: stored }));
    return session;
  }

  /** Takes the session a landing names into this tab, with the landing's code, and says whether the site held it. */
  adopt(landing: Landing, now: number): boolean {
    const handed = this.siteStorage ? handedOf(this.siteStorage.getItem(HANDED_KEY), now)[landing.session] : null;
    if (!handed) {
      return false;
    }
    this.forgetHanded(handed.id, now);
    this.storage.setItem(STORAGE_KEY, JSON.stringify({ ...handed, alive: now, code: toBase64url(landing.code) }));
    return true;
  }

  /**
   * The app took the session: a landing's code is spent, the session goes on with the site's origin binding, and
   * the copy the hand over left for a landing goes.
   */
  connected(now: number): void {
    const stored = storedOf(this.storage.getItem(STORAGE_KEY));
    if (!stored) {
      return;
    }
    this.storage.setItem(STORAGE_KEY, JSON.stringify({ ...stored, alive: now, code: undefined }));
    this.forgetHanded(stored.id, now);
  }

  markAlive(now: number): void {
    const stored = storedOf(this.storage.getItem(STORAGE_KEY));
    if (stored) {
      this.storage.setItem(STORAGE_KEY, JSON.stringify({ ...stored, alive: now }));
    }
  }

  /** Forgets a session the app no longer keeps: no app answered, and it showed no life for the session's span. */
  forgetEnded(now: number): void {
    const stored = storedOf(this.storage.getItem(STORAGE_KEY));
    if (stored && now - stored.alive > SESSION_LIFETIME_MS) {
      this.forget();
    }
  }

  private forget(): void {
    this.storage.removeItem(STORAGE_KEY);
  }

  private forgetHanded(id: string, now: number): void {
    this.writeHanded(now, (all) => {
      const left = { ...all };
      delete left[id];
      return left;
    });
  }

  // Rewrites the sessions handed over, those past their lifetime left out.
  private writeHanded(now: number, change: (handed: Record<string, StoredSession>) => Record<string, StoredSession>):
  void {
    if (!this.siteStorage) {
      return;
    }
    const handed = change(handedOf(this.siteStorage.getItem(HANDED_KEY), now));
    if (Object.keys(handed).length === 0) {
      this.siteStorage.removeItem(HANDED_KEY);
    } else {
      this.siteStorage.setItem(HANDED_KEY, JSON.stringify(handed));
    }
  }
}
