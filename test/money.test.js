import { test } from "node:test";
import assert from "node:assert/strict";
import { toSubunit, fromSubunit, formatKES } from "../lib/money.js";

test("KES amounts become cents for Paystack", () => {
  assert.equal(toSubunit(1500), 150000);
  assert.equal(toSubunit("1500"), 150000);
  assert.equal(toSubunit("1500.5"), 150050);
  assert.equal(toSubunit("19.99"), 1999);
  assert.equal(toSubunit(0.29), 29);
});

test("floating point never leaks into the amount", () => {
  assert.equal(toSubunit(1.1), 110);
  assert.equal(toSubunit(4.35), 435);
  assert.ok(Number.isInteger(toSubunit("1234.56")));
});

test("bad amounts are refused", () => {
  for (const bad of [0, "0", -5, "-5", "12.345", "abc", "", null, undefined, NaN, Infinity, "1e3", "1,500"]) {
    assert.throws(() => toSubunit(bad), RangeError, String(bad));
  }
  assert.throws(() => toSubunit(10_000_001), /cap/);
});

test("cents convert back and format for people", () => {
  assert.equal(fromSubunit(150050), 1500.5);
  assert.throws(() => fromSubunit(1.5));
  assert.equal(formatKES(150000), "KES 1,500.00");
});
