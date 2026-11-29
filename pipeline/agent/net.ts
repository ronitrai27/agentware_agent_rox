// Network trouble between Rox and the services it depends on (the model provider, the Decisions
// API, GitHub, Slack). It is Rox's own infrastructure problem, never a verdict on the user's code:
// it is retried with waits, and if it lasts, the run stops as "infra" with what to check.

/** Every message an error and its causes carry ("fetch failed" hides the real one in `cause`). */
function messages(e: unknown, depth = 0): string {
  if (!e || depth > 4) return "";
  const err = e as {
    message?: unknown;
    code?: unknown;
    name?: unknown;
    cause?: unknown;
  };
  return [err.name, err.code, err.message, messages(err.cause, depth + 1)]
    .filter((x) => typeof x === "string" && x)
    .join(" ");
}

const NETWORK =
  /fetch failed|connection error|ECONNRESET|ECONNREFUSED|ECONNABORTED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|socket hang up|other side closed|\bterminated\b|network (error|is unreachable)|getaddrinfo/i;

/** True when the error is a lost or refused connection, not an answer from the service. */
export function isNetworkError(e: unknown): boolean {
  return NETWORK.test(messages(e));
}

/** "OpenAI", "Anthropic", "Google" from a model id, for the stop reason. */
export function providerOf(modelId: string | undefined): string {
  if (!modelId) return "the model provider";
  if (/^claude/i.test(modelId)) return "Anthropic";
  if (/^gemini/i.test(modelId)) return "Google";
  if (/^(gpt|o\d|chatgpt)/i.test(modelId)) return "OpenAI";
  return "the model provider";
}

/** The reason a run gives when the network stayed down through the retries. */
export function networkStopReason(
  node: string,
  e: unknown,
  modelId: string | undefined,
): string {
  const provider = providerOf(modelId);
  return [
    `Infrastructure issue (not your code): lost connection to ${provider} during ${node}, still down after retrying for about 2 minutes.`,
    `Error: ${messages(e).slice(0, 200)}.`,
    `Check: 1. this machine's internet connection; 2. ${provider}'s status page; 3. any VPN, proxy or firewall in the way; 4. that the API key's account can still be reached. Then run it again (push a new commit, or close and reopen the pull request).`,
  ].join(" ");
}
