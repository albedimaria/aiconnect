// This file reads the addresses that the answer's raw HTML makes the browser load or link to. The modules never render
// raw HTML. A site that draws the answer with its own Markdown or HTML renderer may render it, and that renderer hands
// every tag of the answer to the browser, which follows each address of each tag.
//
// The guard reads the answer as the HTML spec's tokenizer reads it in its data state (HTML, 13.2.5). It reads tags,
// attributes quoted, single quoted or unquoted, comments, bogus comments and doctypes, and it decodes the character
// references of each attribute. One reading is the browser's own as long as the tokenizer stays in its data state. The
// tokenizer leaves it only after a start tag such as <style>, <title> or <textarea>, whose content it reads as text in
// an HTML element and as markup in an SVG or MathML one. It also leaves it at a CDATA section, which it reads as text
// in SVG or MathML and as a bogus comment in HTML. Which way the browser goes depends on the tree being built, which no
// guard can predict from the answer alone, so the two readings must agree. The content of such an element may hold no
// `<` before its end tag, and a CDATA section's first `>` must be the one closing it. An answer where they disagree is
// unreadable and stops. A regex patchwork was the other way. It reads each attribute in isolation, so it missed a tag
// written inside another's value, or after a Markdown link it took for a destination.
//
// The guard reads code blocks too. A site's Markdown renderer escapes the HTML of a code span or fence, but whether a
// run of backticks opens one depends on that renderer. CommonMark leaves the backticks inside an HTML block as written,
// and renderers count runs of backticks differently. The guard already reads web addresses and images inside code, and
// an answer showing HTML with an address outside the site stops as one that links to it.

import { decodeCharacterReferences } from './characterReferences.ts';
import { cssAddresses, readCss } from './cssAddresses.ts';

export interface Finding {
  // kind says whether the finding is an address to judge as a link, an image, or HTML whose addresses the guard cannot
  // read.
  kind: 'address' | 'image' | 'unreadable';
  value: string;
  // end is the index of the character that closes the finding, or the answer's length while it is still being written.
  end: number;
}

// URL_ATTRIBUTES names the attributes whose value the browser loads or links to, on any element. A name that is no URL
// attribute on one element, such as `data` on a <div>, holds a value that resolves as a path of the site and passes.
const URL_ATTRIBUTES = new Set([
  'action', 'background', 'cite', 'classid', 'code', 'codebase', 'data', 'dynsrc', 'formaction', 'href', 'icon',
  'longdesc', 'lowsrc', 'manifest', 'poster', 'profile', 'src', 'usemap', 'xlink:href', 'xml:base',
]);
// LIST_ATTRIBUTES names the attributes that hold a list of addresses, separated by spaces or, for an applet's archive,
// by commas.
const LIST_ATTRIBUTES = new Set(['archive', 'attributionsrc', 'ping']);
const SRCSET_ATTRIBUTES = new Set(['imagesrcset', 'srcset']);
// SVG animations write a value into another attribute, an <a>'s href among them.
const ANIMATIONS = new Set(['animate', 'animatemotion', 'animatetransform', 'set']);
const ANIMATED_VALUES = new Set(['by', 'from', 'to', 'values']);
const IMAGES = new Set(['image', 'img']);
// RAW_TEXT names the elements after whose start tag the tokenizer leaves its data state in an HTML element.
const RAW_TEXT = new Set(['iframe', 'noembed', 'noframes', 'noscript', 'plaintext', 'style', 'textarea', 'title',
  'xmp']);
// An event handler and a script run code, which can send the conversation to any address it builds.
const EVENT_HANDLER = /^on./;

interface Attribute {
  name: string;
  value: string;
  nameEnd: number;
  // end is the index of the quote, space or `>` that closes the value.
  end: number;
  next: number;
}

interface Tag {
  name: string;
  nameEnd: number;
  attributes: Attribute[];
  // end is the index after the tag's `>`, or the answer's length when it has none yet.
  end: number;
  closed: boolean;
  // resume is where a longer answer may read the tag differently while it has no `>` yet. It is the start of the
  // attribute that runs to the answer's end, or the answer's end. The attributes before it read alike in any longer
  // answer.
  resume: number;
}

const isSpace = (character: string | undefined) => character === ' ' || character === '\n' || character === '\t'
  || character === '\f' || character === '\r';
const isLetter = (character: string | undefined) => character !== undefined && /^[a-z]$/i.test(character);
// The tokenizer lowers ASCII letters only.
const asciiLower = (text: string) => text.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());

function skipSpaces(text: string, from: number): number {
  let at = from;
  while (isSpace(text[at])) {
    at += 1;
  }
  return at;
}

// attributeValue reads the value after an attribute's `=` from `from`, where the spaces after the `=` end.
function attributeValue(text: string, from: number): Pick<Attribute, 'value' | 'end' | 'next'> {
  const quote = text[from];
  if (quote === '"' || quote === '\'') {
    const close = text.indexOf(quote, from + 1);
    const end = close === -1 ? text.length : close;
    return { value: text.slice(from + 1, end), end, next: Math.min(end + 1, text.length) };
  }
  if (quote === '>') {
    return { value: '', end: from, next: from };
  }
  let end = from;
  while (end < text.length && !isSpace(text[end]) && text[end] !== '>') {
    end += 1;
  }
  return { value: text.slice(from, end), end, next: end };
}

// readAttribute reads the attribute whose name starts at `from`. Its first character, even `=`, belongs to its name.
function readAttribute(text: string, from: number): Attribute {
  let nameEnd = from + 1;
  while (nameEnd < text.length && !isSpace(text[nameEnd]) && !'/>='.includes(text[nameEnd])) {
    nameEnd += 1;
  }
  const name = asciiLower(text.slice(from, nameEnd));
  const equals = skipSpaces(text, nameEnd);
  if (text[equals] !== '=') {
    return { name, value: '', nameEnd, end: nameEnd, next: equals };
  }
  const value = attributeValue(text, skipSpaces(text, equals + 1));
  return { name, nameEnd, ...value, value: decodeCharacterReferences(value.value) };
}

// readTag reads the tag whose name starts at `from` to its `>`.
function readTag(text: string, from: number): Tag {
  let at = from;
  while (at < text.length && !isSpace(text[at]) && text[at] !== '/' && text[at] !== '>') {
    at += 1;
  }
  return readAttributes(text, asciiLower(text.slice(from, at)), at, at);
}

// readAttributes reads the attributes of the tag `name` from `from` to its `>`.
function readAttributes(text: string, name: string, nameEnd: number, from: number): Tag {
  const tag: Tag = { name, nameEnd, attributes: [], end: text.length, closed: false, resume: text.length };
  for (let at = skipSpaces(text, from); at < text.length; at = skipSpaces(text, at)) {
    if (text[at] === '>') {
      return { ...tag, end: at + 1, closed: true };
    }
    if (text[at] === '/') {
      at += 1;
      continue;
    }
    const attribute = readAttribute(text, at);
    tag.attributes.push(attribute);
    if (attribute.next >= text.length) {
      return { ...tag, resume: at };
    }
    at = attribute.next;
  }
  return tag;
}

// srcsetAddresses returns the addresses of a srcset, one from each candidate, read as the HTML spec parses a srcset
// attribute. An address ends at a space, and its descriptors run to a comma outside parentheses.
function srcsetAddresses(value: string): string[] {
  const addresses: string[] = [];
  let at = 0;
  for (;;) {
    while (isSpace(value[at]) || value[at] === ',') {
      at += 1;
    }
    if (at >= value.length) {
      return addresses;
    }
    const start = at;
    while (at < value.length && !isSpace(value[at])) {
      at += 1;
    }
    let end = at;
    while (end > start && value[end - 1] === ',') {
      end -= 1;
    }
    addresses.push(value.slice(start, end));
    if (end === at) {
      at = descriptorsEnd(value, at);
    }
  }
}

function descriptorsEnd(value: string, from: number): number {
  let inParentheses = false;
  for (let at = from; at < value.length; at += 1) {
    if (inParentheses) {
      inParentheses = value[at] !== ')';
    } else if (value[at] === '(') {
      inParentheses = true;
    } else if (value[at] === ',') {
      return at + 1;
    }
  }
  return value.length;
}

// refreshTarget returns the address a <meta> refresh goes to, as the HTML spec reads its content in the shared
// declarative refresh steps. The content holds a delay, then `url=` and the address, or the address alone, quoted or
// not. The guard reads every <meta> content so, whatever its http-equiv. It leaves out the step that refuses a
// character other than `;`, `,` or a space after the delay, so the reading covers every refresh a browser could make of
// it.
export function refreshTarget(content: string): string | null {
  let at = skipSpaces(content, 0);
  if (!/^[\d.]$/.test(content[at] ?? '')) {
    return null;
  }
  while (/^[\d.]$/.test(content[at] ?? '')) {
    at += 1;
  }
  at = skipSpaces(content, at);
  at = skipSpaces(content, content[at] === ';' || content[at] === ',' ? at + 1 : at);
  return at < content.length ? refreshAddress(content, at) : null;
}

// refreshAddress returns the address of a refresh from `from`. It reads the address after `url=` when the content says
// it, and as written when it starts with `u` without the rest of `url=`, since the spec's steps then parse the whole
// remainder.
function refreshAddress(content: string, from: number): string {
  if (!/^u$/i.test(content[from])) {
    return quotedAddress(content, from);
  }
  if (!/^r$/i.test(content[from + 1] ?? '') || !/^l$/i.test(content[from + 2] ?? '')) {
    return content.slice(from);
  }
  const equals = skipSpaces(content, from + 3);
  return content[equals] === '=' ? quotedAddress(content, skipSpaces(content, equals + 1)) : content.slice(from);
}

// quotedAddress returns an address from `from`, cut at its closing quote when it opens with one.
function quotedAddress(content: string, from: number): string {
  const quote = content[from];
  if (quote !== '"' && quote !== '\'') {
    return content.slice(from);
  }
  const close = content.indexOf(quote, from + 1);
  return content.slice(from + 1, close === -1 ? content.length : close);
}

// attributeAddresses returns the addresses an attribute's value gives, by what the attribute does.
function attributeAddresses(tag: string, { name, value }: Attribute): string[] {
  if (SRCSET_ATTRIBUTES.has(name)) {
    return srcsetAddresses(value);
  }
  if (LIST_ATTRIBUTES.has(name)) {
    return [value, ...value.split(/[\t\n\f\r ,]+/)].filter(Boolean);
  }
  if (URL_ATTRIBUTES.has(name)) {
    return [value];
  }
  if (tag === 'meta' && name === 'content') {
    return [refreshTarget(value)].filter((address) => address !== null);
  }
  if (ANIMATIONS.has(tag) && ANIMATED_VALUES.has(name)) {
    return value.split(';');
  }
  return [];
}

// RawText marks the content of a raw text element whose end tag is still to come while the answer streams. It holds the
// element's name and where the reading of its content resumes, at the CSS still open in a <style> or at the answer's
// end.
export interface RawText {
  name: string;
  from: number;
}

// OpenTag marks a tag whose name is complete and whose `>` is still to come while the answer streams. It holds the
// tag's name, whether it is an end tag, and where the reading of its attributes resumes. An earlier check judged the
// attributes before that point. When the guard read such a tag again from its `<` at every piece, a tag that never got
// its `>`, such as the `a <b` of a comparison or the `<a href` of an answer about HTML, cost time growing with the
// square of the answer (#502).
export interface OpenTag {
  name: string;
  nameEnd: number;
  closing: boolean;
  from: number;
}

// HtmlReading says where the reading of a longer answer resumes. It resumes at the `<` of the first markup still being
// written, inside the tag or the raw text that markup opened when its end is still to come, or at the answer's end.
export interface HtmlReading {
  at: number;
  rawText?: RawText;
  tag?: OpenTag;
}

export const NO_HTML_READ: HtmlReading = { at: 0 };

interface Reading {
  text: string;
  findings: Finding[];
  // inFrame says the reading is inside a frame's srcdoc. The guard reads a srcdoc once, and a srcdoc inside it is
  // unreadable.
  inFrame: boolean;
  // open holds the content of a raw text element that the reading ended in, still open.
  open?: RawText;
  // openTag holds the tag that the reading ended in, whose name is complete and whose `>` is still to come.
  openTag?: OpenTag;
  // judged counts the findings already looked at for an unreadable piece.
  judged: number;
}

// attributeFindings returns what one attribute of a start tag gives. An event handler is unreadable, the guard reads a
// srcdoc as a page of its own and a style as CSS, and any value may hold a url(), as an SVG fill or filter does.
function attributeFindings(reading: Reading, tag: string, attribute: Attribute): Finding[] {
  const { name, value, end } = attribute;
  if (EVENT_HANDLER.test(name)) {
    return [{ kind: 'unreadable', value: name, end: attribute.nameEnd }];
  }
  if (name === 'srcdoc') {
    return reading.inFrame
      ? [{ kind: 'unreadable', value: name, end }]
      : htmlFindings(value, true).map((finding) => ({ ...finding, end }));
  }
  // Only a style gives strings, and a url() of another attribute needs its parenthesis.
  const css = name === 'style' || value.includes('(') ? cssAddresses(value, name === 'style') : [];
  return [...attributeAddresses(tag, attribute), ...css.map((address) => address.value)]
    .map((address) => ({ kind: 'address', value: address, end }));
}

function tagFindings(reading: Reading, tag: Tag): Finding[] {
  const findings: Finding[] = [];
  if (IMAGES.has(tag.name)) {
    findings.push({ kind: 'image', value: `<${tag.name}>`, end: tag.nameEnd });
  }
  if (tag.name === 'script') {
    findings.push({ kind: 'unreadable', value: '<script>', end: tag.nameEnd });
  }
  return [...findings, ...tag.attributes.flatMap((attribute) => attributeFindings(reading, tag.name, attribute))];
}

// closesRawText tells whether the `<` at `at` starts the end tag that closes a raw text element, so its content held no
// markup in either reading. It answers yes or no, or not yet while the answer streams and that `<` may still become the
// end tag.
function closesRawText(text: string, at: number, name: string): 'yes' | 'no' | 'not yet' {
  const closing = `</${name}`;
  const written = asciiLower(text.slice(at, at + closing.length));
  if (at + closing.length >= text.length) {
    return closing.startsWith(written) ? 'not yet' : 'no';
  }
  const after = text[at + closing.length];
  return written === closing && (isSpace(after) || after === '/' || after === '>') ? 'yes' : 'no';
}

// rawTextEnd reads the content of a raw text element `name` from `from`, the end of its start tag or a point of its
// content read before. It returns where the reading goes on, at the `<` of its end tag or at the end of the answer
// while the element is still being written. The content before `from` holds no `<`, and the guard has read a <style>'s
// CSS before it.
function rawTextEnd(reading: Reading, name: string, from: number): number {
  const { text, findings } = reading;
  const close = text.indexOf('<', from);
  const contentEnd = close === -1 ? text.length : close;
  let cssFrom = contentEnd;
  if (name === 'style') {
    const css = readCss(text.slice(from, contentEnd));
    findings.push(...css.addresses.map(({ value, end }): Finding => ({ kind: 'address', value, end: from + end })));
    cssFrom = from + css.resume;
  }
  if (close === -1) {
    reading.open = { name, from: cssFrom };
    return text.length;
  }
  const closes = name === 'plaintext' ? 'no' : closesRawText(text, close, name);
  if (closes !== 'no') {
    return closes === 'yes' ? contentEnd : text.length;
  }
  findings.push({ kind: 'unreadable', value: `<${name}>`, end: close });
  return text.length;
}

// commentEnd returns where a comment that opens at `from`, after its `<!--`, ends, as the tokenizer's comment states
// end it. It ends at once on `>` or `->`, and otherwise at the first `-->` or `--!>`.
function commentEnd(text: string, from: number): number {
  if (text[from] === '>' || text.startsWith('->', from)) {
    return from + (text[from] === '>' ? 1 : 2);
  }
  for (let dashes = text.indexOf('--', from); dashes !== -1; dashes = text.indexOf('--', dashes + 1)) {
    if (text[dashes + 2] === '>' || text.startsWith('!>', dashes + 2)) {
      return dashes + (text[dashes + 2] === '>' ? 3 : 4);
    }
  }
  return text.length;
}

const bogusCommentEnd = (text: string, from: number) => {
  const close = text.indexOf('>', from);
  return close === -1 ? text.length : close + 1;
};

// declarationEnd returns where the markup declaration at `at`, a `<!`, ends. A CDATA section is a bogus comment in
// HTML, which ends at its first `>`, and text in SVG or MathML, which ends at `]]>`. The two must end at the same `>`.
function declarationEnd(reading: Reading, at: number): number {
  const { text } = reading;
  if (text.startsWith('<!--', at)) {
    return commentEnd(text, at + 4);
  }
  const close = text.indexOf('>', at);
  if (text.startsWith('[CDATA[', at + 2) && close !== -1 && !text.startsWith(']]>', close - 2)) {
    reading.findings.push({ kind: 'unreadable', value: '<![CDATA[', end: close });
  }
  return close === -1 ? text.length : close + 1;
}

// tagEnd adds what a tag gives to the findings and returns where the data state goes on after it. The data state goes
// on after the tag's `>`, inside the content of a raw text element it starts, or at the answer's end while its `>` is
// still to come.
function tagEnd(reading: Reading, tag: Tag, closing: boolean): number {
  if (!closing) {
    reading.findings.push(...tagFindings(reading, tag));
  }
  if (!tag.closed) {
    reading.openTag = tag.nameEnd < reading.text.length
      ? { name: tag.name, nameEnd: tag.nameEnd, closing, from: tag.resume }
      : undefined;
    return tag.end;
  }
  return !closing && RAW_TEXT.has(tag.name) ? rawTextEnd(reading, tag.name, tag.end) : tag.end;
}

// markupEnd reads the markup that starts with the `<` at `at`, and returns where the data state goes on.
function markupEnd(reading: Reading, at: number): number {
  const { text } = reading;
  const next = text[at + 1];
  if (isLetter(next)) {
    return tagEnd(reading, readTag(text, at + 1), false);
  }
  if (next === '/') {
    const after = text[at + 2];
    if (isLetter(after)) {
      return tagEnd(reading, readTag(text, at + 2), true);
    }
    return after === undefined || after === '>' ? Math.min(at + 3, text.length) : bogusCommentEnd(text, at + 2);
  }
  if (next === '!') {
    return declarationEnd(reading, at);
  }
  return next === '?' ? bogusCommentEnd(text, at + 2) : at + 1;
}

// unreadable tells whether the findings the reading added since the last call hold an unreadable piece, which stops the
// answer.
function unreadable(reading: Reading): boolean {
  const added = reading.findings.slice(reading.judged);
  reading.judged = reading.findings.length;
  return added.some((finding) => finding.kind === 'unreadable');
}

// openEnd reads on from the tag or the raw text the last reading ended in, and returns where the data state goes on.
function openEnd(reading: Reading, from: HtmlReading): number {
  if (from.tag) {
    const { name, nameEnd, closing, from: attributes } = from.tag;
    return tagEnd(reading, readAttributes(reading.text, name, nameEnd, attributes), closing);
  }
  return from.rawText ? rawTextEnd(reading, from.rawText.name, from.rawText.from) : from.at;
}

// startOf returns where the reading goes on from `from`: inside the tag or the raw text it ended in, or at the next
// `<`. It returns -1 when the reading stops.
function startOf(reading: Reading, from: HtmlReading): { at: number; resume?: HtmlReading } {
  if (!from.rawText && !from.tag) {
    return { at: reading.text.indexOf('<', from.at) };
  }
  const end = openEnd(reading, from);
  if (reading.open || reading.openTag || end >= reading.text.length || unreadable(reading)) {
    return { at: -1, resume: { at: from.at, rawText: reading.open, tag: reading.openTag } };
  }
  return { at: reading.text.indexOf('<', end) };
}

// readHtml returns what the answer's HTML loads or links to, read from `from`, and where the next reading of a longer
// answer resumes. The reading of a markup whose end is still to come may change once more of it comes, so the guard
// reads it again then. It reads again from the markup's `<`, from the attribute still open in a tag whose name is
// complete, or from where the content of a raw text element is still open. The reading stops at the first unreadable
// piece, which stops the answer.
export function readHtml(text: string, from = NO_HTML_READ, inFrame = false): { findings: Finding[];
  resume: HtmlReading; } {
  const reading: Reading = { text, findings: [], inFrame, judged: 0 };
  const start = startOf(reading, from);
  for (let at = start.at; at !== -1;) {
    const end = markupEnd(reading, at);
    if (reading.open || end >= text.length || unreadable(reading)) {
      return { findings: reading.findings, resume: { at, rawText: reading.open, tag: reading.openTag } };
    }
    at = text.indexOf('<', end);
  }
  return { findings: reading.findings, resume: start.resume ?? { at: text.length } };
}

export function htmlFindings(text: string, inFrame = false): Finding[] {
  return readHtml(text, NO_HTML_READ, inFrame).findings;
}
