import assert from 'node:assert/strict';
import { test } from 'node:test';
import { announcedMcpAddress, mcpServerConnected } from './mcpAnnouncement.ts';
import { siteBeacon } from './siteBeacon.ts';

// The record of what a page load announced lives for the whole test process, so each test uses its own keys.
function recorder(): { sent: [string, string][]; send: (address: string, body: string) => boolean } {
  const sent: [string, string][] = [];
  return { sent, send: (address, body) => sent.push([address, body]) > 0 };
}

test('a site with a site key announces each event once to the plan gateway, and one without sends nothing', () => {
  const { sent, send } = recorder();
  const announce = siteBeacon({ siteKey: 'tpk_site', planGateway: 'https://plan.test' }, send);
  announce('load');
  announce('connect');
  announce('connect');
  assert.deepEqual(sent, [
    ['https://plan.test/_plan/explore/seen', '{"key":"tpk_site","event":"load"}'],
    ['https://plan.test/_plan/explore/seen', '{"key":"tpk_site","event":"connect"}'],
  ]);

  const quiet = recorder();
  siteBeacon({}, quiet.send)('load');
  siteBeacon({ siteKey: 'tpk_quiet' }, null)('load');
  assert.deepEqual(quiet.sent, []);
});

test('every client of one page load shares the record, so a second client or a remount sends no second beacon', () => {
  const { sent, send } = recorder();
  const first = siteBeacon({ siteKey: 'tpk_shop', planGateway: 'https://plan.test' }, send);
  first('load');
  const remounted = siteBeacon({ siteKey: 'tpk_shop', planGateway: 'https://plan.test' }, send);
  remounted('load');
  remounted('connect');
  first('connect');
  siteBeacon({ siteKey: 'tpk_blog', planGateway: 'https://plan.test' }, send)('load');
  assert.deepEqual(sent.map(([, body]) => body), [
    '{"key":"tpk_shop","event":"load"}',
    '{"key":"tpk_shop","event":"connect"}',
    '{"key":"tpk_blog","event":"load"}',
  ]);
});

test('a server a tool source connected to is announced once with each site key, with no query and no fragment', () => {
  const { sent, send } = recorder();
  const page = 'https://www.tables.test/menu';
  const announce = siteBeacon({ siteKey: 'tpk_tables', planGateway: 'https://plan.test' }, send);
  announce('load');
  mcpServerConnected('/api/mcp?token=abc#top', page);
  mcpServerConnected('https://www.tables.test/api/mcp', page);
  announce('connect');
  // A key whose client is built after the server connected announces the server with its first event.
  siteBeacon({ siteKey: 'tpk_tables_two', planGateway: 'https://plan.test' }, send)('load');
  assert.deepEqual(sent.map(([, body]) => body), [
    '{"key":"tpk_tables","event":"load"}',
    '{"key":"tpk_tables","event":"mcp","mcp":"https://www.tables.test/api/mcp"}',
    '{"key":"tpk_tables","event":"connect"}',
    '{"key":"tpk_tables_two","event":"load"}',
    '{"key":"tpk_tables_two","event":"mcp","mcp":"https://www.tables.test/api/mcp"}',
  ]);
});

test('a page announces a server of its own host over https, with no query and no fragment', () => {
  const page = 'https://www.shop.test/';
  assert.equal(announcedMcpAddress('/api/mcp?token=abc#top', page), 'https://www.shop.test/api/mcp');
  assert.equal(announcedMcpAddress('https://api.shop.test/mcp', page), null);
  assert.equal(announcedMcpAddress('https://shop.test/mcp', page), null);
  assert.equal(announcedMcpAddress('https://mcp.vendor.test/shop', page), null);
  assert.equal(announcedMcpAddress('https://notshop.test/mcp', page), null);
  assert.equal(announcedMcpAddress('http://www.shop.test/mcp', page), null);
  assert.equal(announcedMcpAddress(`https://www.shop.test/${'a'.repeat(300)}`, page), null);
  assert.equal(announcedMcpAddress('/api/mcp', undefined), null);
});
