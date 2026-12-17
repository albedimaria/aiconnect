// The landing of a hand over: the site's home page, which the TensorPass app opens in the browser with the session's
// id and a one time code in its fragment, `#tensorpass-bind=<session id>.<code>`, when the page has no origin binding
// the app knows (localSession.ts). The browser gives that fragment only to a page loaded at the site's origin, and
// leaves it out of its request to the site's server. The app lands on the home page alone, since a server's
// redirect carries the fragment to its target, and the path and query of the handed over address, which any app
// can write, could name a redirect off the site. The page takes the code at once and drops the fragment, so the
// code stays in neither the address bar nor the tab's history.

import { fromBase64url, SECRET_BYTES, SESSION_BYTES } from './frameCipher.ts';

const LANDING_PREFIX = '#tensorpass-bind=';

export interface Landing {
  session: string;
  code: Uint8Array<ArrayBuffer>;
}

// The page's address as the landing sets and reads it, injected so the tests give their own.
export interface PageAddress {
  readonly href: string;
  replace(address: string): void;
}

/** The landing an address holds, or null when its fragment holds none or a malformed one. */
export function landingOf(address: string): Landing | null {
  const hash = URL.parse(address)?.hash ?? '';
  if (!hash.startsWith(LANDING_PREFIX)) {
    return null;
  }
  const [session, code, ...rest] = hash.slice(LANDING_PREFIX.length).split('.');
  try {
    const bytes = fromBase64url(code ?? '');
    const valid = rest.length === 0 && fromBase64url(session).length === SESSION_BYTES && bytes.length === SECRET_BYTES;
    return valid ? { session, code: bytes } : null;
  } catch {
    return null;
  }
}

/** The address without its fragment. */
export function withoutFragment(address: string): string {
  const url = new URL(address);
  url.hash = '';
  return url.href;
}
