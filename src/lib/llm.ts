/**
 * A provider-agnostic LLM client over plain fetch.
 *
 * Almost every LLM provider now exposes an "OpenAI-compatible" chat
 * completions endpoint, so one small client works for Gemini (free tier,
 * our default), OpenAI, Groq, OpenRouter, a local Ollama, etc. — switching
 * providers is an env-var change, not a code change. Same philosophy as
 * the GitHub client in Phase 2: no SDK, so the moving parts stay visible.
 *
 * Env vars:
 *   LLM_API_KEY   required to enable AI reviews (absent → heuristic fallback)
 *   LLM_BASE_URL  default: Gemini's OpenAI-compatible endpoint
 *   LLM_MODEL     default: a Gemini Flash model (confirm the exact current
 *                 name in Google AI Studio — model names change often)
 */

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export type LlmConfig = {
  apiKey: string;
  baseUrl: string;
  model: string;
};

export const DEFAULT_LLM_BASE_URL =
  "https://generativelanguage.googleapis.com/v1beta/openai/";
// Sensible current default at time of writing; Glory should confirm the
// exact model name available to her key in Google AI Studio and set
// LLM_MODEL explicitly if it differs.
export const DEFAULT_LLM_MODEL = "gemini-2.5-flash";

/** Read config from the environment; null means "AI review not configured". */
export function getLlmConfig(
  env: Record<string, string | undefined> = process.env,
): LlmConfig | null {
  const apiKey = env.LLM_API_KEY?.trim();
  if (!apiKey) return null;
  return {
    apiKey,
    baseUrl: env.LLM_BASE_URL?.trim() || DEFAULT_LLM_BASE_URL,
    model: env.LLM_MODEL?.trim() || DEFAULT_LLM_MODEL,
  };
}

export class LlmError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "LlmError";
    this.status = status;
  }
}

export type ChatCompletionOptions = {
  config: LlmConfig;
  messages: ChatMessage[];
  /** Low by default: code review wants consistency, not creativity. */
  temperature?: number;
  timeoutMs?: number;
  /** Injectable for tests; defaults to global fetch. */
  fetchFn?: typeof fetch;
};

/**
 * One chat completion, returning the assistant's text.
 * Asks for JSON mode (response_format) since our caller always wants JSON;
 * if a provider rejects that parameter, retries once without it — the
 * caller's Zod validation is the real guarantee either way.
 */
export async function chatCompletion(options: ChatCompletionOptions): Promise<string> {
  const { config, messages, temperature = 0.2, timeoutMs = 60_000, fetchFn = fetch } = options;
  const url = `${config.baseUrl.replace(/\/$/, "")}/chat/completions`;

  const attempt = async (jsonMode: boolean): Promise<Response> =>
    fetchFn(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        temperature,
        ...(jsonMode ? { response_format: { type: "json_object" } } : {}),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

  let response: Response;
  try {
    response = await attempt(true);
    if (response.status === 400) {
      // Some OpenAI-compatible providers don't support response_format.
      // One retry without it is cheaper than failing the whole review.
      const bodyText = await response.clone().text().catch(() => "");
      if (/response_format|json/i.test(bodyText)) {
        response = await attempt(false);
      }
    }
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      throw new LlmError(`LLM request timed out after ${timeoutMs}ms`);
    }
    throw new LlmError("LLM request failed (network error)");
  }

  if (!response.ok) {
    // Never include the API key or full provider body in errors/logs.
    const hint =
      response.status === 401 || response.status === 403
        ? "check LLM_API_KEY"
        : response.status === 404
          ? "check LLM_MODEL / LLM_BASE_URL"
          : response.status === 429
            ? "rate limited or quota exhausted"
            : "provider error";
    throw new LlmError(`LLM request failed: HTTP ${response.status} (${hint})`, response.status);
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new LlmError("LLM returned a non-JSON response envelope");
  }

  const content = (data as { choices?: { message?: { content?: unknown } }[] })
    ?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || content.trim() === "") {
    throw new LlmError("LLM returned an empty completion");
  }
  return content;
}
