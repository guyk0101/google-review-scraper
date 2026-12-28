import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import * as z from "zod/v4";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.MCP_PORT || 8787);
const HOST = process.env.MCP_HOST || "127.0.0.1";
const ALLOWED_HOSTS = (process.env.MCP_ALLOWED_HOSTS || "localhost,127.0.0.1,imac.tail716865.ts.net")
  .split(",")
  .map((host) => host.trim())
  .filter(Boolean);
const JOBS_DIR = path.join(__dirname, "mcp-jobs");
const SCRAPE_SCRIPT = path.join(__dirname, "scrape.js");
const SHARED_SECRET = process.env.MCP_SHARED_SECRET || "";
const SCRAPE_TIMEOUT_MS = Number(process.env.SCRAPE_TIMEOUT_MS || 300000);
// Leaves the scraper time to save reviews.json before it is killed.
const SCRAPE_SAVE_MARGIN_MS = Math.min(45000, SCRAPE_TIMEOUT_MS * 0.2);
const FINISHED_JOB_TTL_MS = Number(process.env.MCP_FINISHED_JOB_TTL_MS || 3600000);
const KEEP_JOB_FILES = process.env.MCP_KEEP_JOB_FILES === "true";
// How long a status call waits for the job before answering, so clients need fewer calls.
const STATUS_WAIT_MS = Number(process.env.MCP_STATUS_WAIT_MS || 25000);
const DEFAULT_MONTHS = 3;
const DEFAULT_MIN_REVIEWS = 300;
const MAX_MONTHS = 24;
const MAX_JOB_LOG_LINES = 300;
const NODE_CANDIDATES = [
  process.execPath,
  "/Users/guyk/.local/bin/node",
  "/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node",
  "/opt/homebrew/bin/node",
  "/usr/local/bin/node",
];
const PROFILE_CACHE_PATHS = [
  "Default/Cache",
  "Default/Code Cache",
  "Default/GPUCache",
  "Default/DawnGraphiteCache",
  "Default/DawnWebGPUCache",
  "Default/ShaderCache",
  "Default/GrShaderCache",
  "Default/GraphiteDawnCache",
  "GrShaderCache",
  "ShaderCache",
  "GraphiteDawnCache",
];
let scrapeQueue = Promise.resolve();
const scrapeJobs = new Map();
const jobsByKey = new Map();

const googleMapsUrlPattern = /^https:\/\/(www\.)?google\.[^/]+\/maps\//i;
const shortGoogleMapsUrlPattern = /^https:\/\/maps\.app\.goo\.gl\//i;

function isValidGoogleMapsUrl(url) {
  return googleMapsUrlPattern.test(url) || shortGoogleMapsUrlPattern.test(url);
}

function createServer() {
  const server = new McpServer({
    name: "google-review-scraper",
    version: "1.0.0",
  });

  server.registerPrompt(
    "google_maps_review_analysis_zh_tw",
    {
      title: "Google Maps 評論分析（繁體中文）",
      description:
        "Analyze recent Google Maps reviews for restaurants, hotels, attractions, and other places in Traditional Chinese. Use the Google Reviews Scraper background job tools, defaulting to at least the most recent 3 months and 300 reviews.",
      argsSchema: {
        months: z.string().optional().describe("Minimum recent month window to analyze. Default: 3."),
      },
    },
    async ({ months = String(DEFAULT_MONTHS) }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: buildGoogleMapsAnalysisPrompt(months),
          },
        },
      ],
    })
  );

  server.registerTool(
    "get_google_maps_review_analysis_prompt",
    {
      title: "Get Traditional Chinese Google Maps review analysis prompt",
      description:
        "Returns the Traditional Chinese review analysis and report template. Call this first when the client cannot read MCP prompts, then follow it.",
      inputSchema: {
        months: z.number().int().min(1).max(MAX_MONTHS).default(DEFAULT_MONTHS).describe("Minimum recent months to analyze."),
      },
    },
    async ({ months = DEFAULT_MONTHS }) => ({
      content: [{ type: "text", text: buildGoogleMapsAnalysisPrompt(months) }],
    })
  );

  server.registerTool(
    "start_google_reviews_scrape",
    {
      title: "Start Google Maps review scrape",
      description:
        "Starts a background scrape and returns a jobId, not reviews. Next, call get_google_reviews_scrape_status. Repeating the same request returns the existing job, unless that job failed.",
      inputSchema: {
        url: z.string().trim().describe("Google Maps place URL, including maps.app.goo.gl short links."),
        months: z.number().int().min(1).max(MAX_MONTHS).default(DEFAULT_MONTHS).describe("Recent months that are always covered."),
        minReviews: z.number().int().min(0).max(1000).default(DEFAULT_MIN_REVIEWS).describe("If those months have fewer reviews, older ones are added up to this many, at most 24 months back. Use 0 for an exact period."),
        maxScrolls: z.number().int().min(1).max(300).default(120).describe("Safety limit. Keep the default."),
      },
      outputSchema: jobOutputSchema(),
    },
    async ({ url, months = DEFAULT_MONTHS, minReviews = DEFAULT_MIN_REVIEWS, maxScrolls = 120 }) => {
      if (!isValidGoogleMapsUrl(url)) {
        throw new Error("Please provide a valid Google Maps place URL.");
      }

      return jobResponse(createScrapeJob({ url, months, minReviews, maxScrolls }));
    }
  );

  server.registerTool(
    "get_google_reviews_scrape_status",
    {
      title: "Get Google Maps review scrape status",
      description:
        "Waits up to about 25 seconds for the job, then returns its status. While it is queued or running, call this again right away. When done, it returns the statistics for all reviews. Then read the texts with get_google_reviews_batch.",
      inputSchema: {
        jobId: z.string().trim().describe("The jobId from start_google_reviews_scrape."),
      },
      outputSchema: jobOutputSchema(),
    },
    async ({ jobId }) => {
      const job = getJob(jobId);
      await waitForJob(job, STATUS_WAIT_MS);
      return jobResponse(job);
    }
  );

  server.registerTool(
    "get_google_reviews_batch",
    {
      title: "Get Google Maps reviews batch",
      description:
        "Reads the review texts of a done job, newest first. Each review is one line: rating, date, likes if any, text. Reviews without text are only counted. Reviewer names are left out.",
      inputSchema: {
        jobId: z.string().trim().describe("The jobId from start_google_reviews_scrape."),
        batchIndex: z.number().int().min(1).default(1).describe("1-based batch number."),
        batchSize: z.number().int().min(1).max(200).default(200).describe("Reviews per batch."),
        order: z.enum(["newest-first", "oldest-first"]).default("newest-first"),
        ratings: z.array(z.number().int().min(1).max(5)).optional().describe("Only these ratings, e.g. [1,2,3]."),
        minLikeCount: z.number().int().min(0).optional().describe("Only reviews with at least this many likes."),
      },
      outputSchema: batchOutputSchema(),
    },
    async ({ jobId, batchIndex = 1, batchSize = 200, order = "newest-first", ratings, minLikeCount }) =>
      batchJobResponse(getJob(jobId), { batchIndex, batchSize, order, ratings, minLikeCount })
  );

  return server;
}

function getJob(jobId) {
  const job = scrapeJobs.get(jobId);
  if (!job) {
    throw new Error("Unknown or expired jobId. Start a new scrape.");
  }
  return job;
}

function normalizePromptMonths(months) {
  const parsed = Number(months);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > MAX_MONTHS) {
    return String(DEFAULT_MONTHS);
  }
  return String(Math.round(parsed));
}

function buildGoogleMapsAnalysisPrompt(months) {
  const monthWindow = normalizePromptMonths(months);
  return `# Google Maps 評論分析（繁體中文）

分析使用者提供的 Google Maps 地點（餐廳、飯店、景點、商店、服務場所等），並依下方格式輸出繁體中文報告。

## 取得評論

1. 呼叫 start_google_reviews_scrape，months = ${monthWindow}、minReviews = ${DEFAULT_MIN_REVIEWS}：一定涵蓋最近 ${monthWindow} 個月，不足 ${DEFAULT_MIN_REVIEWS} 則才往前補，最多 ${MAX_MONTHS} 個月。使用者指定確切期間時，改用該月數並設 minReviews = 0。
2. 重複呼叫 get_google_reviews_scrape_status，直到 status 為 done。
3. 用 get_google_reviews_batch 從第 1 批讀到 hasNextBatch 為 false，不要輸出中間筆記。

## 分析規則

- 評論數、平均分數、低分數與佔比、涵蓋期間，一律採用 status 回傳的統計，不要自行計算；若有 recentStats，用它說明近 ${monthWindow} 個月的表現。只有星等、沒有文字的評論已計入統計，但不會出現在批次中。
- 低分是 1–3 星。
- 以較新的評論為主要判斷依據，較舊的作為背景；新舊結論不同時，寫明「早期評論提到 X，近期評論則顯示 Y」。
- 標示「讚 2」以上的評論是較重要的訊號，低分者優先納入低分原因。
- 重要結論要有具體的評論內容支持。
- status 若註明結果不完整、已往前補較舊的評論，或最舊日期不精確，需在備註說明。

## 誘導好評

只在評論有明確跡象時才標註，例如好評或打卡送贈品、給折扣、結帳前被要求給五星，或大量五星短評且有其他評論佐證店家要求好評。有跡象時寫：
**疑似誘導好評／優惠換評風險：** 有評論提到「……」，因此高分評論需保留解讀。

沒有跡象時完全不要提到這件事。

## 輸出格式

# **{{地點名稱}}**

> 實際涵蓋期間：約 YYYY-MM-DD 至 YYYY-MM-DD  
> 擷取評論數：N 則  
> Google 整體評分：X.X  
> 擷取期間平均評分：約 X.XX，近期評價略高於／大致相近／低於整體分數。  
> 備註：若有往前補較舊的評論，說明「近 ${monthWindow} 個月評論較少，已納入較早的評論。」；若總數仍少，說明「評論數較少，結論適合做趨勢參考。」  
> 若有誘導好評跡象，才加入相關備註。

---

## 低分總結

### 低分比例概況

| 項目 | 數據 |
|---|---:|
| 1–3 星低分評論 | **X 則** |
| 總評論數 | **N 則** |
| 低分佔比 | **約 Y%** |

### 主要低分原因

#### 1. 原因一
根據評論內容具體描述，不要只寫籠統結論。

#### 2. 原因二
根據評論內容具體描述。

#### 3. 原因三
根據評論內容具體描述。

---

## 整體總結

### 整體印象
說明近期評價趨勢、正負評比例、是否與 Google 整體評分一致。

### 常見優點

| 面向 | 評價重點 |
|---|---|
| 產品／體驗 | 餐點、住宿、景點、商品或服務本身的評價重點 |
| 服務 | 服務態度、處理速度、流程、入住／用餐／消費體驗 |
| 環境／設施 | 空間、清潔、氣氛、設備、房況或現場管理 |
| 便利性 | 交通、停車、訂位、排隊、入住、付款或動線 |

### 近期評價觀察
說明高分與低分之間的落差，以及實際前往、消費或入住期待。

---

## 需要注意的地方

### 前往／消費前建議

| 注意事項 | 建議 |
|---|---|
| 主要風險一 | 對應建議 |
| 主要風險二 | 對應建議 |
| 主要風險三 | 對應建議 |

---

## 結論

用一段話總結這個地點是否值得前往、消費或入住，並說明主要優勢與主要風險。

若有誘導好評跡象，在此補上。

**適合：** 適合哪些使用者、旅客、顧客或情境。
**不太適合：** 不適合哪些使用者、旅客、顧客或情境。`;
}

function reviewStatsSchema() {
  return z.object({
    reviewCount: z.number(),
    averageRating: z.number().nullable(),
    lowScoreCount: z.number(),
    lowScorePercent: z.number().nullable(),
    ratingCounts: z.record(z.string(), z.number()),
  });
}

function jobOutputSchema() {
  return {
    status: z.enum(["queued", "running", "done", "failed"]),
    jobId: z.string(),
    message: z.string(),
    placeName: z.string().nullable().optional(),
    overallRating: z.number().nullable().optional(),
    ratingTrend: z.string().optional(),
    stats: reviewStatsSchema().optional(),
    recentStats: reviewStatsSchema().optional(),
    isPartial: z.boolean().optional(),
    textReviewCount: z.number().optional(),
  };
}

function batchOutputSchema() {
  return {
    batchIndex: z.number(),
    totalBatches: z.number(),
    hasNextBatch: z.boolean(),
    textReviewCount: z.number(),
    withoutTextCount: z.number(),
    reviews: z.array(z.string()),
  };
}

function createJobKey({ url, months, minReviews, maxScrolls }) {
  return JSON.stringify({
    url: String(url).trim(),
    months: Number(months),
    minReviews: Number(minReviews),
    maxScrolls: Number(maxScrolls),
  });
}

function createScrapeJob({ url, months, minReviews, maxScrolls }) {
  cleanupFinishedJobs();
  const key = createJobKey({ url, months, minReviews, maxScrolls });
  const existingId = jobsByKey.get(key);
  const existingJob = existingId ? scrapeJobs.get(existingId) : null;
  if (existingJob && existingJob.status !== "failed") {
    return existingJob;
  }

  const id = crypto.randomUUID();
  const outputDir = path.join(JOBS_DIR, id);
  const job = {
    id,
    key,
    status: "queued",
    url,
    months,
    minReviews,
    maxScrolls,
    outputDir,
    createdAt: Date.now(),
    startedAt: null,
    finishedAt: null,
    log: [],
    error: null,
    result: null,
    promise: null,
  };

  scrapeJobs.set(id, job);
  jobsByKey.set(key, id);
  job.promise = scrapeQueue.then(() => runScrapeJob(job)).catch((error) => {
    job.status = "failed";
    job.error = `Scrape job crashed: ${error.message}`;
    job.finishedAt = Date.now();
    appendLog(job.log, job.error);
  });
  scrapeQueue = job.promise;
  return job;
}

async function runScrapeJob(job) {
  job.status = "running";
  job.startedAt = Date.now();
  await fs.mkdir(job.outputDir, { recursive: true });

  const args = [
    SCRAPE_SCRIPT,
    "--url",
    job.url,
    "--months",
    String(job.months),
    "--min-reviews",
    String(job.minReviews),
    "--max-months",
    String(MAX_MONTHS),
    "--max-scrolls",
    String(job.maxScrolls),
    "--output-dir",
    job.outputDir,
    "--browser-channel",
    process.env.BROWSER_CHANNEL || "chrome",
    "--profile-dir",
    process.env.PROFILE_DIR || "./chrome-profile",
    "--locale",
    process.env.LOCALE || "zh-TW",
    "--timezone",
    process.env.TIMEZONE || "Asia/Taipei",
    "--headless-compat",
    "--fast",
    "--review-retries",
    "1",
    "--scroll-delay-ms",
    "1800",
    "--poll-interval-ms",
    "80",
    "--stale-scroll-limit",
    "6",
    "--max-runtime-ms",
    String(Math.round(SCRAPE_TIMEOUT_MS - SCRAPE_SAVE_MARGIN_MS)),
  ];

  const nodePath = NODE_CANDIDATES.find((candidate) => candidate && existsSync(candidate));
  if (!nodePath) {
    throw new Error(`Node executable not found. Checked: ${NODE_CANDIDATES.join(", ")}`);
  }

  const child = spawn(nodePath, args, {
    cwd: __dirname,
    env: {
      ...process.env,
      HEADLESS: process.env.HEADLESS || "true",
    },
  });

  let timedOut = false;
  let forceKillTimeout = null;
  const timeout = setTimeout(() => {
    timedOut = true;
    child.kill("SIGTERM");
    forceKillTimeout = setTimeout(() => child.kill("SIGKILL"), 5000);
  }, SCRAPE_TIMEOUT_MS);

  child.stdout.on("data", (chunk) => appendLog(job.log, chunk));
  child.stderr.on("data", (chunk) => appendLog(job.log, chunk));

  const exitCode = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  }).finally(() => {
    clearTimeout(timeout);
    if (forceKillTimeout) {
      clearTimeout(forceKillTimeout);
    }
  });
  await cleanupProfileCache(process.env.PROFILE_DIR || "./chrome-profile", job.log);

  if (exitCode !== 0) {
    if (await loadCompletedResult(job)) {
      appendLog(job.log, `Scraper exited with code ${exitCode}, but reviews.json was completed and loaded.`);
      job.status = "done";
      job.finishedAt = Date.now();
      await cleanupJobFiles(job);
      return;
    }

    const reason = timedOut ? `Scraper timed out after ${Math.round(SCRAPE_TIMEOUT_MS / 1000)}s.` : `Scraper failed with exit code ${exitCode}.`;
    job.status = "failed";
    job.error = `${reason} ${lastLogLines(job.log)}`;
    job.finishedAt = Date.now();
    return;
  }

  const jsonPath = path.join(job.outputDir, "reviews.json");
  if (await loadCompletedResult(job)) {
    job.status = "done";
    await cleanupJobFiles(job);
  } else {
    job.status = "failed";
    job.error = "Scraper completed but reviews.json could not be read.";
  }
  job.finishedAt = Date.now();
}

async function loadCompletedResult(job) {
  const jsonPath = path.join(job.outputDir, "reviews.json");
  try {
    job.result = JSON.parse(await fs.readFile(jsonPath, "utf8"));
    return true;
  } catch (_error) {
    return false;
  }
}

async function cleanupJobFiles(job) {
  if (KEEP_JOB_FILES) {
    return;
  }

  await fs.rm(job.outputDir, { recursive: true, force: true }).catch((error) => {
    appendLog(job.log, `Could not remove job files: ${error.message}`);
  });
}

async function cleanupProfileCache(profileDir, log) {
  if (process.env.CLEAN_PROFILE_CACHE === "false") {
    return;
  }

  const root = path.resolve(__dirname, profileDir);
  for (const relativePath of PROFILE_CACHE_PATHS) {
    const target = path.resolve(root, relativePath);
    if (!target.startsWith(`${root}${path.sep}`)) {
      continue;
    }

    await fs.rm(target, { recursive: true, force: true }).catch((error) => {
      appendLog(log, `Could not clean profile cache ${relativePath}: ${error.message}`);
    });
  }
}

async function waitForJob(job, timeoutMs) {
  if (job.status === "done" || job.status === "failed") {
    return;
  }

  let timer;
  await Promise.race([
    job.promise,
    new Promise((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    }),
  ]);
  clearTimeout(timer);
}

function toolResponse(structuredContent, text, isError = false) {
  return { structuredContent, content: [{ type: "text", text }], ...(isError ? { isError } : {}) };
}

function jobResponse(job) {
  const base = { status: job.status, jobId: job.id };
  if (job.status === "failed") {
    const message = job.error || "Scrape job failed.";
    return toolResponse({ ...base, message }, message, true);
  }

  if (job.status !== "done") {
    const message = `${describeProgress(job)} Call get_google_reviews_scrape_status with jobId ${job.id}.`;
    return toolResponse({ ...base, message }, message);
  }

  const { metadata, reviews } = readResult(job);
  const textReviewCount = reviews.filter(hasText).length;
  const message =
    `Done: ${reviews.length} reviews for ${metadata.placeName || "the place"}, ${textReviewCount} with text.` +
    coverageNote(metadata) +
    partialResultNote(metadata) +
    " Read the texts with get_google_reviews_batch.";
  const structuredContent = {
    ...base,
    message,
    placeName: metadata.placeName || null,
    overallRating: numberOrNull(metadata.overallRating),
    ratingTrend: String(metadata.ratingComparison?.direction || "unknown"),
    stats: summarizeReviews(reviews),
    isPartial: Boolean(metadata.isPartial),
    textReviewCount,
  };
  if (metadata.extendedBeyondMonths) {
    structuredContent.recentStats = summarizeReviews(reviews.filter((review) => review.isWithinRange !== false));
  }
  return toolResponse(structuredContent, message);
}

function describeProgress(job) {
  if (job.status === "queued") {
    return "Queued: another scrape is running.";
  }

  const loaded = job.log.findLast((line) => line.startsWith("Scroll "))?.match(/(\d+) reviews loaded/)?.[1];
  return loaded ? `Running: ${loaded} reviews loaded so far.` : "Running.";
}

function readResult(job) {
  return {
    metadata: job.result.metadata || {},
    reviews: Array.isArray(job.result.reviews) ? job.result.reviews : [],
  };
}

function coverageNote(metadata) {
  const { oldestDate, oldestDateText, oldestDateIsYearOnly, newestDate } = metadata.coverage || {};
  if (!oldestDate || !newestDate) {
    return "";
  }

  const extended = metadata.extendedBeyondMonths
    ? ` The last ${metadata.months} months had fewer than ${metadata.minReviews} reviews, so older ones were added. recentStats covers only those ${metadata.months} months. Weigh recent reviews more.`
    : "";
  const yearOnly = oldestDateIsYearOnly
    ? ` Google dates the oldest ones only as "${oldestDateText}", so they may be up to a year older than ${oldestDate}. Say so instead of giving an exact start date.`
    : "";
  return ` Reviews cover about ${oldestDate} to ${newestDate}.${yearOnly}${extended}`;
}

function partialResultNote(metadata) {
  if (!metadata.isPartial) {
    return "";
  }

  const reason =
    metadata.sortedByNewest === false
      ? "reviews could not be sorted by newest, often because the browser profile is signed out of Google"
      : `scraping stopped at the ${metadata.stopReason === "time-limit" ? "time limit" : "scroll limit"}`;
  return ` PARTIAL RESULT: ${reason}, so reviews in the requested window may be missing. Say so in the final report.`;
}

function batchJobResponse(job, options) {
  if (job.status !== "done") {
    throw new Error(`Job ${job.id} is ${job.status}. Call get_google_reviews_scrape_status until it is done.`);
  }

  const matching = filterBatchReviews(readResult(job).reviews, options);
  const textReviews = matching.filter(hasText);
  if (options.order === "oldest-first") {
    textReviews.reverse();
  }

  const totalBatches = Math.max(1, Math.ceil(textReviews.length / options.batchSize));
  const batchIndex = Math.min(options.batchIndex, totalBatches);
  const offset = (batchIndex - 1) * options.batchSize;
  const reviews = textReviews.slice(offset, offset + options.batchSize).map(formatReview);

  return toolResponse(
    {
      batchIndex,
      totalBatches,
      hasNextBatch: batchIndex < totalBatches,
      textReviewCount: textReviews.length,
      withoutTextCount: matching.length - textReviews.length,
      reviews,
    },
    `Batch ${batchIndex} of ${totalBatches}: ${reviews.length} reviews, ${options.order}.`
  );
}

function hasText(review) {
  return Boolean(String(review.text || "").trim());
}

// Only the rating, date, likes and text are sent, so reviewer names and ids never leave the server.
function formatReview(review) {
  const likes = reviewLikeCount(review);
  const rating = Number.isFinite(review.rating) ? `${review.rating}★` : "?★";
  return `${rating} ${formatReviewDate(review)}${likes > 0 ? ` 讚 ${likes}` : ""}: ${redactEmails(String(review.text).trim())}`;
}

// Google gives older reviews only a relative month or year, so do not show a precise day for them.
function formatReviewDate({ date, dateConfidence, dateText }) {
  if (date && (dateConfidence === "day" || dateConfidence === "week")) {
    return date;
  }
  if (date && dateConfidence === "month") {
    return date.slice(0, 7);
  }
  return String(dateText || "?").replace(/^(上次編輯：|已編輯|Edited)\s*/i, "");
}

function filterBatchReviews(reviews, options) {
  const ratingSet = Array.isArray(options.ratings) && options.ratings.length > 0
    ? new Set(options.ratings.map(Number))
    : null;
  const minLikeCount = Number.isFinite(options.minLikeCount) ? Number(options.minLikeCount) : null;

  return reviews.filter((review) => {
    if (ratingSet && !ratingSet.has(Number(review.rating))) {
      return false;
    }

    if (minLikeCount !== null && reviewLikeCount(review) < minLikeCount) {
      return false;
    }

    return true;
  });
}

function summarizeReviews(reviews) {
  const ratingCounts = {};
  let ratingTotal = 0;
  let ratedCount = 0;
  let lowScoreCount = 0;

  for (const review of reviews) {
    const { rating } = review;
    if (Number.isFinite(rating)) {
      const key = String(rating);
      ratingCounts[key] = (ratingCounts[key] || 0) + 1;
      ratingTotal += rating;
      ratedCount += 1;
      if (rating >= 1 && rating <= 3) {
        lowScoreCount += 1;
      }
    } else {
      ratingCounts.unknown = (ratingCounts.unknown || 0) + 1;
    }
  }

  return {
    reviewCount: reviews.length,
    averageRating: ratedCount > 0 ? Math.round((ratingTotal / ratedCount) * 100) / 100 : null,
    lowScoreCount,
    lowScorePercent: ratedCount > 0 ? Math.round((lowScoreCount / ratedCount) * 1000) / 10 : null,
    ratingCounts,
  };
}

function reviewLikeCount(review) {
  const value = review.likeCount ?? review.reactionCount ?? review.likes;
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function redactEmails(value) {
  return value.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]");
}

function cleanupFinishedJobs() {
  const cutoff = Date.now() - FINISHED_JOB_TTL_MS;
  for (const [id, job] of scrapeJobs) {
    if (job.finishedAt && job.finishedAt < cutoff) {
      scrapeJobs.delete(id);
      if (jobsByKey.get(job.key) === id) {
        jobsByKey.delete(job.key);
      }
    }
  }
}

function appendLog(log, chunk) {
  log.push(...chunk.toString().split(/\r?\n/).filter(Boolean));
  if (log.length > MAX_JOB_LOG_LINES) {
    log.splice(0, log.length - MAX_JOB_LOG_LINES);
  }
}

function lastLogLines(log) {
  return log.slice(-12).join(" ");
}

function numberOrNull(value) {
  return Number.isFinite(value) ? value : null;
}

function isAuthorized(req) {
  if (!SHARED_SECRET) {
    return true;
  }

  const authHeader = String(req.headers.authorization || "");
  const bearerToken = authHeader.match(/^Bearer\s+(.+)$/i)?.[1];
  return bearerToken === SHARED_SECRET || req.params.token === SHARED_SECRET;
}

async function handleMcpRequest(req, res) {
  if (!isAuthorized(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const server = createServer();
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
    res.on("close", () => {
      transport.close();
      server.close();
    });
  } catch (error) {
    console.error("Error handling MCP request:", error);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: "2.0",
        error: {
          code: -32603,
          message: "Internal server error",
        },
        id: null,
      });
    }
  }
}

const app = createMcpExpressApp({
  host: HOST,
  allowedHosts: ALLOWED_HOSTS,
});

app.get("/", (_req, res) => {
  res.json({
    name: "google-review-scraper-mcp",
    status: "ok",
    mcpEndpoint: SHARED_SECRET ? "/mcp/<secret> or /mcp with Authorization: Bearer <secret>" : "/mcp",
  });
});

app.post("/mcp", handleMcpRequest);
app.post("/mcp/:token", handleMcpRequest);

for (const route of ["/mcp", "/mcp/:token"]) {
  app.get(route, (_req, res) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Method not allowed. Use POST with Streamable HTTP.",
      },
      id: null,
    });
  });
  app.delete(route, (_req, res) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Method not allowed.",
      },
      id: null,
    });
  });
}

app.listen(PORT, HOST, (error) => {
  if (error) {
    console.error("Failed to start MCP server:", error);
    process.exit(1);
  }

  if (!SHARED_SECRET) {
    console.warn("MCP_SHARED_SECRET is not set. The MCP endpoint is unauthenticated.");
  }
  console.log(`Google review scraper MCP server listening on http://${HOST}:${PORT}/mcp`);
});
