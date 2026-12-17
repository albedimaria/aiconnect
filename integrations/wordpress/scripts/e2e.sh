#!/usr/bin/env bash
# The plugin end to end: WordPress at http://localhost:5046 with the plugin, a post to find, a post for members
# only, a page longer than one part of get_post, and a page per form of the chat, then the Playwright tests with the
# built AI Wallet and pretty permalinks, then the sign in tests again with plain permalinks, then the WooCommerce tests
# once WooCommerce and its products are in. Each run keeps its screenshots in test-results/<pass>.
# The stack and its volumes are removed on exit. Needs the SDK built (npm run build) and the wallet built in
# ../aiwallet, or AIWALLET_DIST.
set -euo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)"
cd "$here"
"$here/scripts/package.sh" > /dev/null

trap 'docker compose --profile cli down -v' EXIT
docker compose up -d --wait

wp() {
  docker compose run --rm -T cli wp "$@"
}

# A password made for this run, which the editor test signs in with.
export WP_ADMIN_PASSWORD="$(openssl rand -hex 12)"
wp core install --url=http://localhost:5046 --title='Sourdough Club' --admin_user=admin \
  --admin_password="$WP_ADMIN_PASSWORD" --admin_email=admin@example.com --skip-email
wp rewrite structure '/%postname%/'
wp plugin activate aiconnect
wp option update aiconnect_dev_id CkGjwUJL7S9F2FYyvFnh1ShgznwmoafdqD2BXZMzNnca
wp post create --post_type=post --post_status=publish --post_title='Feeding a sourdough starter' \
  --post_content='<!-- wp:paragraph --><p>Feed the starter twice a day with equal weights of flour and water.</p><!-- /wp:paragraph -->'
wp post create --post_type=post --post_status=publish --post_title='Shaping a loaf' \
  --post_content='<!-- wp:heading --><h2>Shaping</h2><!-- /wp:heading --><!-- wp:paragraph --><p title="tension &gt; speed">Fold the dough&apos;s edges in.</p><!-- /wp:paragraph --><!-- wp:list --><ul><li>Fold</li><li>Roll</li></ul><!-- /wp:list -->'
wp post create --post_type=post --post_status=publish --post_title='Cold proofing for members' --tags_input=members \
  --post_content='<!-- wp:paragraph --><p>Proof the dough at 4 degrees for 14 hours.</p><!-- /wp:paragraph -->'
wp post create --post_type=post --post_status=draft --post_title='Draft about rye bread' \
  --post_content='This draft stays out of the tools.'
# A page longer than one part of get_post, whose answer comes after the first part.
questions="$(for n in $(seq 1 200); do
  printf '<!-- wp:paragraph --><p>Question %d: every class starts at nine and ends at noon.</p><!-- /wp:paragraph -->' "$n"
done)"
wp post create --post_type=page --post_status=publish --post_title='Class questions' \
  --post_content="$questions<!-- wp:paragraph --><p>Can I get a refund? Cancel up to 48 hours before a class for a full refund.</p><!-- /wp:paragraph -->"
wp post create --post_type=page --post_status=publish --post_name=ask --post_title='Ask the club' \
  --post_content='[aiconnect_chat variant="inline" heading="Ask the club"]'
wp post create --post_type=page --post_status=publish --post_name=ask-block --post_title='Ask with the block' \
  --post_content='<!-- wp:aiconnect/chat {"variant":"popup","launcherLabel":"Ask the club"} /-->'

WP_PERMALINKS=pretty npx playwright test -c "$here/playwright.config.ts" --output "$here/test-results/pretty" "$@"

wp rewrite structure ''
WP_PERMALINKS=plain npx playwright test -c "$here/playwright.config.ts" --output "$here/test-results/plain" \
  signIn "$@"

# WooCommerce 10.7.1, the last version that runs on the WordPress 6.8 of compose.yaml, with a product for each way
# a shop shows a price and its stock, on pretty permalinks again, which the address of the MCP server needs.
wp rewrite structure '/%postname%/'
wp plugin install woocommerce --version=10.7.1 --activate
product() {
  wp wc product create --user=admin --porcelain "$@"
}
cap="$(product --name='Trail Runner Cap' --regular_price=25)"
product --name='Trail Runner Shoes' --regular_price=120 --sale_price=89 --manage_stock=true --stock_quantity=14 \
  --description='Lightweight trail running shoes with a grippy outsole for wet paths.'
socks="$(product --name='Trail Runner Socks' --regular_price=15 --in_stock=false)"
shirt="$(product --name='Trail Runner Shirt' --type=variable \
  --attributes='[{"name":"Size","options":["S","L"],"variation":true}]')"
wp wc product_variation create "$shirt" --user=admin --regular_price=30 --attributes='[{"name":"Size","option":"S"}]'
wp wc product_variation create "$shirt" --user=admin --regular_price=35 --attributes='[{"name":"Size","option":"L"}]'
product --name='Trail Runner Kit' --type=grouped --grouped_products="[$cap,$socks]"
WP_WOOCOMMERCE=active npx playwright test -c "$here/playwright.config.ts" --output "$here/test-results/woocommerce" \
  woocommerce.e2e "$@"
