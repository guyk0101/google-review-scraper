const SIGN_IN_LINK_SELECTOR = 'a[href*="accounts.google.com/ServiceLogin"]';

// Signed-out Google Maps sessions only expose about five reviews, so a missing
// login must be detected instead of being mistaken for a complete result.
async function isSignedIn(page) {
  const cookies = await page.context().cookies("https://www.google.com");
  if (!cookies.some((cookie) => cookie.name === "SID" && cookie.value)) {
    return false;
  }

  // An expired session can keep its cookie while Google shows "Sign in" again.
  return (await page.locator(SIGN_IN_LINK_SELECTOR).count()) === 0;
}

module.exports = { isSignedIn };
