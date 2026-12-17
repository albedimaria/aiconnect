// The browser's close request for a layer that covers the page: Back on an Android phone, and Escape on a
// computer. A layer that covers the screen looks like a screen of its own, so the visitor expects Back to
// close it; without a watcher, Back leaves the page and the conversation is lost. The layer holds a
// CloseWatcher (https://html.spec.whatwg.org/multipage/interaction.html#the-closewatcher-interface) while
// it is open, and the browser sends the request to the watcher made last, so a lightbox over a module
// closes first, the dictation bar's watcher cancels the dictation before the module closes, and the connect
// window, a <dialog> with a watcher of its own, closes before all of them.
// The module's watcher takes Escape too, so a site's own <dialog> opened over the module closes first and
// alone. The browser sends no close request for a cancelled Escape, so the module cancels an input method's
// Escape (inputMethod.ts), and the lightbox and the dictation bar cancel the Escape they answer themselves: one
// press never closes two layers.
// A browser without CloseWatcher, as Safari, sends no request: Back leaves the page there as before, and the
// module answers Escape with a keydown listener.

import { useEffect, useRef } from 'react';

// The part of CloseWatcher the watch uses. TypeScript's DOM library does not declare the interface yet.
export interface CloseRequestWatcher {
  onclose: (() => void) | null;
  destroy: () => void;
}

export type CloseWatcherMaker = new () => CloseRequestWatcher;

// The browser's CloseWatcher, or undefined where it has none or on the server.
function browserWatcher(): CloseWatcherMaker | undefined {
  return (globalThis as { CloseWatcher?: CloseWatcherMaker }).CloseWatcher;
}

// Whether the browser sends close requests to a CloseWatcher. Safari does not.
export function hasCloseWatcher(): boolean {
  return browserWatcher() !== undefined;
}

/**
 * Calls `onClose` on the browser's next close request and returns the release, which takes the watcher
 * away. The browser destroys a watcher once it has closed, so one watch answers one request. `Maker` is
 * injected so the tests play the browser.
 */
export function watchCloseRequest(Maker: CloseWatcherMaker | undefined, onClose: () => void): () => void {
  if (!Maker) {
    return () => undefined;
  }
  const watcher = new Maker();
  watcher.onclose = onClose;
  return () => watcher.destroy();
}

// Watches the close request while `active`. The watcher is made once per opening and reads the latest
// `onClose`, since a watcher made again on a render would move above a layer opened after it.
export function useCloseRequest(active: boolean, onClose: () => void) {
  const latest = useRef(onClose);
  useEffect(() => {
    latest.current = onClose;
  }, [onClose]);
  useEffect(() => {
    if (!active) {
      return undefined;
    }
    return watchCloseRequest(browserWatcher(), () => latest.current());
  }, [active]);
}
