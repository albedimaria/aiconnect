// The price and stock of WooCommerce products in the MCP tools. scripts/e2e.sh runs this file on the site without
// WooCommerce, where an entry keeps the fields it always had, then again once it has installed WooCommerce and
// added the Trail Runner products, a pass it names in WP_WOOCOMMERCE.

import { expect, test } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';

const MCP_URL = 'http://localhost:5046/wp-json/aiconnect/v1/mcp';
const WOOCOMMERCE = process.env.WP_WOOCOMMERCE === 'active';
// The fields of every entry, which a product's price and stock follow.
const POST_FIELDS = ['id', 'title', 'url', 'date', 'excerpt'];

type Entry = Record<string, unknown>;

async function callTool(request: APIRequestContext, name: string, args: Entry): Promise<unknown> {
  const response = await request.post(MCP_URL, {
    data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
  });
  expect(response.ok()).toBeTruthy();
  const { result } = await response.json() as { result: { content: { text: string }[] } };
  return JSON.parse(result.content[0].text);
}

// What WooCommerce adds to an entry: every field but those of a post.
function shopFields(entry: Entry): Entry {
  return Object.fromEntries(Object.entries(entry).filter(([key]) => !POST_FIELDS.includes(key) && key !== 'content'));
}

test('without WooCommerce, a post keeps the fields it always had', async ({ request }) => {
  test.skip(WOOCOMMERCE, 'scripts/e2e.sh runs this test before it installs WooCommerce');
  const [found] = await callTool(request, 'search_posts', { query: 'starter' }) as Entry[];
  expect(Object.keys(found)).toEqual(POST_FIELDS);
  const post = await callTool(request, 'get_post', { id: found.id }) as Entry;
  expect(Object.keys(post)).toEqual([...POST_FIELDS, 'content']);
});

test('with WooCommerce, a product gives its price and stock as its page shows them', async ({ request }) => {
  test.skip(!WOOCOMMERCE, 'scripts/e2e.sh names the pass with WooCommerce in WP_WOOCOMMERCE');
  const found = await callTool(request, 'search_posts', { query: 'Trail Runner', limit: 10 }) as Entry[];
  const products = Object.fromEntries(found.map((entry) => [entry.title, shopFields(entry)]));
  expect(products).toEqual({
    'Trail Runner Cap': { price: '$25.00', currency: 'USD', stock_status: 'in stock' },
    'Trail Runner Shoes': {
      price: '$89.00', regular_price: '$120.00', sale_price: '$89.00', currency: 'USD', stock_status: 'in stock',
      stock_quantity: 14,
    },
    'Trail Runner Socks': { price: '$15.00', currency: 'USD', stock_status: 'out of stock' },
    // A variable product and a grouped product show the range of their variations' or children's prices.
    'Trail Runner Shirt': { price: '$30.00 to $35.00', currency: 'USD', stock_status: 'in stock' },
    'Trail Runner Kit': { price: '$15.00 to $25.00', currency: 'USD', stock_status: 'in stock' },
  });

  const shoes = found.find((entry) => entry.title === 'Trail Runner Shoes');
  const product = await callTool(request, 'get_post', { id: shoes?.id }) as Entry;
  expect(Object.keys(product)).toEqual([...POST_FIELDS, ...Object.keys(shopFields(shoes ?? {})), 'content']);
  expect(product.content).toBe('Lightweight trail running shoes with a grippy outsole for wet paths.');

  // A post of the shop's site gains nothing.
  const [post] = await callTool(request, 'search_posts', { query: 'starter' }) as Entry[];
  expect(Object.keys(post)).toEqual(POST_FIELDS);
});
