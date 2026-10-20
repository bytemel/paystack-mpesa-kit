// Paystack signs every webhook: x-paystack-signature is the HMAC SHA512 (hex) of the raw request body,
// keyed with your secret key. Check it on the exact bytes received, before parsing JSON.
import { createHmac, timingSafeEqual } from "node:crypto";

export function signPayload(rawBody, secretKey) {
  return createHmac("sha512", secretKey).update(rawBody).digest("hex");
}

export function isValidSignature(rawBody, signatureHeader, secretKey) {
  if (!secretKey || typeof signatureHeader !== "string" || !signatureHeader) return false;
  const expected = Buffer.from(signPayload(rawBody, secretKey), "utf8");
  const given = Buffer.from(signatureHeader.trim().toLowerCase(), "utf8");
  // timingSafeEqual throws on different lengths, and the length itself is not a secret.
  if (given.length !== expected.length) return false;
  return timingSafeEqual(given, expected);
}
