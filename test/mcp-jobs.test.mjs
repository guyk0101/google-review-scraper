import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Stands in for scrape.js: records each run, then fails or writes a result depending on the URL.
const MIXED = [
  { author: "Secret Name", rating: 2, likeCount: 3, dateText: "2 週前", date: "2026-12-14", dateConfidence: "week", isWithinRange: true, text: "服務慢，寫信到 a@b.com" },
  { author: "Secret Name", rating: 5, likeCount: null, dateText: "1 週前", date: "2026-12-21", dateConfidence: "week", isWithinRange: true, text: "" },
  { author: "Secret Name", rating: 4, likeCount: null, dateText: "5 個月前", date: "2026-07-28", dateConfidence: "month", isWithinRange: false, text: "好吃" },
  { author: "Secret Name", rating: null, likeCount: null, dateText: "上次編輯：1 年前", date: "2025-12-28", dateConfidence: "year", isWithinRange: false, text: "還可以" },
];

const STUB = `
const MIXED = ${JSON.stringify(MIXED)};
const fs = require("node:fs"), path = require("node:path");
const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
const url = arg("--url"), runs = path.join(__dirname, "runs.log");
const earlier = fs.existsSync(runs) ? fs.readFileSync(runs, "utf8").split("\\n").filter((l) => l.startsWith(url + " ")).length : 0;
fs.appendFileSync(runs, [url, arg("--months"), arg("--min-reviews"), arg("--max-months"), arg("--max-runtime-ms")].join(" ") + "\\n");
if (url.includes("fail-once") && earlier === 0) { console.error("stub failure"); process.exit(1); }
const unsorted = url.includes("unsorted"), partial = unsorted || url.includes("partial");
setTimeout(() => fs.writeFileSync(path.join(arg("--output-dir"), "reviews.json"), JSON.stringify({
  metadata: { placeName: "Stub", months: 3, minReviews: 300, extendedBeyondMonths: url.includes("extended"), coverage: { oldestDate: "2025-12-28", oldestDateText: "1 年前", oldestDateIsYearOnly: true, newestDate: "2026-12-28" }, summary: { reviewCount: 1 }, isPartial: partial, sortedByNewest: !unsorted, stopReason: unsorted ? "no-more-reviews" : partial ? "time-limit" : "range-reached" },
  reviews: url.includes("mixed") ? MIXED : [{ rating: 5, text: "ok", date: "2026-12-01", dateConfidence: "day" }],
})), url.includes("slow") ? 1200 : 200);
`;

async function startServer(t, env = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "review-mcp-test-"));
  await fs.copyFile(path.join(repo, "mcp-server.mjs"), path.join(dir, "mcp-server.mjs"));
  await fs.writeFile(path.join(dir, "scrape.js"), STUB);
  await fs.symlink(path.join(repo, "node_modules"), path.join(dir, "node_modules"));

  const port = await new Promise((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const { port: free } = probe.address();
      probe.close(() => resolve(free));
    });
  });
  const child = spawn(process.execPath, ["mcp-server.mjs"], {
    cwd: dir,
    env: { PATH: process.env.PATH, MCP_PORT: String(port), SCRAPE_TIMEOUT_MS: "100000", ...env },
  });
  let output = "";
  child.stderr.on("data", (chunk) => (output += chunk));
  t.after(async () => {
    child.kill();
    await fs.rm(dir, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => {
    child.stdout.on("data", (chunk) => String(chunk).includes("listening") && resolve());
    child.on("exit", (code) => reject(new Error(`Server exited with ${code}: ${output}`)));
  });

  const rpc = async (method, params) => {
    const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    const body = await response.text();
    const data = body.split("\n").find((line) => line.startsWith("data: "));
    return JSON.parse(data ? data.slice(6) : body).result;
  };
  const call = async (name, args) =>
    (await rpc("tools/call", { name, arguments: args })).structuredContent;
  const start = (place, args = {}) =>
    call("start_google_reviews_scrape", { url: `https://www.google.com/maps/place/${place}`, ...args });
  const finish = async (jobId) => {
    for (let i = 0; i < 100; i += 1) {
      const status = await call("get_google_reviews_scrape_status", { jobId });
      if (["done", "failed"].includes(status.status)) {
        return status;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error("Job did not finish");
  };
  const runs = async () => (await fs.readFile(path.join(dir, "runs.log"), "utf8")).trim().split("\n");
  return { rpc, call, start, finish, runs };
}

test("a failed job can be retried at once, and the failed job stays readable", async (t) => {
  const { start, finish, runs } = await startServer(t);
  const first = await start("fail-once");
  assert.equal((await finish(first.jobId)).status, "failed");

  const second = await start("fail-once");
  assert.notEqual(second.jobId, first.jobId);
  assert.equal((await finish(second.jobId)).status, "done");
  assert.equal((await finish(first.jobId)).status, "failed");
  assert.equal((await runs()).length, 2);
});

test("active and done jobs are still reused", async (t) => {
  const { start, finish, runs } = await startServer(t);
  const first = await start("ok");
  assert.equal((await start("ok")).jobId, first.jobId);
  const done = await finish(first.jobId);
  assert.doesNotMatch(done.message, /PARTIAL RESULT/);
  assert.equal((await start("ok")).jobId, first.jobId);
  assert.equal((await runs()).length, 1);
});

test("the scraper gets a run limit below the timeout, and partial results say so", async (t) => {
  const { start, finish, runs } = await startServer(t);
  const status = await finish((await start("partial")).jobId);
  assert.equal(status.status, "done");
  assert.match(status.message, /PARTIAL RESULT.*time limit/);
  assert.match((await runs())[0], / 80000$/);

  const unsorted = await finish((await start("unsorted")).jobId);
  assert.match(unsorted.message, /PARTIAL RESULT.*signed out/);
});

test("the default is 3 months and 300 reviews, and an exact period is a separate job", async (t) => {
  const { start, finish, runs } = await startServer(t);
  const first = await start("extended");
  const status = await finish(first.jobId);
  assert.match(status.message, /2025-12-28 to 2026-12-28.*"1 年前".*up to a year older.*fewer than 300 reviews, so older ones were added/);

  const exact = await start("extended", { months: 6, minReviews: 0 });
  assert.notEqual(exact.jobId, first.jobId);
  await finish(exact.jobId);
  const [byDefault, exactRun] = await runs();
  assert.match(byDefault, / 3 300 24 80000$/);
  assert.match(exactRun, / 6 0 24 80000$/);
});

test("a status call waits for the job, so one call is usually enough", async (t) => {
  const { call, start } = await startServer(t);
  const { jobId } = await start("slow");
  assert.equal((await call("get_google_reviews_scrape_status", { jobId })).status, "done");
});

test("a status call answers when the wait is over, even if the job still runs", async (t) => {
  const { call, start } = await startServer(t, { MCP_STATUS_WAIT_MS: "100" });
  const { jobId } = await start("slow");
  const status = await call("get_google_reviews_scrape_status", { jobId });
  assert.equal(status.status, "running");
  assert.match(status.message, /Call get_google_reviews_scrape_status/);
});

test("batches hold compact text lines without reviewer names", async (t) => {
  const { call, start, finish } = await startServer(t);
  const { jobId } = await start("mixed");
  await finish(jobId);
  const batch = await call("get_google_reviews_batch", { jobId });
  assert.deepEqual(batch.reviews, [
    "2★ 2026-12-14 讚 3: 服務慢，寫信到 [redacted-email]",
    "4★ 2026-07: 好吃",
    "?★ 1 年前: 還可以",
  ]);
  assert.equal(batch.withoutTextCount, 1);
  assert.equal(batch.hasNextBatch, false);
  assert.doesNotMatch(JSON.stringify(batch), /Secret Name/);

  const second = await call("get_google_reviews_batch", { jobId, batchSize: 1, batchIndex: 2, order: "oldest-first" });
  assert.deepEqual(second.reviews, ["4★ 2026-07: 好吃"]);
  assert.equal(second.hasNextBatch, true);
  const low = await call("get_google_reviews_batch", { jobId, ratings: [1, 2, 3] });
  assert.equal(low.reviews.length, 1);
});

test("status statistics count every review, with a separate recent part", async (t) => {
  const { start, finish } = await startServer(t);
  const status = await finish((await start("mixed-extended")).jobId);
  assert.deepEqual(status.stats, {
    reviewCount: 4,
    averageRating: 3.67,
    lowScoreCount: 1,
    lowScorePercent: 33.3,
    ratingCounts: { 2: 1, 4: 1, 5: 1, unknown: 1 },
  });
  assert.equal(status.recentStats.reviewCount, 2);
  assert.equal(status.textReviewCount, 3);
});

test("the tool list has no full-result tool, and the prompt is sent once", async (t) => {
  const { rpc } = await startServer(t);
  const { tools } = await rpc("tools/list", {});
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    "get_google_maps_review_analysis_prompt",
    "get_google_reviews_batch",
    "get_google_reviews_scrape_status",
    "start_google_reviews_scrape",
  ]);
  const prompt = await rpc("tools/call", { name: "get_google_maps_review_analysis_prompt", arguments: {} });
  assert.equal(prompt.structuredContent, undefined);
  assert.match(prompt.content[0].text, /months = 3、minReviews = 300/);
});
