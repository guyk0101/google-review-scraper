import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const { shouldStopForRange } = createRequire(import.meta.url)("../scrape.js");

const now = new Date(2026, 11, 28, 12);
const cutoff = new Date(2026, 3, 28, 12);
const options = { rangeStopTailCount: 4 };
const feed = (...groups) =>
  groups.flatMap(([count, dateText]) => Array.from({ length: count }, () => ({ dateText })));
const stops = (reviews, sortedByNewest = true) =>
  shouldStopForRange(reviews, cutoff, options, { sortedByNewest, now });

test("stops once a sorted feed passes the window", () => {
  assert.equal(stops(feed([20, "1 個月前"], [10, "7 個月前"], [4, "1 年前"])), true);
});

test("keeps going while the end of the feed is inside the window", () => {
  assert.equal(stops(feed([20, "1 個月前"], [10, "7 個月前"], [3, "1 年前"])), false);
});

test("one old review near the top does not disable the stop", () => {
  const reviews = feed([3, "1 週前"], [1, "2 年前"], [20, "3 個月前"], [6, "1 年前"]);
  assert.equal(stops(reviews), true);
});

test("one old review near the top does not cause an early stop", () => {
  const reviews = feed([3, "1 週前"], [1, "2 年前"], [20, "3 個月前"]);
  assert.equal(stops(reviews), false);
});

test("a feed in relevance order does not stop", () => {
  const mixed = Array.from({ length: 8 }, () => feed([1, "2 年前"], [1, "1 週前"], [1, "5 個月前"])).flat();
  assert.equal(stops([...mixed, ...feed([4, "3 年前"])]), false);
});

test("without a confirmed newest sort, reviews that happen to be in order do not stop", () => {
  assert.equal(stops(feed([1, "1 個月前"], [4, "1 年前"]), false), false);
});

test("equal relative dates stay equal with the default clock", () => {
  const reviews = feed([600, "1 個月前"], [300, "5 個月前"], [100, "2 年前"]);
  const recentCutoff = new Date();
  recentCutoff.setMonth(recentCutoff.getMonth() - 8);
  for (let i = 0; i < 100; i += 1) {
    assert.equal(shouldStopForRange(reviews, recentCutoff, options, { sortedByNewest: true }), true);
  }
});
