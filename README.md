# google-review-scraper

Google Maps review scraper built with Playwright. Give it a Google Maps URL and choose how many recent months of reviews to collect.

> Use this only for data you are allowed to collect. Google Maps pages can change, throttle automation, or require manual adjustments over time.

## Requirements

- Node.js 20+
- Playwright Chromium browser

## Install

```bash
npm install
npm run install:browsers
```

## Usage

Scrape reviews from the most recent six months:

```bash
npm run scrape -- --url "https://maps.app.goo.gl/GgtVZdgwUUT2af6o9"
```

Customize the recent review window:

```bash
npm run scrape -- --url "https://maps.app.goo.gl/GgtVZdgwUUT2af6o9" --months 3
```

Run with a visible browser for debugging:

```bash
npm run scrape -- --url "https://maps.app.goo.gl/GgtVZdgwUUT2af6o9" --headed
```

Use an installed Chrome or Edge if Playwright's bundled Chromium cannot be downloaded:

```bash
npm run scrape -- --url "https://maps.app.goo.gl/GgtVZdgwUUT2af6o9" --browser-channel chrome
npm run scrape -- --url "https://maps.app.goo.gl/GgtVZdgwUUT2af6o9" --browser-channel msedge
```

Reuse a persistent browser profile so Google login/session state is kept:

```bash
npm run scrape -- --url "https://maps.app.goo.gl/GgtVZdgwUUT2af6o9" --profile-dir ./chrome-profile --headed
```

On the first run, sign in to Google in the opened browser if Maps asks you to. Close the browser after the scraper finishes or after you finish signing in. Future runs can reuse the same profile:

```bash
npm run scrape -- --url "https://maps.app.goo.gl/GgtVZdgwUUT2af6o9" --profile-dir ./chrome-profile
```

Run headless after the profile has been warmed up:

```bash
npm run scrape -- --url "https://maps.app.goo.gl/GgtVZdgwUUT2af6o9" --browser-channel chrome --profile-dir ./chrome-profile --locale zh-TW --timezone Asia/Taipei --headless-compat --fast
```

## Options

- `--url`: Google Maps URL. Required unless `GOOGLE_MAPS_URL` is set.
- `--months`: recent-review window in months. Default: `6`.
- `--min-reviews`: if the `--months` window has fewer reviews, continue into older ones until this many are collected. Default: `0` (off).
- `--max-months`: how far back `--min-reviews` may go, in months. Default: `24`.
- `--max-scrolls`: safety limit for scrolling the review feed. Default: `120`.
- `--output-dir`: output directory. Default: `output`.
- `--review-retries`: reload and retry when reviews are empty or limited. Default: `1`.
- `--page-settle-ms`: wait after page load before opening reviews. Default: `2000`.
- `--wait-networkidle`: wait for network idle after page load/reload. Slower but conservative.
- `--fast`: faster adaptive scrolling preset. Uses shorter page settle time and jumps to the end of the feed.
- `--scroll-delay-ms`: maximum adaptive wait after each review-feed scroll. Default: `2000`.
- `--poll-interval-ms`: adaptive wait polling interval. Default: `100`.
- `--stale-scroll-limit`: stop after this many scrolls with no new reviews. Default: `4`.
- `--scroll-step-multiplier`: scroll distance in feed heights. Default: `0`, which jumps to the end of the feed so each scroll loads a new batch. Set a value such as `1.3` for slower, smaller steps.
- `--max-runtime-ms`: stop scrolling after this much run time and save the reviews loaded so far. Default: `0` (off).
- `--locale`: browser locale. Default: `zh-TW`.
- `--timezone`: browser timezone, such as `Asia/Taipei`.
- `--viewport-width`: browser viewport width. Default: `1440`.
- `--viewport-height`: browser viewport height. Default: `1200`.
- `--profile-dir`: persistent Chromium profile directory for login/session state.
- `--browser-channel`: installed browser channel, such as `chrome` or `msedge`.
- `--executable-path`: explicit Chrome/Edge executable path.
- `--user-agent`: override browser user agent.
- `--headless-compat`: reduce common headless/headed JavaScript fingerprint differences.
- `--debug-hold-ms`: keep the browser open for this many milliseconds after an error.
- `--debug-artifacts`: also write `reviews.csv` and `reviews-page.png` on success.
- `--headed`: show Chromium while scraping.

## Output

The scraper writes:

- `output/reviews.json`: metadata and structured reviews.

With `--debug-artifacts`, it also writes:

- `output/reviews.csv`: CSV export.
- `output/reviews-page.png`: full-page screenshot for debugging successful runs.

On failures, it still writes `failure-page.png` and `failure-page.html` when possible so browser/session issues can be diagnosed.

Each review includes the author, rating, original date text, parsed date, date confidence, review text, and `likeCount` when a visible like count can be parsed.

`reviews.json` also includes a `metadata.summary` object with count, average rating, rating counts, and low-score review count.

`metadata.stopReason` is `range-reached`, `enough-reviews`, `max-months-reached`, `no-more-reviews`, `max-scrolls`, or `time-limit`. `metadata.isPartial` is `true` when reviews in the `--months` window may be missing: when one of the last two came before the window was covered, or when `metadata.sortedByNewest` is `false`. Google Maps does not allow sorting while the browser profile is signed out.

`metadata.coverage` holds the approximate oldest and newest review dates. When `oldestDateIsYearOnly` is `true`, Google gave only a whole number of years, so the oldest reviews may be up to a year older. `metadata.extendedBeyondMonths` is `true` when `--min-reviews` added reviews from before the window.

## Local Web App

Run a local browser UI for creating review JSON files:

```bash
npm run web
```

Open `http://localhost:3000`, paste a Google Maps place URL, and start a job. Results are written under `jobs/<jobId>` and can be downloaded from the page as `reviews.json`.

The web app uses the scraper with `--headless-compat --fast`, `zh-TW`, `Asia/Taipei`, and the local `./chrome-profile` by default.

## MCP Server

Run a Streamable HTTP MCP server so ChatGPT or another MCP client can call the scraper directly:

```bash
MCP_SHARED_SECRET="replace-with-a-long-random-secret" npm run mcp
```

The server listens on `http://127.0.0.1:8787/mcp` by default. It exposes one prompt and four tools.

Prompt:

- `google_maps_review_analysis_zh_tw`: Traditional Chinese Google Maps review analysis prompt for restaurants, hotels, attractions, shops, services, and other places. It defaults to at least the most recent 3 months and 300 reviews, and formats the answer with low-score ratio, key negative reasons, positives, risks, and conclusion.

Tools:

- `start_google_reviews_scrape`: starts a background scrape and returns a `jobId`. It does not return reviews. If the same `url`/`months`/`minReviews`/`maxScrolls` job is already queued, running, or recently done, it returns the existing `jobId` instead of starting a duplicate. If that job failed, calling it again starts a new job.
- `get_google_reviews_scrape_status`: waits up to about 25 seconds for the job, then answers. While the job runs it reports how many reviews are loaded. When `done`, it returns the rating statistics for all reviews, the covered dates, and any limits. `recentStats` is added when older reviews were included.
- `get_google_reviews_batch`: returns review texts, newest first, up to 200 per batch. Each review is one line, such as `2★ 2026-12-14 讚 3: text`. Dates show only the month or year when Google gives nothing more exact. Reviews without text are counted but not listed. Reviewer names and ids are left out, and email addresses inside text are redacted.
- `get_google_maps_review_analysis_prompt`: returns the same Traditional Chinese analysis template as a tool for MCP clients that do not expose MCP prompt listing or prompt retrieval.

The MCP tools put recent reviews first. They always cover the last `months` (default `3`). If that gives fewer than `minReviews` (default `300`), they add older reviews until there are enough, going back at most 24 months. Use `minReviews: 0` for an exact period. The default for `maxScrolls` is `120`. Large places can take several minutes in the background.

Recommended client flow:

1. Get or follow the `google_maps_review_analysis_zh_tw` prompt. If the client cannot list MCP prompts, call `get_google_maps_review_analysis_prompt`.
2. Call `start_google_reviews_scrape` once with the Google Maps URL. Keep the defaults unless the user asks for a different window. For an exact period, set `months` and `minReviews: 0`.
3. Call `get_google_reviews_scrape_status` with the `jobId`. It waits for the job, so no pause is needed between calls.
4. Call it again while `status` is `queued` or `running`. Do not start another job for the same URL.
5. When `status` is `done`, take the statistics from that response and read the texts with `get_google_reviews_batch` until `hasNextBatch` is `false`.
6. Base the report mainly on the newer reviews and use older ones as background.

Authentication:

- Preferred: send `Authorization: Bearer <MCP_SHARED_SECRET>` to `/mcp`.
- Personal testing fallback: use `/mcp/<MCP_SHARED_SECRET>` if the client cannot send an Authorization header.
- If `MCP_SHARED_SECRET` is not set, the MCP endpoint is unauthenticated. Do not expose it publicly in that mode.

Useful environment variables:

- `MCP_PORT`: MCP server port. Default: `8787`.
- `MCP_HOST`: MCP listen host. Default: `127.0.0.1`.
- `MCP_ALLOWED_HOSTS`: comma-separated hostnames accepted by the MCP SDK host-header guard. Default: `localhost,127.0.0.1,imac.tail716865.ts.net`.
- `MCP_SHARED_SECRET`: shared secret for MCP requests.
- `MCP_STATUS_WAIT_MS`: how long a status call waits for the job. Default: `25000`. Lower it if the client times out.
- `SCRAPE_TIMEOUT_MS`: scraper timeout per MCP call. Default: `300000` (5 minutes). Scrolling stops up to 45 seconds earlier so the reviews loaded so far are saved as a partial result.
- `MCP_KEEP_JOB_FILES`: set to `true` to keep MCP job directories on disk. Default is unset/false, so successful MCP jobs are loaded into memory and their `mcp-jobs/<jobId>` files are deleted.
- `BROWSER_CHANNEL`, `PROFILE_DIR`, `LOCALE`, `TIMEZONE`, `HEADLESS`: forwarded to the scraper.

Expose with Tailscale Funnel for a personal HTTPS endpoint:

```bash
MCP_SHARED_SECRET="replace-with-a-long-random-secret" npm run mcp
tailscale funnel --bg --https=443 http://127.0.0.1:8787
```

Use the resulting Funnel URL as the MCP server URL. Prefer the bearer-token form if the client supports it; otherwise use the long secret path form only for private testing.

### ChatGPT MCP Setup

For this deployment, configure ChatGPT with:

```text
Name: Google Reviews Scraper
URL: https://imac.tail716865.ts.net/mcp
Authentication: Bearer token
Token: <MCP_SHARED_SECRET>
```

Do not put the real token in this README or in git history.

### macOS LaunchAgent Deployment

The current macOS setup runs the MCP server with launchd:

```text
Label: com.guyk.google-review-scraper-mcp
Runtime directory: /Users/guyk/.local/google-review-scraper-mcp
LaunchAgent: /Users/guyk/Library/LaunchAgents/com.guyk.google-review-scraper-mcp.plist
Local MCP URL: http://127.0.0.1:8787/mcp
Public Funnel URL: https://imac.tail716865.ts.net/mcp
Persistent Chrome profile: /Users/guyk/.local/google-review-scraper-mcp/chrome-profile
Job cache: /Users/guyk/.local/google-review-scraper-mcp/mcp-jobs
Logs: /Users/guyk/.local/google-review-scraper-mcp/logs
```

Install or refresh the runtime copy after changing the repo:

```bash
rsync -a --delete \
  --exclude node_modules \
  --exclude chrome-profile \
  --exclude mcp-jobs \
  --exclude logs \
  ./ /Users/guyk/.local/google-review-scraper-mcp/

cd /Users/guyk/.local/google-review-scraper-mcp
npm install --omit=dev
launchctl kickstart -k gui/$(id -u)/com.guyk.google-review-scraper-mcp
```

Check whether the MCP server is alive:

```bash
curl -sS http://127.0.0.1:8787/
```

Restart it:

```bash
launchctl kickstart -k gui/$(id -u)/com.guyk.google-review-scraper-mcp
```

Watch logs:

```bash
tail -f /Users/guyk/.local/google-review-scraper-mcp/logs/mcp-launchd.out.log
tail -f /Users/guyk/.local/google-review-scraper-mcp/logs/mcp-launchd.err.log
```

Clear completed/old job cache without deleting the browser session:

```bash
rm -rf /Users/guyk/.local/google-review-scraper-mcp/mcp-jobs/*
```

Do not delete `chrome-profile` during normal maintenance. It stores the warmed browser session that helps Google Maps show reviews consistently. Deleting it can cause Google Maps to limit review content until the profile is warmed up again with a normal visible browser session.

### MCP Troubleshooting

- `502 upstream error`: the MCP process is not reachable through Funnel or crashed during startup. Check launchd status/logs, then restart the LaunchAgent.
- `504 upstream request timeout`: the request took too long through the client/proxy. Use `start_google_reviews_scrape`, poll with `get_google_reviews_scrape_status`, then retrieve data with `get_google_reviews_batch`.
- Long `queued` status: another scrape is already running. The server runs one scrape at a time to avoid Chrome profile contention.
- Long `running` status: the scraper is still scrolling Google Maps. Large places can take 5 minutes or more, especially near `maxScrolls: 120`.
- `Google Maps is limiting review content`: the Chrome profile/session is being limited by Google Maps. Run once with a visible browser and the same profile, sign in or interact normally if needed, then retry.
- Large token/tool output: do not call `list_resources` for this server unless needed. If a batch is too large for the client, use a smaller `batchSize`.

## Completeness Check

For a no-miss confidence check, run one conservative baseline and one faster candidate, then compare review IDs:

```bash
npm run verify-fast -- --url "https://maps.app.goo.gl/GgtVZdgwUUT2af6o9" --browser-channel chrome --profile-dir ./chrome-profile
```

The verification command writes `output-verify-fast/baseline` and `output-verify-fast/fast`, then exits with code `1` if adaptive fast missed any baseline reviews.

You can also run the steps manually:

```bash
npm run scrape -- --url "https://maps.app.goo.gl/GgtVZdgwUUT2af6o9" --browser-channel chrome --profile-dir ./chrome-profile --output-dir output-baseline --scroll-delay-ms 3000 --stale-scroll-limit 6 --scroll-step-multiplier 1.3
npm run scrape -- --url "https://maps.app.goo.gl/GgtVZdgwUUT2af6o9" --browser-channel chrome --profile-dir ./chrome-profile --output-dir output-fast --fast
npm run compare -- output-baseline/reviews.json output-fast/reviews.json
```

If `Missing from candidate` is `0`, the faster run matched the baseline for the loaded review set.

## Tests

```bash
npm test
```

The tests use made-up reviews and a stub scraper. They do not contact Google or use `chrome-profile`. The page test needs Google Chrome and is skipped without it.

## GitHub Actions

Open the `Scrape Google Reviews` workflow, click `Run workflow`, then enter:

- `google_maps_url`: target Google Maps URL.
- `months`: recent-review window in months.
- `max_scrolls`: maximum scroll attempts.

After the workflow finishes, download the `google-reviews-output` artifact.

If Google limits Maps content on GitHub-hosted runners, the workflow will upload `failure-page.png` and `failure-page.html`. In that case, run the scraper locally or on a self-hosted runner with a regular browser session that can view the reviews.

Do not commit your `chrome-profile` directory. It can contain browser session data.
