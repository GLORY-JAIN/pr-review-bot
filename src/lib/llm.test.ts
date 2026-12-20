import { describe, expect, it, vi } from "vitest";
import {
  chatCompletion,
  getLlmConfig,
  DEFAULT_LLM_BASE_URL,
  DEFAULT_LLM_MODEL,
  type LlmConfig,
} from "./llm";

const config: LlmConfig = {
  apiKey: "test-key",
  baseUrl: "https://llm.example.test/v1/",
  model: "test-model",
};

const okResponse = (content: string) =>
  new Response(
    JSON.stringify({ choices: [{ message: { content } }] }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );

describe("getLlmConfig", () => {
  it("returns null without an API key (AI review disabled)", () => {
    expect(getLlmConfig({})).toBeNull();
    expect(getLlmConfig({ LLM_API_KEY: "  " })).toBeNull();
  });

  it("applies Gemini defaults and honours overrides", () => {
    const c = getLlmConfig({ LLM_API_KEY: "k" });
    expect(c?.baseUrl).toBe(DEFAULT_LLM_BASE_URL);
    expect(c?.model).toBe(DEFAULT_LLM_MODEL);
    const custom = getLlmConfig({
      LLM_API_KEY: "k",
      LLM_BASE_URL: "https://api.openai.com/v1/",
      LLM_MODEL: "gpt-4o-mini",
    });
    expect(custom?.model).toBe("gpt-4o-mini");
  });
});

describe("chatCompletion", () => {
  it("posts to /chat/completions with auth, low temperature and JSON mode", async () => {
    const fetchFn = vi.fn(async () => okResponse('{"ok":true}'));
    const out = await chatCompletion({
      config,
      messages: [{ role: "user", content: "hi" }],
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(out).toBe('{"ok":true}');
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://llm.example.test/v1/chat/completions");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer test-key");
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe("test-model");
    expect(body.temperature).toBe(0.2);
    expect(body.response_format).toEqual({ type: "json_object" });
  });

  it("retries without response_format if the provider rejects it", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "response_format unsupported" }), { status: 400 }),
      )
      .mockResolvedValueOnce(okResponse("{}"));
    const out = await chatCompletion({
      config,
      messages: [{ role: "user", content: "hi" }],
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(out).toBe("{}");
    expect(fetchFn).toHaveBeenCalledTimes(2);
    const secondBody = JSON.parse(
      (fetchFn.mock.calls[1] as unknown as [string, RequestInit])[1].body as string,
    );
    expect(secondBody.response_format).toBeUndefined();
  });

  it("maps HTTP errors to helpful messages without leaking the key", async () => {
    const fetchFn = vi.fn(async () => new Response("nope", { status: 401 }));
    await expect(
      chatCompletion({
        config,
        messages: [{ role: "user", content: "hi" }],
        fetchFn: fetchFn as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/HTTP 401 \(check LLM_API_KEY\)/);
  });

  it("rejects empty completions", async () => {
    const fetchFn = vi.fn(async () => okResponse("   "));
    await expect(
      chatCompletion({
        config,
        messages: [{ role: "user", content: "hi" }],
        fetchFn: fetchFn as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/empty completion/);
  });
});
