import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * GitHub webhook signature verification.
 *
 * When a webhook secret is configured, GitHub signs every delivery with
 * HMAC-SHA256 and sends the result in the `x-hub-signature-256` header,
 * formatted as `sha256=<hex digest>`. We recompute the HMAC over the
 * *raw* request body using our copy of the secret and compare.
 *
 * If the digests match, the request really came from GitHub and the body
 * was not tampered with in transit. If they don't, we reject the request.
 */

/** Compute the `sha256=...` signature GitHub would send for this body. */
export function computeGitHubSignature(
  rawBody: string | Buffer,
  secret: string,
): string {
  const digest = createHmac("sha256", secret).update(rawBody).digest("hex");
  return `sha256=${digest}`;
}

/**
 * Verify a GitHub webhook signature.
 *
 * Returns false (never throws) for a missing secret, a missing or
 * malformed signature header, or a body that doesn't match the signature.
 */
export function verifyGitHubSignature(
  rawBody: string | Buffer,
  signatureHeader: string | null | undefined,
  secret: string | null | undefined,
): boolean {
  if (!secret || !signatureHeader) {
    return false;
  }

  // GitHub's format is exactly `sha256=` followed by 64 hex characters.
  if (!/^sha256=[0-9a-f]{64}$/i.test(signatureHeader)) {
    return false;
  }

  const expected = Buffer.from(computeGitHubSignature(rawBody, secret));
  const actual = Buffer.from(signatureHeader.toLowerCase());

  // timingSafeEqual throws if the buffers differ in length, so check first.
  // (The regex above already guarantees equal length, but stay defensive.)
  if (expected.length !== actual.length) {
    return false;
  }

  // Constant-time comparison: a normal `===` returns as soon as it finds a
  // mismatching character, which leaks how many leading characters were
  // correct through response timing. timingSafeEqual always compares every
  // byte, so an attacker can't guess the signature character by character.
  return timingSafeEqual(expected, actual);
}
