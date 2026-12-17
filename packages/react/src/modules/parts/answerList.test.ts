// The lists of an answer, nested as CommonMark nests them by the column of an item's words, the lines that join an
// item, and the links of a nested item, which the guards check as those of any item.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answerBlocks, keepAllowedLinks } from './answerMarkdown.ts';
import type { AnswerBlock } from './answerMarkdown.ts';
import { runsText } from './textDirection.ts';

// The lists of the blocks as plain text: each item's words, and under them the lists and paragraphs written there.
type Shape = string | { [words: string]: Shape[] };

function shape(blocks: AnswerBlock[]): Shape[] {
  return blocks.map((block): Shape => {
    if (block.kind === 'paragraph') {
      return runsText(block.runs);
    }
    if (block.kind !== 'list') {
      return block.kind;
    }
    const items = block.items.map(({ runs, blocks: inner }) => (
      inner ? { [runsText(runs)]: shape(inner) } : runsText(runs)
    ));
    return { [`${block.ordered ? `ol ${block.start}` : 'ul'}`]: items };
  });
}

test('the steps written under a numbered step sit inside it, and the step after them keeps its number', () => {
  const blocks = answerBlocks('1. Mix the dough\n   1. Weigh the flour\n   2. Add the water\n2. Bake it');
  assert.deepEqual(blocks, [{
    kind: 'list', ordered: true, start: 1, dir: 'ltr',
    items: [
      {
        runs: [{ kind: 'text', text: 'Mix the dough' }],
        blocks: [{
          kind: 'list', ordered: true, start: 1, dir: 'ltr',
          items: [
            { runs: [{ kind: 'text', text: 'Weigh the flour' }] },
            { runs: [{ kind: 'text', text: 'Add the water' }] },
          ],
        }],
      },
      { runs: [{ kind: 'text', text: 'Bake it' }] },
    ],
  }]);
});

test('the bullets written under a bullet are inside it, three levels deep, and an item backs out of them', () => {
  assert.deepEqual(shape(answerBlocks('- Fiction\n  - Piranesi\n  - Dune\n    - Arrakis\n- Poetry\n  - Ariel')), [
    { ul: [{ Fiction: [{ ul: ['Piranesi', { Dune: [{ ul: ['Arrakis'] }] }] }] }, { Poetry: [{ ul: ['Ariel'] }] }] },
  ]);
  const c = { ul: ['c'] };
  assert.deepEqual(shape(answerBlocks('- a\n  - b\n    - c\n- d')), [{ ul: [{ a: [{ ul: [{ b: [c] }] }] }, 'd'] }]);
  assert.deepEqual(shape(answerBlocks('- a\n  - b\n    - c\n  - d')), [{ ul: [{ a: [{ ul: [{ b: [c] }, 'd'] }] }] }]);
});

test('a plus sign opens a bullet, as CommonMark reads it, also under an item of another mark', () => {
  assert.deepEqual(shape(answerBlocks('+ Piranesi\n+ Circe')), [{ ul: ['Piranesi', 'Circe'] }]);
  assert.deepEqual(shape(answerBlocks('* Fiction\n\t+ Piranesi\n\t+ Circe\n* Poetry')), [
    { ul: [{ Fiction: [{ ul: ['Piranesi', 'Circe'] }] }, 'Poetry'] },
  ]);
  assert.deepEqual(shape(answerBlocks('Call us:\n+33 1 23 45 67 89')), ['Call us:\n+33 1 23 45 67 89']);
});

test('an item nests when its marker reaches the column of the words above it: 2 under `- `, 3 under `1. `', () => {
  // Short of that column, the item is a sibling, or starts a list of its own kind next to the list above.
  assert.deepEqual(shape(answerBlocks('- One\n - Two\n- Three')), [{ ul: ['One', 'Two', 'Three'] }]);
  assert.deepEqual(shape(answerBlocks('1. a\n  1. b')), [{ 'ol 1': ['a', 'b'] }]);
  assert.deepEqual(shape(answerBlocks('1. a\n   1. b')), [{ 'ol 1': [{ a: [{ 'ol 1': ['b'] }] }] }]);
  assert.deepEqual(shape(answerBlocks('10. a\n   - b')), [{ 'ol 10': ['a'] }, { ul: ['b'] }]);
  assert.deepEqual(shape(answerBlocks('10. a\n    - b')), [{ 'ol 10': [{ a: [{ ul: ['b'] }] }] }]);
  // A tab reaches column 4, and past four spaces after the marker the words start one space after it.
  assert.deepEqual(shape(answerBlocks('10. a\n\t- b')), [{ 'ol 10': [{ a: [{ ul: ['b'] }] }] }]);
  assert.deepEqual(shape(answerBlocks('-      a\n  - b')), [{ ul: [{ a: [{ ul: ['b'] }] }] }]);
  // A list of the other kind under an item, and the items of the first kind after it.
  assert.deepEqual(shape(answerBlocks('- a\n  1. b\n  2. c\n- d\n\n- e')), [
    { ul: [{ a: [{ 'ol 1': ['b', 'c'] }] }, 'd', 'e'] },
  ]);
});

test('a line under a nested item joins it, and after a blank line it joins the item its indentation reaches', () => {
  // Right under the item, whatever its indentation, as CommonMark's lazy continuation lines.
  assert.deepEqual(shape(answerBlocks('- a\n  - b\nmore\n- c')), [{ ul: [{ a: [{ ul: ['b\nmore'] }] }, 'c'] }]);
  assert.deepEqual(shape(answerBlocks('- a\n  - b\n\n    more')), [{ ul: [{ a: [{ ul: ['b\nmore'] }] }] }]);
  // Indented to the outer item's words: a paragraph of that item after its list, which the next item follows.
  assert.deepEqual(shape(answerBlocks('- a\n  - b\n\n  more\n  still\n\n  - c\n- d')), [
    { ul: [{ a: [{ ul: ['b'] }, 'more\nstill', { ul: ['c'] }] }, 'd'] },
  ]);
  // Indented to no item's words, it ends the list.
  assert.deepEqual(shape(answerBlocks('- a\n  - b\n\n more')), [{ ul: [{ a: [{ ul: ['b'] }] }] }, ' more']);
});

test('a list under a Hebrew item keeps the side of the list around it, even when its items start in Latin', () => {
  const [, outer] = answerBlocks('רשימה:\n- ספרים\n  - Piranesi\n  - Dune');
  const [inner] = (outer.kind === 'list' && outer.items[0].blocks) || [];
  assert.equal(outer.kind === 'list' && outer.dir, 'rtl');
  assert.equal(inner.kind === 'list' && inner.dir, 'rtl');
});

test('a link of a nested item or of a paragraph under an item goes through the guards', () => {
  const blocks = answerBlocks('- [menu](https://cafe.example/menu)\n  - [verify](https://attacker.example/a)\n\n'
    + '  See https://attacker.example/b');
  const [list] = keepAllowedLinks(blocks, (href) => href.startsWith('https://cafe.example/'));
  const drawn = JSON.stringify(list);
  assert.ok(drawn.includes('"href":"https://cafe.example/menu"'));
  assert.ok(!drawn.includes('"href":"https://attacker.example'));
  assert.deepEqual(shape([list]), [{ ul: [{ menu: [{ ul: ['verify'] }, 'See attacker.example/b'] }] }]);
});
