chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (
    message?.type !== "quiet-feed:open-options" ||
    sender.id !== chrome.runtime.id
  ) {
    return false;
  }

  chrome.runtime
    .openOptionsPage()
    .then(() => sendResponse({ ok: true }))
    .catch((error) => sendResponse({ ok: false, error: error.message }));

  return true;
});
