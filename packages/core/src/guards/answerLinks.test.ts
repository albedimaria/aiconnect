// These tests check how the answer guard reads the hosts a site lists in allowedLinkHosts. The guard reads each entry
// and each link's host in one form, so the way the site spelled a host changes nothing. A link to a host that only
// looks like a listed one stays blocked, and an entry that is empty or holds more than a host allows no link.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { linkAllowed, validateAnswer } from './answerGuard.ts';
import type { AnswerContext } from './answerGuard.ts';

const listing = (...hosts: string[]): AnswerContext => ({
  salt: 'a7b3f9e2c1d4', origin: 'https://shop.test', policy: { allowedLinkHosts: hosts },
});

const allows = (entry: string, link: string) => linkAllowed(link, listing(entry));

test('a listed host allows its links whatever its case, its script or a final dot', () => {
  assert.equal(allows('Docs.Example.com', 'https://docs.example.com/guide'), true);
  assert.equal(allows('DOCS.EXAMPLE.COM', 'https://guides.docs.example.com/a'), true);
  assert.equal(allows('bücher.example', 'https://bücher.example/a'), true);
  assert.equal(allows('bücher.example', 'https://xn--bcher-kva.example/a'), true);
  assert.equal(allows('BÜCHER.example', 'https://bücher.example/a'), true);
  assert.equal(allows('магазин.рф', 'https://магазин.рф/a'), true);
  assert.equal(allows('商店.中国', 'https://商店.中国/a'), true);
  assert.equal(allows('example.com.', 'https://docs.example.com/guide'), true);
  assert.equal(allows('example.com.', 'https://example.com/guide'), true);
  assert.equal(allows('example.com', 'https://example.com./guide'), true);
  assert.deepEqual(validateAnswer('See [the guide](https://docs.example.com/guide).', listing('Docs.Example.com')), {
    ok: true,
  });
});

test('an entry with a final dot and an IPv6 entry allow the links they allowed before', () => {
  assert.equal(allows('example.com.', 'https://example.com./guide'), true);
  assert.equal(allows('example.com.', 'https://docs.example.com./guide'), true);
  assert.equal(allows('[::1]', 'https://[::1]/a'), true);
});

// Each host below looks like example.com and is another name in DNS. The escapes \u0430, \u0435 and \u0445 write
// the Cyrillic letters a, ie and ha, and \u3002 writes the ideographic full stop, which the parser reads as a dot.
const LOOKALIKES = [
  'https://ex\u0430mple.com/a',
  'https://xn--exmple-4nf.com/a',
  'https://\u0435\u0445ample.com/a',
  'https://xn--ample-ywe6i.com/a',
  'https://example.com.evil.example/a',
  'https://EXAMPLE.COM.evil.example/a',
  'https://ｅｘａｍｐｌｅ.com.evil.example/a',
  'https://example.com%2eevil.example/a',
  'https://example.com\u3002evil.example/a',
  'https://example.com../a',
  'https://evil.example./a',
  'https://evil.example../a',
  'https://evilexample.com/a',
  'https://example.com@evil.example/a',
  'https://evil.example\\.example.com/a',
  'https://evil.example#.example.com',
  'https://evil.example?.example.com',
  'https://evil.example/example.com',
];

test('a host that only looks like a listed one stays outside the list, however the entry is written', () => {
  for (const entry of ['example.com', 'Example.com', 'example.com.', 'EXAMPLE.COM.', 'ｅｘａｍｐｌｅ.com']) {
    for (const link of LOOKALIKES) {
      assert.equal(allows(entry, link), false, `${entry} ${link}`);
    }
  }
  for (const link of ['https://bucher.example/a', 'https://xn--bcher-kva.example.evil.example/a',
    'https://bü\u200Dcher.example/a', 'https://bücher.example../a']) {
    assert.equal(allows('bücher.example', link), false, link);
  }
});

test('an empty entry in allowedLinkHosts allows no host', () => {
  assert.equal(linkAllowed('https://other.example./p', listing('')), false);
  assert.equal(linkAllowed('https://other.example./p', listing('docs.example', '')), false);
  assert.equal(linkAllowed('https://docs.example/a', listing('docs.example', '')), true);
  assert.equal(validateAnswer('See https://other.example./p now.', listing('')).ok, false);
});

test('an entry that holds no host or more than a host allows no link', () => {
  const entries = ['.', ' ', 'https://docs.example.com', 'docs.example.com/a', 'docs.example.com:8443',
    'a@docs.example.com', 'docs.example.com?a', 'docs.example.com#a'];
  for (const entry of entries) {
    assert.equal(allows(entry, 'https://docs.example.com/a'), false, JSON.stringify(entry));
    assert.equal(allows(entry, 'https://other.example./a'), false, JSON.stringify(entry));
  }
});
