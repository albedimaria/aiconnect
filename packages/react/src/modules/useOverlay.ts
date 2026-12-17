// How a module that floats over the page opens and closes: the open state, kept by the site or by
// the module; Escape to close, which the connect window takes first while it is open; the page held
// behind the module while it covers the screen (pageLock.ts), where the browser's close watcher takes Back on a
// phone and Escape (closeRequest.ts); focus moved into the module on open and back to the module's button on close.
// useFocusTrap.ts keeps the focus inside the full page mode while it is open. A module keeps whether it is open beside
// its conversation, and opens again on the next page where it leaves that page usable.

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { useAiConnect } from '../AiConnectProvider.tsx';
import { hasCloseWatcher, useCloseRequest } from './closeRequest.ts';
import { escapeOwnedElsewhere } from './escapeOwner.ts';
import { COVERS_SCREEN, pointsByTouch, useMediaQuery } from './mediaQuery.ts';
import { isImeKey } from './inputMethod.ts';
import { useCoveringLayer } from './pageLock.ts';
import { keepOpen, reopens } from '../savedConversation.ts';
import type { AiOverlayProps } from './types.ts';

// When a module covers the screen: the full page mode always, the panel and the popup on a phone, where
// forms.css gives them the whole screen. On a wider screen the page beside them stays usable.
export type OverlayCover = 'always' | 'phone';

export interface OverlayRefs {
  layerRef: RefObject<HTMLElement | null>;
  fieldRef: RefObject<HTMLTextAreaElement | null>;
  launcherRef: RefObject<HTMLButtonElement | null>;
}

// The key a module keeps its conversation under, or null for none, and whether this page took it back.
export interface KeptOpen {
  key: string | null;
  restored: boolean;
}

function useOpenState({ open, defaultOpen = false, onOpenChange }: AiOverlayProps, key: string | null) {
  const [own, setOwn] = useState(defaultOpen);
  // `restored` marks the opening of a module the visitor left open on the page before, which the visitor did not ask
  // for on this page.
  const setOpen = useCallback((next: boolean, restored = false) => {
    setOwn(next);
    onOpenChange?.(next, { restored });
    if (key) {
      keepOpen(key, next);
    }
  }, [onOpenChange, key]);
  return [open ?? own, setOpen] as const;
}

// Opens the module again once the page took back a conversation the visitor left open, where the module leaves
// the page usable. The panel and the popup on a phone, and the full page mode anywhere, would cover the page the
// visitor just opened, so they stay closed there, the conversation kept for when the visitor opens them. It
// happens once: a rotation later leaves the module as the visitor has it.
function useReopen({ key, restored }: KeptOpen, covers: boolean,
  setOpen: (open: boolean, restored: boolean) => void) {
  const done = useRef(false);
  useEffect(() => {
    if (!restored || done.current) {
      return;
    }
    done.current = true;
    if (key && reopens(key, covers)) {
      setOpen(true, true);
    }
  }, [restored, key, covers, setOpen]);
}

// `watched` is true while the module holds the browser's close watcher (closeRequest.ts). The watcher then takes a
// plain Escape as its close request, in the browser's own order of layers, so a site's <dialog> opened over the
// module closes first and alone. The listener only cancels an input method's Escape there, which drops the word
// being written in the question box, so the browser sends the watcher no request for it. Without a watcher the
// listener closes the module on a plain Escape that no other layer took (escapeOwner.ts), so a site's <dialog> over
// the panel on a computer closes alone there too.
function useEscape(open: boolean, close: () => void, watched: boolean, layerRef: RefObject<HTMLElement | null>) {
  const { isPickerOpen } = useAiConnect();
  useEffect(() => {
    if (!open || isPickerOpen) {
      return undefined;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') {
        return;
      }
      // An input method's Escape drops the word being written in the question box.
      if (isImeKey(event)) {
        event.preventDefault();
      } else if (!watched && !escapeOwnedElsewhere(event, layerRef.current)) {
        close();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, isPickerOpen, close, watched, layerRef]);
}

// On open the focus moves to the question box, or to the module itself on a touch screen, where the
// box would open the keyboard before the visitor asks for it. On close it goes back to the module's
// button, or, for a module the site opened from its own control, to the element that held it before.
function useFocusOnOpen(open: boolean, { layerRef, fieldRef, launcherRef }: OverlayRefs) {
  const wasOpen = useRef(open);
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (open === wasOpen.current) {
      return;
    }
    wasOpen.current = open;
    if (open) {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      (pointsByTouch() ? layerRef.current : fieldRef.current ?? layerRef.current)?.focus();
    } else {
      (launcherRef.current ?? opener.current)?.focus();
    }
  }, [open, layerRef, fieldRef, launcherRef]);
}

export function useOverlay(props: AiOverlayProps, cover: OverlayCover, kept: KeptOpen) {
  const [open, setOpen] = useOpenState(props, kept.key);
  const layerRef = useRef<HTMLElement>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const layerId = useId();
  const show = useCallback(() => setOpen(true), [setOpen]);
  const close = useCallback(() => setOpen(false), [setOpen]);
  const toggle = useCallback(() => setOpen(!open), [setOpen, open]);
  const phone = useMediaQuery(COVERS_SCREEN);
  const covers = cover === 'always' || phone;
  const watched = open && covers && hasCloseWatcher();
  useEscape(open, close, watched, layerRef);
  // The page is held before the focus moves, so the position the lock gives back is the visitor's.
  useCoveringLayer(layerRef, open && covers);
  useCloseRequest(watched, close);
  useReopen(kept, covers, setOpen);
  useFocusOnOpen(open, { layerRef, fieldRef, launcherRef });
  const layer = useMemo(() => ({ shown: open, watched }), [open, watched]);
  return { open, show, close, toggle, layerRef, fieldRef, launcherRef, titleId, layerId, layer };
}
