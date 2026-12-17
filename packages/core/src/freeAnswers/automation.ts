// Whether the page runs in a browser a program drives, in which case the SDK asks for no free answer. WebDriver, and
// Chrome started with its automation flag as Playwright and Puppeteer start it, set `navigator.webdriver`; headless
// Chrome names itself in its user agent and in its brands. A developer can remove this check from the open source SDK,
// so it only spares TensorPass's gateway the requests of the ordinary bots: the gateway limits the free answers on
// its side, where no page can change them.

interface Brand {
  brand: string;
}

/** Whether the browser says, or shows, that a program drives it. */
export function looksAutomated(nav: Navigator | undefined = globalThis.navigator): boolean {
  if (!nav) {
    return false;
  }
  if (nav.webdriver === true) {
    return true;
  }
  const brands = (nav as Navigator & { userAgentData?: { brands?: Brand[] } }).userAgentData?.brands ?? [];
  return /HeadlessChrome|PhantomJS|Electron\//.test(nav.userAgent ?? '')
    || brands.some(({ brand }) => /Headless/i.test(brand));
}

// The events a person's hand gives the page: a key, a paste, a drop, text typed or dictated, a tap or a click. The
// browser marks them trusted, and a script that only sets the field and calls the chat gives none.
const HAND_EVENTS = ['keydown', 'input', 'paste', 'drop', 'pointerdown'];

let handSeen = false;
let watching = false;

/**
 * Starts watching the page for a person's hand, once per page. Outside a browser, where no page takes events, the
 * watch counts as answered.
 */
export function watchHand(): void {
  if (watching) {
    return;
  }
  watching = true;
  const root = (globalThis as { document?: Document }).document;
  if (!root) {
    handSeen = true;
    return;
  }
  const seen = (event: Event) => {
    if (event.isTrusted) {
      handSeen = true;
      HAND_EVENTS.forEach((name) => root.removeEventListener(name, seen, true));
    }
  };
  HAND_EVENTS.forEach((name) => root.addEventListener(name, seen, { capture: true, passive: true }));
}

/** Whether a person typed, pasted, dropped, tapped or clicked on the page since it loaded. */
export const handSeenOnPage = (): boolean => handSeen;
