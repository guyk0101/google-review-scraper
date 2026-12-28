import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { scrollReviews } = require("../scrape.js");

// A stand-in review feed. It loads 10 tall cards when scrolled to its end. Like Google Maps, it
// expands only one review per task, so extra clicks fired in the same burst are lost.
const FEED = `
<div id="feed" style="height:600px;overflow-y:auto"></div>
<script>
  const feed = document.getElementById("feed");
  const total = TOTAL;
  let count = 0, busy = false, loading = false;
  window.scrolls = 0;
  function dateText(i) { return i < 30 ? "1 週前" : i < 60 ? "5 個月前" : "1 年前"; }
  function addBatch() {
    for (let k = 0; k < 10 && count < total; k += 1, count += 1) {
      const card = document.createElement("div");
      card.className = "jftiEf";
      card.dataset.reviewId = "r" + count;
      card.style.height = "400px";
      card.innerHTML = '<div class="d4r55">U' + count + '</div><span role="img" aria-label="5 顆星"></span>' +
        '<span class="rsqaWe">' + dateText(count) + '</span><span class="wiI7pd">short …</span>' +
        '<button aria-label="動作選項">⋮</button><button class="more">更多</button>';
      card.querySelector(".more").onclick = (event) => {
        if (busy || STUCK) return;
        busy = true;
        setTimeout(() => (busy = false), 0);
        card.querySelector(".wiI7pd").textContent = "full text " + card.dataset.reviewId;
        event.target.remove();
      };
      feed.append(card);
    }
  }
  feed.onscroll = () => {
    window.scrolls += 1;
    if (loading || feed.scrollTop + feed.clientHeight < feed.scrollHeight - 50) return;
    loading = true;
    setTimeout(() => { addBatch(); loading = false; }, 30);
  };
  addBatch();
</script>`;

const options = {
  maxScrolls: 40,
  scrollDelayMs: 400,
  pollIntervalMs: 20,
  staleScrollLimit: 2,
  scrollStepMultiplier: 0,
  rangeStopTailCount: 4,
  loadWaitMode: "legacy",
  maxRuntimeMs: 0,
};
const cutoff = new Date();
cutoff.setMonth(cutoff.getMonth() - 8);

async function openFeed(t, total, { stuck = false } = {}) {
  const { chromium } = require("playwright");
  const browser = await chromium.launch({ channel: "chrome" }).catch(() => null);
  if (!browser) {
    t.skip("Google Chrome is not available");
    return null;
  }
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(FEED.replace("TOTAL", String(total)).replace("STUCK", String(stuck)));
  return page;
}

test("each scroll loads a batch, and scrolling stops after the window", async (t) => {
  const page = await openFeed(t, 500);
  if (!page) return;
  const { reviews, stopReason } = await scrollReviews(page, options, cutoff, true);
  assert.equal(stopReason, "range-reached");
  assert.equal(reviews.length, 70);
  assert.equal(reviews.filter((review) => review.isWithinRange).length, 60);
  assert.ok((await page.evaluate(() => window.scrolls)) <= 8);
});

test("every review text is expanded, including the last batch", async (t) => {
  const page = await openFeed(t, 500);
  if (!page) return;
  const { reviews } = await scrollReviews(page, options, cutoff, true);
  assert.deepEqual(reviews.filter((review) => !review.text.startsWith("full text")), []);
});

test("a feed that ends inside the window returns every review", async (t) => {
  const page = await openFeed(t, 45);
  if (!page) return;
  const { reviews, stopReason } = await scrollReviews(page, options, cutoff, true);
  assert.equal(stopReason, "no-more-reviews");
  assert.equal(reviews.length, 45);
});

test("small scroll steps still work", async (t) => {
  const page = await openFeed(t, 45);
  if (!page) return;
  const { reviews } = await scrollReviews(page, { ...options, scrollStepMultiplier: 1.3, staleScrollLimit: 8, scrollDelayMs: 150 }, cutoff, true);
  assert.equal(reviews.length, 45);
});

test("texts that cannot be expanded do not block the result", async (t) => {
  const page = await openFeed(t, 25, { stuck: true });
  if (!page) return;
  const { reviews, stopReason } = await scrollReviews(page, options, cutoff, true);
  assert.equal(stopReason, "no-more-reviews");
  assert.equal(reviews.length, 25);
});

test("the run time limit keeps the reviews loaded so far", async (t) => {
  const page = await openFeed(t, 500);
  if (!page) return;
  const { reviews, stopReason } = await scrollReviews(page, { ...options, maxRuntimeMs: 1 }, cutoff, true);
  assert.equal(stopReason, "time-limit");
  assert.equal(reviews.length, 10);
  assert.ok(reviews.every((review) => review.text.startsWith("full text")));
});

test("a review target continues past the window and still reports it as covered", async (t) => {
  const page = await openFeed(t, 500);
  if (!page) return;
  const target = { ...options, minReviews: 85, maxMonths: 24 };
  const { reviews, stopReason, windowCovered } = await scrollReviews(page, target, cutoff, true);
  assert.equal(stopReason, "enough-reviews");
  assert.equal(windowCovered, true);
  assert.equal(reviews.length, 90);
});
