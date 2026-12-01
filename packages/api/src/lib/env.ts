function required(key: string): string {
  const val = process.env[key];
  if (!val) throw new Error(`Missing required env var: ${key}`);
  return val;
}

function optional(key: string, fallback: string): string {
  return process.env[key] || fallback;
}

export const env = {
  get DATABASE_URL() {
    return optional("DATABASE_URL", "");
  },
  get OPENROUTER_API_KEY() {
    // Optional - AI features disabled if not set
    return optional("OPENROUTER_API_KEY", "");
  },
  // sailresearch.com inference (OpenAI-compatible). When set, inference routes
  // through sail instead of OpenRouter. Optional — falls back to OpenRouter.
  get SAIL_RESEARCH_API_KEY() {
    return optional("SAIL_RESEARCH_API_KEY", "");
  },
  // Which inference provider to use by default: "openrouter" (default) or "sail".
  // OpenRouter is the default even when a sail key is present — sail is used only
  // when explicitly selected here, or per-request by an admin's model override.
  get INFERENCE_PROVIDER() {
    return optional("INFERENCE_PROVIDER", "openrouter") as "openrouter" | "sail";
  },
  // Which backend runs tax document vision extraction: "vertex" (default, keeps
  // the document inside our GCP project) or "openai-compatible" (sends it to a
  // third party — see lib/vision/openai-compatible.ts).
  get VISION_PROVIDER() {
    return optional("VISION_PROVIDER", "vertex");
  },
  // Only for VISION_PROVIDER=openai-compatible. The default (vertex) needs no
  // configuration at all: credentials and project both come from ADC.
  get VISION_API_URL() {
    return optional("VISION_API_URL", "");
  },
  get VISION_API_KEY() {
    return optional("VISION_API_KEY", "");
  },
  get VISION_MODEL() {
    return optional("VISION_MODEL", "");
  },
  // Enable OpenRouter's server-side web search on the chat agent. On by default;
  // set to "false" to turn off (it adds per-request search cost and latency).
  get WEB_SEARCH_ENABLED() {
    return optional("WEB_SEARCH_ENABLED", "true") === "true";
  },
  get WEB_SEARCH_MAX_RESULTS() {
    return parseInt(optional("WEB_SEARCH_MAX_RESULTS", "3"), 10);
  },
  get ENCRYPTION_KEY() {
    return required("ENCRYPTION_KEY");
  },
  get PLAID_CLIENT_ID() {
    return required("PLAID_CLIENT_ID");
  },
  get PLAID_SECRET() {
    return required("PLAID_SECRET");
  },
  get PLAID_ENV() {
    return optional("PLAID_ENV", "sandbox") as "sandbox" | "development" | "production";
  },
  // Public HTTPS URL Plaid POSTs item updates to, e.g.
  // https://api.example.com/api/plaid/webhook. Empty in local dev (Plaid can't
  // reach localhost), which simply means no webhook is registered and the cron
  // remains the only sync trigger.
  get PLAID_WEBHOOK_URL() {
    return optional("PLAID_WEBHOOK_URL", "");
  },
  // HTTPS universal link the iOS app receives OAuth bank sign-ins on, e.g.
  // https://app.example.com/plaid-oauth. Must be registered as an allowed
  // redirect URI in the Plaid dashboard and covered by the apple-app-site-association
  // file. Sent only on link tokens the native app requests (the web flow handles
  // OAuth in Link's own popup). Empty = OAuth banks can't finish in the iOS app.
  get PLAID_REDIRECT_URI() {
    return optional("PLAID_REDIRECT_URI", "");
  },
  get PORT() {
    return parseInt(optional("PORT", "3000"), 10);
  },
  // Multi-tenant (the default) isolates every household and never grants admin
  // on signup. Single-tenant is an explicit opt-in for a personal/internal
  // deployment where the operator is the only user.
  //
  // Reads as single-tenant ONLY for the exact string "false". Unset, empty,
  // "FALSE", "0" or any typo all resolve to multi-tenant, because the failure
  // mode of this flag is handing the admin console to every stranger who signs
  // up. The dangerous state has to be spelled correctly, on purpose.
  get MULTI_TENANT() {
    return optional("MULTI_TENANT", "true") !== "false";
  },
  // Hosted deployments state general allocation guidance in generated portfolio
  // actions instead of the reader's own holdings and figures. Self-hosted
  // deployments (the default) are unaffected.
  get HOSTED_MODE() {
    return optional("HOSTED_MODE", "false") === "true";
  },
  get APP_ENV() {
    return optional("APP_ENV", process.env.NODE_ENV || "dev");
  },
  // Total USD of model spend one process may run up before lib/llm.ts starts
  // throwing — the stop on a local test loop that would otherwise bill all
  // night. NEVER enforced in production, where failing a request costs more
  // than the spend; production is bounded by the frontier-escalation ceiling in
  // services/strategy-section.ts instead. Set to 0 to disable it locally.
  get LLM_DEV_SPEND_CAP_USD() {
    return parseFloat(optional("LLM_DEV_SPEND_CAP_USD", "2"));
  },
  // The plan writer as a tool-using agent (lib/plan-agent.ts): "on" or "off".
  // Off, the Default and scenario writes make today's one call with no tools.
  get PLAN_WRITER_AGENT() {
    return optional("PLAN_WRITER_AGENT", "off") === "on";
  },
  // How the plan uses the agent's suggestions: "apply-then-tell" (the default)
  // writes the plan as if each pending one were approved and marks it as a
  // guess; "ask-first" writes the plan on the data as it is.
  get SUGGESTIONS_MODE() {
    return optional("SUGGESTIONS_MODE", "apply-then-tell") === "ask-first" ? ("ask-first" as const) : ("apply-then-tell" as const);
  },
  // The suggestions job (lib/suggestions-job.ts): "on" runs it from
  // POST /cron/suggestions and, without CRON_EXTERNAL, the local schedule.
  // Off by default: the endpoint answers { off: true } and nothing runs.
  get SUGGESTIONS_JOB() {
    return optional("SUGGESTIONS_JOB", "off") === "on";
  },
  // The suggestions job's spend in one run, USD: no household is claimed
  // once the run has spent it (each household is capped at $0.15 on its own).
  get SUGGESTIONS_RUN_CAP_USD() {
    const n = parseFloat(optional("SUGGESTIONS_RUN_CAP_USD", "5"));
    return Number.isFinite(n) && n > 0 ? n : 5;
  },
  // Development only: "claude-cli" runs the plan writer agent through the
  // developer's own Claude Code CLI (lib/dev/plan-agent-claude-cli.ts) instead
  // of OpenRouter. Anything else, or any production process, is "openrouter".
  get PLAN_LLM_PROVIDER() {
    const devProcess = process.env.NODE_ENV !== "production" && !process.env.K_SERVICE;
    return devProcess && optional("PLAN_LLM_PROVIDER", "openrouter") === "claude-cli" ? ("claude-cli" as const) : ("openrouter" as const);
  },
  get STRIPE_SECRET_KEY() {
    return optional("STRIPE_SECRET_KEY", "");
  },
  get STRIPE_WEBHOOK_SECRET() {
    return optional("STRIPE_WEBHOOK_SECRET", "");
  },
  get STRIPE_PRICE_PRO_MONTHLY() {
    return optional("STRIPE_PRICE_PRO_MONTHLY", "");
  },
  // Web app origin — used for Stripe Checkout/Portal success & return URLs.
  get APP_URL() {
    return optional("APP_URL", "http://localhost:5173");
  },
  get WORKOS_API_KEY() {
    return optional("WORKOS_API_KEY", "");
  },
  get WORKOS_CLIENT_ID() {
    return optional("WORKOS_CLIENT_ID", "");
  },
  // Where WorkOS sends the browser back after Google OAuth. Must be registered in WorkOS.
  get WORKOS_REDIRECT_URI() {
    return optional("WORKOS_REDIRECT_URI", `${this.APP_URL}/api/auth/google/callback`);
  },
  // Cloudflare Email Service (transactional send). All three must be set for
  // invite emails to go out; otherwise the invite flow logs the accept link.
  get CLOUDFLARE_EMAIL_TOKEN() {
    return optional("CLOUDFLARE_EMAIL_TOKEN", "");
  },
  get CLOUDFLARE_EMAIL_ACCOUNT_ID() {
    return optional("CLOUDFLARE_EMAIL_ACCOUNT_ID", "");
  },
  // A verified sender on the domain onboarded for Cloudflare Email Sending.
  get CLOUDFLARE_EMAIL_FROM() {
    return optional("CLOUDFLARE_EMAIL_FROM", "");
  },
};
