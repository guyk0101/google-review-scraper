import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const { getCoverage, getRangeStopReason, normalizeReviews, selectReviews } = createRequire(import.meta.url)("../scrape.js");

const cutoff = new Date();
cutoff.setMonth(cutoff.getMonth() - 3);
const options = { rangeStopTailCount: 4, minReviews: 300, maxMonths: 24 };
let id = 0;
const feed = (...groups) =>
  normalizeReviews(
    groups.flatMap(([count, dateText]) => Array.from({ length: count }, () => ({ id: `r${(id += 1)}`, dateText }))),
    cutoff
  );
const stop = (reviews, extra = {}) =>
  getRangeStopReason(reviews, cutoff, { ...options, ...extra }, { sortedByNewest: true });

test("a busy place covers all 3 months even after 300 reviews", () => {
  assert.equal(stop(feed([310, "1 個月前"])), "");
  const reviews = feed([310, "1 個月前"], [150, "2 個月前"], [6, "4 個月前"]);
  assert.equal(stop(reviews), "range-reached");
  const selected = selectReviews(reviews, cutoff, options);
  assert.equal(selected.reviews.length, 460);
  assert.equal(selected.extended, false);
});

test("a quieter place continues past 3 months until it has 300 reviews", () => {
  assert.equal(stop(feed([120, "1 個月前"], [100, "5 個月前"])), "");
  const reviews = feed([120, "1 個月前"], [180, "5 個月前"]);
  assert.equal(stop(reviews), "enough-reviews");
  const selected = selectReviews(reviews, cutoff, options);
  assert.equal(selected.reviews.length, 300);
  assert.equal(selected.extended, true);
});

test("a very quiet place stops at 24 months and leaves older reviews out", () => {
  assert.equal(stop(feed([10, "2 個月前"], [20, "1 年前"])), "");
  const reviews = feed([10, "2 個月前"], [20, "1 年前"], [4, "2 年前"]);
  assert.equal(stop(reviews), "max-months-reached");
  assert.equal(selectReviews(reviews, cutoff, options).reviews.length, 30);
});

test("without a review target only the window counts", () => {
  const reviews = feed([10, "2 個月前"], [6, "5 個月前"]);
  assert.equal(stop(reviews, { minReviews: 0 }), "range-reached");
  const selected = selectReviews(reviews, cutoff, { ...options, minReviews: 0 });
  assert.equal(selected.reviews.length, 10);
  assert.equal(selected.extended, false);
});

test("one stray old review near the top does not stretch the reported coverage", () => {
  const reviews = feed([3, "1 週前"], [1, "1 年前"], [300, "2 個月前"]);
  const twoMonthsAgo = new Date();
  twoMonthsAgo.setMonth(twoMonthsAgo.getMonth() - 2);
  assert.equal(getCoverage(reviews, true).oldestDate.slice(0, 7), `${twoMonthsAgo.getFullYear()}-${String(twoMonthsAgo.getMonth() + 1).padStart(2, "0")}`);
});

test("coverage says when the oldest date is only known to the year", () => {
  assert.equal(getCoverage(feed([5, "1 個月前"], [5, "1 年前"]), true).oldestDateIsYearOnly, true);
  assert.equal(getCoverage(feed([5, "1 個月前"], [5, "2 個月前"]), true).oldestDateIsYearOnly, false);
});
