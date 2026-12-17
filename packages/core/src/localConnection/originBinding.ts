// The site's origin binding with the TensorPass app on Android: an id of 16 random bytes and a secret of 32 that a
// page of the site keeps in the site's `localStorage`, which only pages loaded at the site's origin in this browser
// read. Another app on the phone can hand the app a session with any page address, so the app takes a session's
// socket only once the page proves the origin in its ready frame (LOCAL_CONNECTION.md of the app):
//
// 1. A page that holds a binding the app knows proves its secret, and the hand over named its id.
// 2. A page without one proves the landing's one time code, which the app opened in the browser at the page's
//    address (landing.ts), and gives the app its binding, which the app keeps for the origin.
//
// So the app asks the browser for the code once for each site in each browser, and a binding lasts as long as the
// site's storage does. The page makes its binding at its first hand over, so the hand over always names one and the
// ready frame always proves one: a binding the app does not keep yet gets the landing, whose code the page proves.
// An app that checks the proof says so in its hello with `originProof: 1`, the version of this proof.

import { fromBase64url, originProof, randomBytes, SECRET_BYTES, SESSION_BYTES, toBase64url } from './frameCipher.ts';
import type { LocalSession } from './localSession.ts';

const BINDING_KEY = 'tensorpass.localConnection.binding';
// The version of the origin proof an app declares in its hello.
export const ORIGIN_PROOF_VERSION = 1;

export interface OriginBinding {
  id: string;
  secret: Uint8Array<ArrayBuffer>;
}

// The page's first sealed frame: ready, with the proof of the origin, and the binding when it proves a code.
export interface ReadyFrame {
  ready: true;
  binding?: string;
  proof?: string;
  secret?: string;
}

/** The binding as JSON, or null for anything else. */
function bindingOf(text: string | null): OriginBinding | null {
  try {
    const stored = JSON.parse(text ?? 'null') as { id?: unknown; secret?: unknown } | null;
    if (typeof stored?.id !== 'string' || typeof stored.secret !== 'string') {
      return null;
    }
    const secret = fromBase64url(stored.secret);
    const valid = fromBase64url(stored.id).length === SESSION_BYTES && secret.length === SECRET_BYTES;
    return valid ? { id: stored.id, secret } : null;
  } catch {
    return null;
  }
}

/** The site's binding in the site's storage, injected so the tests give their own; null storage holds none. */
export class BindingStore {
  private readonly storage: Storage | null;

  constructor(storage: Storage | null) {
    this.storage = storage;
  }

  private load(): OriginBinding | null {
    return bindingOf(this.storage?.getItem(BINDING_KEY) ?? null);
  }

  /** The binding the site holds, or a new one, kept before the page gives it to the app. */
  loadOrCreate(): OriginBinding {
    const held = this.load();
    if (held) {
      return held;
    }
    const binding = { id: toBase64url(randomBytes(SESSION_BYTES)), secret: randomBytes(SECRET_BYTES) };
    this.storage?.setItem(BINDING_KEY, JSON.stringify({ id: binding.id, secret: toBase64url(binding.secret) }));
    return binding;
  }

  /**
   * The ready frame of a socket whose app holds `appPoint`: with a landing's code, its proof and the binding the
   * app is to keep, and otherwise the proof of the site's binding, which the app takes when it keeps that binding.
   */
  async readyFrame(session: LocalSession, appPoint: Uint8Array<ArrayBuffer>): Promise<ReadyFrame> {
    const binding = this.loadOrCreate();
    if (session.code) {
      const proof = await originProof(session.code, session.idBytes, appPoint);
      return { ready: true, binding: binding.id, proof, secret: toBase64url(binding.secret) };
    }
    return { ready: true, binding: binding.id, proof: await originProof(binding.secret, session.idBytes, appPoint) };
  }
}
