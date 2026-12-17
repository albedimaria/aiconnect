<?php
/**
 * The price and stock of a WooCommerce product, as its page shows them, for the product's entry in the MCP tools.
 * WooCommerce keeps both in product meta and its templates print them outside the content, so without them the
 * tools find a product and cannot tell a shopper what it costs or whether it is in stock. A site without
 * WooCommerce gets nothing from this class, even for a post type of its own named product.
 *
 * @package AIConnect
 */

defined( 'ABSPATH' ) || exit;

final class AIConnect_WooCommerce {

	// WooCommerce's stock statuses in the words its product page uses. A status another plugin adds keeps its name.
	const STOCK_STATUSES = array(
		'instock'     => 'in stock',
		'outofstock'  => 'out of stock',
		'onbackorder' => 'on backorder',
	);

	/**
	 * The product's price in the shop's currency and format, its regular and sale price when it is on sale, its
	 * stock status, and its stock quantity when the shop manages its stock. Nothing for a post that is not a
	 * WooCommerce product.
	 *
	 * @param WP_Post $post The loop's current post.
	 */
	public static function product_fields( WP_Post $post ): array {
		$product = 'product' === $post->post_type && function_exists( 'wc_get_product' ) ? wc_get_product( $post ) : null;
		if ( ! $product ) {
			return array();
		}
		return self::price( $product ) + self::stock( $product );
	}

	private static function price( WC_Product $product ): array {
		list( $prices, $regular ) = self::shown_prices( $product );
		if ( ! $prices ) {
			return array();
		}
		$low    = min( $prices );
		$high   = max( $prices );
		$shown  = $low === $high ? self::money( $low ) : sprintf( '%s to %s', self::money( $low ), self::money( $high ) );
		$fields = array( 'price' => $shown );
		// The product's page strikes the regular price through only when it shows one price and one regular price.
		if ( $low === $high && $regular && min( $regular ) === max( $regular ) && $product->is_on_sale() ) {
			$fields['regular_price'] = self::money( min( $regular ) );
			$fields['sale_price']    = $shown;
		}
		return $fields + array( 'currency' => get_woocommerce_currency() );
	}

	/**
	 * The prices the product's page shows, with or without taxes as the shop displays them: those of the
	 * variations of a variable product, of the children of a grouped product, or the product's own. The filters
	 * of pricing plugins apply, so the prices are those a visitor who is not signed in reads.
	 *
	 * @param WC_Product $product The product.
	 * @return array The current prices, then the regular prices, each a list of numbers.
	 */
	private static function shown_prices( WC_Product $product ): array {
		if ( $product instanceof WC_Product_Variable ) {
			$prices = $product->get_variation_prices( true );
			return array( array_map( 'floatval', $prices['price'] ), array_map( 'floatval', $prices['regular_price'] ) );
		}
		if ( $product instanceof WC_Product_Grouped ) {
			// A grouped product's page shows the range of its visible children's prices, and never a sale.
			$children = array_map( 'wc_get_product', $product->get_children() );
			$prices   = array();
			foreach ( array_filter( $children, 'wc_products_array_filter_visible_grouped' ) as $child ) {
				if ( '' !== $child->get_price() ) {
					$prices[] = (float) wc_get_price_to_display( $child );
				}
			}
			return array( $prices, array() );
		}
		if ( '' === $product->get_price() ) {
			return array( array(), array() );
		}
		return array(
			array( (float) wc_get_price_to_display( $product ) ),
			array( (float) wc_get_price_to_display( $product, array( 'price' => $product->get_regular_price() ) ) ),
		);
	}

	private static function stock( WC_Product $product ): array {
		$status   = $product->get_stock_status();
		$fields   = array( 'stock_status' => self::STOCK_STATUSES[ $status ] ?? $status );
		$quantity = $product->managing_stock() ? $product->get_stock_quantity() : null;
		return null === $quantity ? $fields : $fields + array( 'stock_quantity' => $quantity );
	}

	/**
	 * An amount as the shop writes it, such as $89.00 or 89,00 €, as plain text: wc_price() gives markup with the
	 * currency symbol as an HTML entity, and a non-breaking space between the amount and a symbol after it.
	 *
	 * @param float $amount The amount.
	 */
	private static function money( float $amount ): string {
		$text = html_entity_decode( wp_strip_all_tags( wc_price( $amount ) ), ENT_QUOTES | ENT_HTML5, 'UTF-8' );
		return trim( preg_replace( '/\s+/u', ' ', $text ) ?? $text );
	}
}
