// Tests of the parser shared by the wire protocols and the web accounts for a tool call's arguments, and of the
// conversation loop's reading of the arguments in a session's answer.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { runInNewContext } from 'node:vm';
import { answerCallArguments, isArgumentObject, parseToolArguments } from './toolArguments.ts';

test('a JSON object is read as the arguments, and an empty text as none', () => {
  assert.deepEqual(parseToolArguments('{"city":"Paris"}'), { city: 'Paris' });
  assert.deepEqual(parseToolArguments(''), {});
  assert.deepEqual(parseToolArguments('  '), {});
  assert.deepEqual(parseToolArguments(undefined), {});
});

test('a text that is not JSON is refused, as a call cut in the middle of its arguments writes', () => {
  assert.throws(() => parseToolArguments('{"q":"ca'), {
    name: 'SyntaxError', message: 'Tool call arguments are not JSON: {"q":"ca',
  });
});

test('JSON that parses as null, an array, a number or a boolean is refused', () => {
  for (const raw of ['null', '[1,2]', '42', 'true']) {
    assert.throws(() => parseToolArguments(raw), {
      name: 'TypeError', message: `Tool call arguments are not a JSON object: ${raw}`,
    }, raw);
  }
});

test('the quote of a refused text never ends with half of a character', () => {
  const raw = `${'a'.repeat(99)}\u{1F600} tail`;
  assert.throws(() => parseToolArguments(raw), {
    name: 'SyntaxError', message: `Tool call arguments are not JSON: ${'a'.repeat(99)}`,
  });
  const list = `["${'b'.repeat(97)}\u{1F600}"]`;
  assert.throws(() => parseToolArguments(list), {
    name: 'TypeError', message: `Tool call arguments are not a JSON object: ["${'b'.repeat(97)}`,
  });
  // A pair that ends right at the limit is quoted whole.
  const fits = `["${'c'.repeat(96)}\u{1F600}"]`;
  assert.throws(() => parseToolArguments(fits), {
    name: 'TypeError', message: `Tool call arguments are not a JSON object: ["${'c'.repeat(96)}\u{1F600}`,
  });
});

test('only an object of named fields counts as arguments, one made in another frame included', () => {
  for (const value of [{}, { a: 1 }, Object.create(null), runInNewContext('({ a: 1 })')]) {
    assert.equal(isArgumentObject(value), true, inspect(value));
  }
  for (const value of [null, undefined, [], [{ a: 1 }], '{"a":1}', 1, true, new Map(), new Date(), Object('x')]) {
    assert.equal(isArgumentObject(value), false, inspect(value));
  }
});

test('the JSON text of an object in an answer is read into the object, and any other value stays as it came', () => {
  assert.deepEqual(answerCallArguments('{"a":1}'), { a: 1 });
  assert.deepEqual(answerCallArguments(''), {});
  const object = { a: 1 };
  assert.equal(answerCallArguments(object), object);
  for (const value of ['[1]', '{"a":', 'null', '7', null, undefined, [1], 7, true]) {
    assert.deepEqual(answerCallArguments(value), value, inspect(value));
  }
});
