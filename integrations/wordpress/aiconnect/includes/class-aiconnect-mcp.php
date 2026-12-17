<?php
/**
 * The site's MCP server, at /wp-json/aiconnect/v1/mcp: the posts and pages the public can read, as two
 * tools the visitor's model calls, with the price and stock of a WooCommerce product. It speaks MCP over
 * Streamable HTTP without sessions and answers in JSON, so it serves POST only.
 *
 * @package AIConnect
 */

defined( 'ABSPATH' ) || exit;

final class AIConnect_Mcp {

	const NAMESPACE = 'aiconnect/v1';
	const ROUTE     = '/mcp';

	// The protocol versions this server speaks, newest first.
	const PROTOCOL_VERSIONS = array( '2025-11-25', '2025-06-18', '2025-03-26' );

	const MAX_RESULTS = 10;
	// The length of one part of a post's text, in characters. A longer text comes in parts the model asks for in turn,
	// within the tool calls the SDK allows for one answer.
	const MAX_CONTENT   = 8000;
	const EXCERPT_WORDS = 40;
	// The start of a block element's tag or of a line break, which separates words once markup is stripped. A
	// space goes before it and wp_strip_all_tags() removes the tag whole, a quoted `>` in its attributes included.
	const BLOCK_TAGS = '/<(?=\/?(?:address|article|aside|blockquote|br|caption|dd|details|div|dl|dt|figcaption|figure|footer|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|summary|table|tbody|td|tfoot|th|thead|tr|ul)\b)/i';

	public static function register_routes(): void {
		register_rest_route(
			self::NAMESPACE,
			self::ROUTE,
			array(
				array(
					'methods'             => 'POST',
					'callback'            => array( self::class, 'handle' ),
					'permission_callback' => '__return_true',
				),
				array(
					'methods'             => 'GET, DELETE',
					'callback'            => array( self::class, 'method_not_allowed' ),
					'permission_callback' => '__return_true',
				),
			)
		);
	}

	public static function method_not_allowed(): WP_REST_Response {
		return new WP_REST_Response( array( 'error' => 'Method not allowed' ), 405, array( 'Allow' => 'POST' ) );
	}

	public static function handle( WP_REST_Request $request ): WP_REST_Response {
		$message = $request->get_json_params();
		$valid   = is_array( $message ) && '2.0' === ( $message['jsonrpc'] ?? null ) && is_string( $message['method'] ?? null );
		if ( ! $valid ) {
			return self::error( null, -32600, 'Invalid request', 400 );
		}
		// A notification, such as notifications/initialized, expects no answer.
		if ( ! array_key_exists( 'id', $message ) ) {
			return new WP_REST_Response( null, 202 );
		}
		$params = is_array( $message['params'] ?? null ) ? $message['params'] : array();
		switch ( $message['method'] ) {
			case 'initialize':
				return self::result( $message['id'], self::initialize( $params ) );
			case 'ping':
				return self::result( $message['id'], new stdClass() );
			case 'tools/list':
				return self::result( $message['id'], array( 'tools' => self::tools() ) );
			case 'tools/call':
				return self::result( $message['id'], self::call( $params ) );
			default:
				return self::error( $message['id'], -32601, 'Method not found', 200 );
		}
	}

	private static function initialize( array $params ): array {
		$asked = $params['protocolVersion'] ?? '';
		return array(
			'protocolVersion' => in_array( $asked, self::PROTOCOL_VERSIONS, true ) ? $asked : self::PROTOCOL_VERSIONS[0],
			'capabilities'    => array( 'tools' => new stdClass() ),
			'serverInfo'      => array(
				'name'    => 'aiconnect-wordpress',
				'version' => AICONNECT_VERSION,
			),
		);
	}

	private static function tools(): array {
		return array(
			array(
				'name'        => 'search_posts',
				'description' => 'Search the posts and pages of this site. Returns each match with its id, title, address, date and excerpt. Use get_post with an id to read one in full.',
				'inputSchema' => array(
					'type'       => 'object',
					'properties' => array(
						'query' => array(
							'type'        => 'string',
							'description' => 'The words to search for, such as a topic or a product name.',
						),
						'limit' => array(
							'type'        => 'integer',
							'minimum'     => 1,
							'maximum'     => self::MAX_RESULTS,
							'description' => 'How many matches to return. Defaults to 5.',
						),
					),
					'required'   => array( 'query' ),
				),
			),
			array(
				'name'        => 'get_post',
				'description' => sprintf(
					'Read one post or page of this site in full, by the id search_posts returned. A text longer than %s characters comes in parts: the result then gives the length of the whole text and, until the last part, next_start, the start to give to read on.',
					number_format( self::MAX_CONTENT )
				),
				'inputSchema' => array(
					'type'       => 'object',
					'properties' => array(
						'id'    => array(
							'type'        => 'integer',
							'description' => 'The id of the post or page.',
						),
						'start' => array(
							'type'        => 'integer',
							'minimum'     => 0,
							'maximum'     => PHP_INT_MAX,
							'description' => 'Where to start reading, in characters: the next_start of the previous part. Defaults to 0.',
						),
					),
					'required'   => array( 'id' ),
				),
			),
		);
	}

	private static function call( array $params ): array {
		$arguments = is_array( $params['arguments'] ?? null ) ? $params['arguments'] : array();
		switch ( $params['name'] ?? '' ) {
			case 'search_posts':
				return self::search_posts( $arguments );
			case 'get_post':
				return self::get_post( $arguments );
			default:
				return self::tool_error( 'Unknown tool.' );
		}
	}

	private static function search_posts( array $arguments ): array {
		$query = trim( (string) ( $arguments['query'] ?? '' ) );
		if ( '' === $query ) {
			return self::tool_error( 'Give the words to search for in query.' );
		}
		$limit   = max( 1, min( self::MAX_RESULTS, (int) ( $arguments['limit'] ?? 5 ) ) );
		$entries = self::read_posts(
			array(
				's'              => $query,
				'posts_per_page' => $limit,
			),
			array( self::class, 'summary' )
		);
		if ( ! $entries ) {
			return self::text( sprintf( 'No post or page matches "%s". Try other words.', $query ) );
		}
		return self::text( self::json( $entries ) );
	}

	private static function get_post( array $arguments ): array {
		$id    = (int) ( $arguments['id'] ?? 0 );
		$start = max( 0, (int) ( $arguments['start'] ?? 0 ) );
		$read  = fn( WP_Post $post ) => self::full_entry( $post, $start );
		// WP_Query reads a p of 0 as no id at all, which would match every post.
		$entries = $id > 0 ? self::read_posts( array( 'p' => $id ), $read ) : array();
		if ( ! $entries ) {
			return self::tool_error( 'No published post or page has this id.' );
		}
		if ( '' === $entries[0]['content'] && $start > 0 ) {
			return self::tool_error( sprintf( 'This text has %d characters. Give a start below it.', $entries[0]['length'] ) );
		}
		return self::text( self::json( $entries[0] ) );
	}

	/**
	 * Reads the posts a query finds among those any visitor can reach: published, without a password, of a public
	 * post type. Each post is read inside the loop, so the filters of the query, of the content and of the
	 * excerpt run as on the post's own page, and a membership or paywall plugin hides from the tools what it
	 * hides from a visitor who is not signed in.
	 *
	 * @param array    $query The query's own arguments.
	 * @param callable $read  Turns the loop's current post into the tool's entry.
	 */
	private static function read_posts( array $query, callable $read ): array {
		$posts   = new WP_Query(
			$query + array(
				'post_type'           => self::public_types(),
				'post_status'         => 'publish',
				'has_password'        => false,
				'ignore_sticky_posts' => true,
				'no_found_rows'       => true,
			)
		);
		$entries = array();
		while ( $posts->have_posts() ) {
			$posts->the_post();
			$entries[] = $read( get_post() );
		}
		wp_reset_postdata();
		return $entries;
	}

	private static function public_types(): array {
		return array_values( array_diff( get_post_types( array( 'public' => true ) ), array( 'attachment' ) ) );
	}

	private static function summary( WP_Post $post ): array {
		return array(
			'id'      => $post->ID,
			'title'   => wp_specialchars_decode( get_the_title( $post ), ENT_QUOTES ),
			'url'     => get_permalink( $post ),
			'date'    => get_post_time( 'Y-m-d', true, $post ),
			'excerpt' => wp_trim_words( self::plain_text( self::shown_excerpt( $post ) ), self::EXCERPT_WORDS, '…' ),
		) + AIConnect_WooCommerce::product_fields( $post );
	}

	/**
	 * The post with the part of its text that begins at start. A text that does not fit in one part gives its
	 * whole length, and next_start until the last part, so the model knows the text goes on and can read the rest
	 * before it answers from the page.
	 *
	 * @param WP_Post $post  The loop's current post.
	 * @param int     $start Where the part begins, in characters.
	 */
	private static function full_entry( WP_Post $post, int $start ): array {
		$content = self::plain_text( self::shown_content( $post ) );
		$length  = mb_strlen( $content );
		$entry   = self::summary( $post ) + array( 'content' => mb_substr( $content, $start, self::MAX_CONTENT ) );
		if ( $start > 0 || $length > self::MAX_CONTENT ) {
			$entry['length'] = $length;
		}
		if ( $start + self::MAX_CONTENT < $length ) {
			$entry['next_start'] = $start + self::MAX_CONTENT;
		}
		return $entry;
	}

	/**
	 * The post's whole content as its page shows it, every page of a paged post included, as the REST API's
	 * posts endpoint renders it.
	 *
	 * @param WP_Post $post The loop's current post.
	 */
	private static function shown_content( WP_Post $post ): string {
		// phpcs:ignore WordPress.NamingConventions.PrefixAllGlobals.NonPrefixedHooknameFound -- WordPress's own filter.
		return apply_filters( 'the_content', $post->post_content );
	}

	/**
	 * The excerpt as the_excerpt() shows it: the one the author wrote, or the start of the shown content.
	 *
	 * @param WP_Post $post The loop's current post.
	 */
	private static function shown_excerpt( WP_Post $post ): string {
		// phpcs:ignore WordPress.NamingConventions.PrefixAllGlobals.NonPrefixedHooknameFound -- WordPress's own filter.
		return apply_filters( 'the_excerpt', get_the_excerpt( $post ) );
	}

	/**
	 * The text of a post without its markup, block comments or shortcodes.
	 *
	 * @param string $html The post's content or excerpt.
	 */
	private static function plain_text( string $html ): string {
		$clean   = strip_shortcodes( $html );
		$spaced  = preg_replace( self::BLOCK_TAGS, ' <', $clean ) ?? $clean;
		$decoded = html_entity_decode( wp_strip_all_tags( $spaced ), ENT_QUOTES | ENT_HTML5, 'UTF-8' );
		return trim( preg_replace( '/\s+/u', ' ', $decoded ) ?? $decoded );
	}

	private static function json( array $value ): string {
		return wp_json_encode( $value, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES );
	}

	private static function text( string $text ): array {
		return array(
			'content' => array(
				array(
					'type' => 'text',
					'text' => $text,
				),
			),
		);
	}

	private static function tool_error( string $message ): array {
		return self::text( $message ) + array( 'isError' => true );
	}

	private static function result( $id, $result ): WP_REST_Response {
		return new WP_REST_Response(
			array(
				'jsonrpc' => '2.0',
				'id'      => $id,
				'result'  => $result,
			)
		);
	}

	/**
	 * A message that is not JSON-RPC answers 400; a request the server cannot serve gets its error in a 200.
	 *
	 * @param mixed  $id      The request's id, or null when it has none.
	 * @param int    $code    The JSON-RPC error code.
	 * @param string $message The error's message.
	 * @param int    $status  The HTTP status.
	 */
	private static function error( $id, int $code, string $message, int $status ): WP_REST_Response {
		$error = array(
			'jsonrpc' => '2.0',
			'id'      => $id,
			'error'   => array(
				'code'    => $code,
				'message' => $message,
			),
		);
		return new WP_REST_Response( $error, $status );
	}
}
