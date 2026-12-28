"use strict";

const assert = require("node:assert/strict");
const { test, describe } = require("node:test");

const { toVisualOrder, isRtl, wrap } = require("../lib/bidi");

describe("bidi visual order for drawtext", () => {
  test("leaves pure latin text untouched", () => {
    assert.equal(toVisualOrder("ShiBass - Wait for the drop"), "ShiBass - Wait for the drop");
  });

  test("reverses a Hebrew word so it paints right to left", () => {
    assert.equal(toVisualOrder("שלום"), "םולש");
  });

  test("keeps latin and digits readable inside a Hebrew line", () => {
    // Visually (right to left): חכו לדרופ then 142 BPM on the left.
    assert.equal(toVisualOrder("חכו לדרופ 142 BPM"), "142 BPM פורדל וכח");
  });

  test("round-trips: reordering twice returns the original", () => {
    const original = "הדרופ הזה בנוי מ 3 שכבות";
    assert.equal(toVisualOrder(toVisualOrder(original)), original);
  });

  test("mirrors brackets inside an RTL run", () => {
    assert.equal(toVisualOrder("(שלום)"), "(םולש)");
  });

  test("handles each line of a multi-line caption separately", () => {
    assert.equal(toVisualOrder("שלום\nHello"), "םולש\nHello");
  });

  test("empty and nullish input is safe", () => {
    assert.equal(toVisualOrder(""), "");
    assert.equal(toVisualOrder(null), "");
    assert.equal(toVisualOrder(undefined), "");
  });

  test("detects paragraph direction from the first strong character", () => {
    assert.equal(isRtl("שלום world"), true);
    assert.equal(isRtl("world שלום"), false);
    assert.equal(isRtl("142 שלום"), true);
    assert.equal(isRtl("!!!"), false);
  });
});

describe("caption wrapping", () => {
  test("breaks on word boundaries within the limit", () => {
    assert.deepEqual(wrap("wait for the drop right now", 12), ["wait for the", "drop right", "now"]);
  });

  test("never splits a word that is longer than the limit", () => {
    assert.deepEqual(wrap("supercalifragilistic", 8), ["supercalifragilistic"]);
  });

  test("collapses whitespace and handles empty input", () => {
    assert.deepEqual(wrap("  a   b  ", 10), ["a b"]);
    assert.deepEqual(wrap(""), []);
  });
});
