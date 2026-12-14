// escapeOwnedElsewhere against the Escape presses a module's keydown listener hears: on the page, inside the module,
// inside a site's modal <dialog>, inside the module's own dialog-like layers, and cancelled by the layer that answered.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { escapeOwnedElsewhere } from './escapeOwner.ts';

// A node of a played page: `inside` is the modal dialog it sits in, if any, as `closest('dialog:modal')` finds it.
function node(inside: object | null = null) {
  return { closest: (selectors: string) => (selectors === 'dialog:modal' ? inside : null) };
}

// The module's layer, holding the nodes listed.
function layer(...held: object[]) {
  return { contains: (other: Node | null) => held.includes(other as object) };
}

test('an Escape on the page or inside the module belongs to the module', () => {
  const field = node();
  assert.equal(escapeOwnedElsewhere({ defaultPrevented: false, target: node() }, layer(field)), false);
  assert.equal(escapeOwnedElsewhere({ defaultPrevented: false, target: field }, layer(field)), false);
  assert.equal(escapeOwnedElsewhere({ defaultPrevented: false, target: null }, layer()), false);
});

test('an Escape pressed inside a site\'s modal dialog belongs to the dialog', () => {
  const dialog = {};
  assert.equal(escapeOwnedElsewhere({ defaultPrevented: false, target: node(dialog) }, layer()), true);
  // The dialog itself holds the focus when nothing in it does.
  assert.equal(escapeOwnedElsewhere({ defaultPrevented: false, target: node(dialog) }, null), true);
});

test('a modal dialog inside the module leaves the Escape to the module', () => {
  const dialog = {};
  assert.equal(escapeOwnedElsewhere({ defaultPrevented: false, target: node(dialog) }, layer(dialog)), false);
});

test('an Escape another layer cancelled belongs to that layer', () => {
  assert.equal(escapeOwnedElsewhere({ defaultPrevented: true, target: node() }, layer()), true);
});

test('a target that is not an element, such as the document, belongs to the module', () => {
  assert.equal(escapeOwnedElsewhere({ defaultPrevented: false, target: {} as EventTarget }, layer()), false);
});
