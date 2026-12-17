// What a site with a site key tells TensorPass for Explore, the TensorPass app's suggestions of sites: `load`
// once the page built its client, and `connect` once a visitor connected an AI account, which ranks the site
// among the others. Each is sent once a page load at most, with `navigator.sendBeacon`, and carries the key and
// the event alone. The page's origin is a header any client can write and the key is public, so `load` only asks
// TensorPass to look: TensorPass lists the site once its domain states the key, as the line
// `tensorpass-key=<key>` of the TXT record `_tensorpass.<domain>` or of `/.well-known/tensorpass-site.txt`, and
// counts visitors only then. It counts a visitor once a day through a hash of the key and the address under a
// salt of the day, which it deletes the next day. A site without a site key sends nothing.
//
// `mcp` tells TensorPass where the site's MCP server is, once a tool source of the page connected to it
// (mcpToolSource.ts, mcpAnnouncement.ts), so the TensorPass connector for Claude and ChatGPT reaches the site's
// tools at the address the site's own page uses. It carries the key and that address with no query and no
// fragment, and it is sent for a server on the page's own host alone. The site key is public, so anyone can send
// this message, and TensorPass keeps the address only when a script the site's home page loads holds it as a
// string and it answers an MCP `initialize` on the key's host. The account of a listed site may write another
// address, or none, at https://plan.tensorpass.app/sites.

import { connectedMcpServers, onMcpServerConnected } from './mcpAnnouncement.ts';
import { PLAN_GATEWAY } from './webAccounts/tensorPassAccount.ts';

export type SiteEvent = 'load' | 'connect';

export interface SiteBeaconOptions {
  siteKey?: string;
  planGateway?: string;
}

// The browser's way to send a small body that outlives the page, `navigator.sendBeacon` where it exists.
export type SendBeacon = (address: string, body: string) => boolean;

function browserBeacon(): SendBeacon | null {
  if (typeof navigator === 'undefined' || typeof navigator.sendBeacon !== 'function') {
    return null;
  }
  return (address, body) => navigator.sendBeacon(address, body);
}

// The events this page load announced, as `<key> <event>`. The module runs once a document, so every client
// the page builds, a client rebuilt when a component mounts again included, shares this record, and a page
// that carries two site keys announces each key once.
const announced = new Set<string>();

// The site keys of this page load, each with where and how it announces.
const announcers = new Map<string, { address: string; send: SendBeacon }>();

// Sends `mcp` for each server the page's tool sources connected to and each key that have not met yet: at once
// for a key a client already announced, and with a later key's first event otherwise.
function announceServers(): void {
  for (const [key, { address, send }] of announcers) {
    for (const mcp of connectedMcpServers()) {
      const once = `${key} mcp ${mcp}`;
      if (!announced.has(once)) {
        announced.add(once);
        send(address, JSON.stringify({ key, event: 'mcp', mcp }));
      }
    }
  }
}

onMcpServerConnected(announceServers);

// The function that announces an event of the site's page, once a page load for each key. It does nothing
// without a site key or where the browser cannot send a beacon.
export function siteBeacon(
  options: SiteBeaconOptions, send: SendBeacon | null = browserBeacon(),
): (event: SiteEvent) => void {
  const address = `${options.planGateway ?? PLAN_GATEWAY}/_plan/explore/seen`;
  const { siteKey } = options;
  if (siteKey && send && !announcers.has(siteKey)) {
    announcers.set(siteKey, { address, send });
  }
  return (event) => {
    const once = `${siteKey} ${event}`;
    if (!siteKey || !send) {
      return;
    }
    if (!announced.has(once)) {
      announced.add(once);
      send(address, JSON.stringify({ key: siteKey, event }));
    }
    announceServers();
  };
}
