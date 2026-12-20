import { describe, expect, it } from "vitest";
import { computeGitHubSignature, verifyGitHubSignature } from "./webhook";

const SECRET = "test-webhook-secret";
const BODY = JSON.stringify({
  action: "opened",
  pull_request: { number: 12, head: { sha: "abc123" } },
  repository: { full_name: "GLORY-JAIN/pr-review-bot" },
});

describe("verifyGitHubSignature", () => {
  it("accepts a valid signature", () => {
    const signature = computeGitHubSignature(BODY, SECRET);
    expect(verifyGitHubSignature(BODY, signature, SECRET)).toBe(true);
  });

  it("matches GitHub's documented test vector", () => {
    // From GitHub's webhook docs: secret "It's a Secret to Everybody",
    // payload "Hello, World!" produces this exact signature.
    expect(
      verifyGitHubSignature(
        "Hello, World!",
        "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17",
        "It's a Secret to Everybody",
      ),
    ).toBe(true);
  });

  it("rejects a signature made with the wrong secret", () => {
    const signature = computeGitHubSignature(BODY, "some-other-secret");
    expect(verifyGitHubSignature(BODY, signature, SECRET)).toBe(false);
  });

  it("rejects a tampered body", () => {
    const signature = computeGitHubSignature(BODY, SECRET);
    const tampered = BODY.replace('"number":12', '"number":13');
    expect(verifyGitHubSignature(tampered, signature, SECRET)).toBe(false);
  });

  it("rejects a missing signature header", () => {
    expect(verifyGitHubSignature(BODY, null, SECRET)).toBe(false);
    expect(verifyGitHubSignature(BODY, undefined, SECRET)).toBe(false);
    expect(verifyGitHubSignature(BODY, "", SECRET)).toBe(false);
  });

  it("rejects malformed signature headers without throwing", () => {
    expect(verifyGitHubSignature(BODY, "not-a-signature", SECRET)).toBe(false);
    expect(verifyGitHubSignature(BODY, "sha1=abc123", SECRET)).toBe(false);
    expect(verifyGitHubSignature(BODY, "sha256=xyz", SECRET)).toBe(false);
    expect(verifyGitHubSignature(BODY, "sha256=", SECRET)).toBe(false);
  });

  it("rejects when the secret is not configured", () => {
    const signature = computeGitHubSignature(BODY, SECRET);
    expect(verifyGitHubSignature(BODY, signature, undefined)).toBe(false);
    expect(verifyGitHubSignature(BODY, signature, "")).toBe(false);
  });
});
