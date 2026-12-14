// Whether an Escape belongs to a layer other than the module. One press closes one layer: the layer that answers
// the key cancels it, as the lightbox and the dictation bar do, and a site's <dialog> opened with showModal() takes
// the key the browser sends inside it. A module that holds the browser's close watcher gets this order from the
// browser (closeRequest.ts). The panel and the popup beside the page on a computer hold none, nor does any module in
// a browser without CloseWatcher, such as Safari: they answer Escape with a keydown listener on the document, which
// reads here whether another layer took the press.

// A <dialog> the page opened with showModal(). The browser makes the rest of the page inert while it is open, so the
// key it takes is pressed on an element inside it, or on the dialog itself when nothing in it holds the focus.
const MODAL_DIALOG = 'dialog:modal';

export interface EscapePress {
  defaultPrevented: boolean;
  target: EventTarget | null;
}

// The part of a node the check reads, so the tests play the page with plain objects.
interface ClosestNode {
  closest?: (selectors: string) => unknown;
}

/**
 * True when another layer took the Escape: it cancelled the key, or the key was pressed inside a modal <dialog>
 * that is not part of the module (`layer`). The connect window, a modal dialog of the SDK's own, is told apart before
 * this check, while it is open (useOverlay.ts).
 */
export function escapeOwnedElsewhere(
  { defaultPrevented, target }: EscapePress, layer: Pick<Node, 'contains'> | null,
): boolean {
  if (defaultPrevented) {
    return true;
  }
  const dialog = (target as ClosestNode | null)?.closest?.(MODAL_DIALOG) as Node | null | undefined;
  return dialog ? !layer?.contains(dialog) : false;
}
