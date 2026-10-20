import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { signPayload, isValidSignature } from "../lib/signature.js";

const KEY = "sk_test_signature_key";
const body = Buffer.from(JSON.stringify({ event: "charge.success", data: { reference: "ORD-abc123-0123456789abcdef" } }));

test("the signature is HMAC SHA512 hex of the raw body", () => {
  assert.equal(signPayload(body, KEY), createHmac("sha512", KEY).update(body).digest("hex"));
  assert.equal(signPayload(body, KEY).length, 128);
});

test("a correct signature passes, upper case hex too", () => {
  const sig = signPayload(body, KEY);
  assert.equal(isValidSignature(body, sig, KEY), true);
  assert.equal(isValidSignature(body, sig.toUpperCase(), KEY), true);
});

test("a wrong key, a changed body or a missing header fails", () => {
  const sig = signPayload(body, KEY);
  assert.equal(isValidSignature(body, sig, "sk_test_other"), false);
  assert.equal(isValidSignature(Buffer.from(body.toString().replace("abc123", "abc124")), sig, KEY), false);
  assert.equal(isValidSignature(body, undefined, KEY), false);
  assert.equal(isValidSignature(body, "", KEY), false);
  assert.equal(isValidSignature(body, sig, ""), false);
});

test("a signature of the wrong length fails without throwing", () => {
  assert.equal(isValidSignature(body, "abc", KEY), false);
  assert.equal(isValidSignature(body, signPayload(body, KEY) + "00", KEY), false);
});

test("re-serialised JSON fails: the check must run on the raw bytes", () => {
  const pretty = Buffer.from(JSON.stringify(JSON.parse(body.toString()), null, 2));
  assert.equal(isValidSignature(pretty, signPayload(body, KEY), KEY), false);
});
