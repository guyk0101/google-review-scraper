// Exits 0 when the persistent profile is signed in to Google, 1 otherwise.
const { chromium } = require("playwright");
const { isSignedIn } = require("../google-session");
const { clearProfileLocks } = require("../scrape");

async function main() {
  clearProfileLocks(process.env.PROFILE_DIR);
  const context = await chromium.launchPersistentContext(process.env.PROFILE_DIR, {
    channel: process.env.BROWSER_CHANNEL,
    headless: true,
    locale: process.env.LOCALE || "zh-TW",
  });

  try {
    const page = context.pages()[0] || (await context.newPage());
    await page.goto("https://www.google.com/maps", { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(3000);
    return await isSignedIn(page);
  } finally {
    await context.close();
  }
}

main()
  .then((signedIn) => {
    console.log(signedIn ? "Google login: OK" : "Google login: NOT signed in");
    process.exit(signedIn ? 0 : 1);
  })
  .catch((error) => {
    console.error(error);
    process.exit(2);
  });
