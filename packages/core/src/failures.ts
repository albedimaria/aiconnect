// The failures a site words for the visitor, each named by a code. The wallet sets the code on every failure it
// sends a page, and the SDK sets it on the failures of a web account, so a site's interface tells the visitor in
// their own language what happened and what to do, whichever wallet or account answered. The HTTP status of a
// failure stays as it was, for sites that read it. A wallet older than the codes sends none; its failures are
// read from their reason and their status, as far as those say.

export const WALLET_FAILURE_CODES = [
  // TensorPass's plan, as its gateway refuses: no active subscription, the month's budget spent, or a level of
  // intelligence the plan does not include.
  'plan_inactive',
  'plan_budget_spent',
  'plan_level_not_included',
  // TensorPass's free answers, for a site that set its site key (freeAnswers/freeAnswers.ts): the visitor's answers on
  // the site are used, the free answers are paused for the day, they are not available to this visitor, or the week's
  // answers of a TensorPass account without a plan are used.
  'free_used',
  'free_busy',
  'free_refused',
  'free_week_used',
  // The account that answers: its sign in was refused, its API key was refused, it has no credit left, it reached
  // its provider's limit for now, or the conversation is longer than its model reads.
  'account_signed_out',
  'account_key_invalid',
  'account_no_credit',
  'account_limit',
  'conversation_too_long',
  // The account's provider: it fails, cannot be reached, does not offer the model, refused the request for
  // another reason, or stopped in the middle of the answer.
  'provider_down',
  'provider_unreachable',
  'model_unavailable',
  'provider_refused',
  'answer_interrupted',
  // The room the wallet gives each site: chats running at once and asked in a minute, the tokens of a day,
  // the minutes of dictation of a day.
  'site_busy',
  'site_daily_limit',
  'site_dictation_limit',
  // The wallet itself.
  'wallet_locked',
  'wallet_not_set_up',
  'no_account',
  'account_removed',
  'site_not_connected',
  'approval_needed',
  'site_declined',
  'wallet_window_closed',
  'wallet_stopped',
  'answer_stopped',
  'wallet_updated',
  'wallet_error',
  'dictation_unavailable',
  // The site's own tools, which the SDK loads and calls, and the images a site's AI SDK sent inside tool results to
  // a connection or a model that takes none there.
  'site_tools_failed',
  'tool_images_unsupported',
] as const;

export type WalletFailureCode = (typeof WALLET_FAILURE_CODES)[number];

const CODES = new Set<unknown>(WALLET_FAILURE_CODES);

/** Whether a value read from a wallet's message is one of the codes. */
export function isFailureCode(value: unknown): value is WalletFailureCode {
  return CODES.has(value);
}

// The refusals an older wallet gives a connection, and the code each one has now.
const REFUSAL_CODES: Record<string, WalletFailureCode> = {
  declined: 'site_declined',
  closed: 'wallet_window_closed',
  interrupted: 'wallet_stopped',
};

// The status an older wallet sends a page it was updated under.
const WALLET_UPDATED_STATUS = 410;
const TOO_MANY_REQUESTS = 429;
const SERVER_ERROR = 500;

/** The code of a failure, read from its own code, or from the reason and status of an older wallet's. */
export function failureCodeOf(error: unknown): WalletFailureCode | null {
  const { code, reason, status } = (error ?? {}) as { code?: unknown; reason?: unknown; status?: unknown };
  if (isFailureCode(code)) {
    return code;
  }
  if (typeof reason === 'string' && reason in REFUSAL_CODES) {
    return REFUSAL_CODES[reason];
  }
  if (status === WALLET_UPDATED_STATUS) {
    return 'wallet_updated';
  }
  if (status === TOO_MANY_REQUESTS) {
    return 'account_limit';
  }
  return typeof status === 'number' && status >= SERVER_ERROR ? 'provider_down' : null;
}

// The codes the plan gateway and the providers give their refusals that name a failure more precisely than
// its status. A 400 covers many refusals, so only a code tells an invalid key from other bad requests: OpenAI's
// `invalid_api_key`, which providers that copy its codes give too, and Google's reason `API_KEY_INVALID`.
// OpenRouter numbers its codes with the status, so a 402 or a 403 that a budget stopped is told from other
// refusals by its `limit_source`: the key's own limit, one its workspace or a guardrail sets, or the in flight
// budget, whose 402 is temporary and carries Retry-After, so it reads as a limit reached for now.
const PROVIDER_CODES: Record<string, WalletFailureCode> = {
  plan_inactive: 'plan_inactive',
  plan_budget_spent: 'plan_budget_spent',
  plan_level_not_included: 'plan_level_not_included',
  plan_free_used: 'free_used',
  plan_free_busy: 'free_busy',
  plan_free_refused: 'free_refused',
  plan_free_pass_required: 'free_refused',
  plan_free_week_used: 'free_week_used',
  plan_token_invalid: 'account_signed_out',
  plan_session_ended: 'account_signed_out',
  plan_rate_limited: 'account_limit',
  plan_site_rate_limited: 'site_busy',
  plan_service_unavailable: 'provider_down',
  insufficient_quota: 'account_no_credit',
  context_length_exceeded: 'conversation_too_long',
  invalid_api_key: 'account_key_invalid',
  API_KEY_INVALID: 'account_key_invalid',
  model_not_found: 'model_unavailable',
  openrouter_key_limit: 'account_limit',
  openrouter_workspace_budget: 'account_limit',
  openrouter_guardrail_budget: 'account_limit',
  openrouter_in_flight_budget: 'account_limit',
};

const PAYMENT_REQUIRED = 402;
// A chat endpoint's address is fixed, so what it does not find is the model: an unknown or retired one.
const NOT_FOUND = 404;
const TOO_LARGE = 413;

/**
 * The code of an account's refusal, from the code its provider gave it and its HTTP status; without a status,
 * the provider could not be reached.
 */
export function refusalCodeOf(status: number | undefined, providerCode?: string): WalletFailureCode {
  if (providerCode !== undefined && Object.hasOwn(PROVIDER_CODES, providerCode)) {
    return PROVIDER_CODES[providerCode];
  }
  if (status === undefined) {
    return 'provider_unreachable';
  }
  // Only a 401 says the credential no longer opens the account, and only a 401 signs the visitor out of it
  // (openAiCompatibleSession.ts). A 403 refuses this request: OpenRouter gives it to a question its moderation
  // flagged, a guardrail or a model's content filter blocked, or a provider refused, so it reads as a refusal.
  if (status === 401) {
    return 'account_signed_out';
  }
  if (status === PAYMENT_REQUIRED) {
    return 'account_no_credit';
  }
  if (status === NOT_FOUND) {
    return 'model_unavailable';
  }
  if (status === TOO_LARGE) {
    return 'conversation_too_long';
  }
  if (status === TOO_MANY_REQUESTS) {
    return 'account_limit';
  }
  return status >= SERVER_ERROR ? 'provider_down' : 'provider_refused';
}
