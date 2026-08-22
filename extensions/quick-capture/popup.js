import { getSafeUrl } from "./lib/core.js";
import {
  extensionApi,
  sendBackgroundRequest
} from "./lib/store.js";

const elements = {
  form: document.querySelector("#capture-form"),
  note: document.querySelector("#note"),
  tags: document.querySelector("#tags"),
  saveNote: document.querySelector("#save-note"),
  openInbox: document.querySelector("#open-inbox"),
  capturePage: document.querySelector("#capture-page"),
  captureSelection: document.querySelector("#capture-selection"),
  captureLink: document.querySelector("#capture-link"),
  pageLabel: document.querySelector("#page-label"),
  selectionLabel: document.querySelector("#selection-label"),
  linkLabel: document.querySelector("#link-label"),
  contextLoading: document.querySelector("#context-loading"),
  status: document.querySelector("#status"),
  pendingError: document.querySelector("#pending-error"),
  pendingErrorMessage: document.querySelector("#pending-error-message"),
  dismissError: document.querySelector("#dismiss-error"),
  storageWarning: document.querySelector("#storage-warning"),
  storageWarningMessage: document.querySelector("#storage-warning-message")
};

let pageContext = {
  title: "",
  url: "",
  selection: "",
  before: "",
  after: "",
  linkUrl: "",
  linkText: ""
};
let settings = {
  postCapture: "stay",
  theme: "system",
  defaultTags: []
};

function setStatus(message, kind = "") {
  elements.status.textContent = message;
  elements.status.dataset.kind = kind;
}

function truncateLabel(value, fallback) {
  const singleLine = String(value || "").replace(/\s+/g, " ").trim();
  if (!singleLine) {
    return fallback;
  }
  return singleLine.length > 34 ? `${singleLine.slice(0, 33)}...` : singleLine;
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme || "system";
}

function renderState(snapshot) {
  settings = snapshot.state.settings;
  applyTheme(settings.theme);

  const defaults = settings.defaultTags.join(", ");
  elements.tags.placeholder = defaults
    ? `Added automatically: ${defaults}`
    : "work, research";

  const error = snapshot.state.pendingError;
  elements.pendingError.hidden = !error;
  elements.pendingErrorMessage.textContent = error
    ? `${error.message} Open the inbox to recover or retry.`
    : "";

  const health = snapshot.storageInfo;
  const shouldWarn = ["warning", "critical", "blocked"].includes(health.level);
  elements.storageWarning.hidden = !shouldWarn;
  elements.storageWarningMessage.textContent = shouldWarn
    ? `Local storage is ${health.percentage}% full. Export or remove old captures soon.`
    : "";
}

async function loadState() {
  try {
    renderState(await sendBackgroundRequest("GET_STATE"));
  } catch (error) {
    setStatus(error.message, "error");
  }
}

function collectDocumentContext() {
  const selection = globalThis.getSelection?.();
  const selectionText = selection?.toString().trim() || "";
  let before = "";
  let after = "";

  if (selectionText && selection.rangeCount) {
    const range = selection.getRangeAt(0);
    const container =
      range.commonAncestorContainer.nodeType === Node.TEXT_NODE
        ? range.commonAncestorContainer.parentElement
        : range.commonAncestorContainer;
    const surroundingText = container?.textContent || "";
    const index = surroundingText.indexOf(selectionText);
    if (index >= 0) {
      before = surroundingText.slice(Math.max(0, index - 240), index);
      after = surroundingText.slice(
        index + selectionText.length,
        index + selectionText.length + 240
      );
    }
  }

  const activeElement =
    document.activeElement instanceof Element ? document.activeElement : null;
  const selectionElement =
    selection?.anchorNode?.nodeType === Node.ELEMENT_NODE
      ? selection.anchorNode
      : selection?.anchorNode?.parentElement;
  const anchor =
    activeElement?.closest("a[href]") || selectionElement?.closest?.("a[href]");

  return {
    selection: selectionText,
    before,
    after,
    linkUrl: anchor?.href || "",
    linkText: anchor?.textContent?.trim() || ""
  };
}

async function loadPageContext() {
  try {
    const [tab] = await extensionApi.tabs.query({
      active: true,
      currentWindow: true
    });
    pageContext.title = String(tab?.title || "").trim();
    pageContext.url = getSafeUrl(tab?.url);

    try {
      const [{ result }] = await extensionApi.scripting.executeScript({
        target: { tabId: tab.id },
        func: collectDocumentContext
      });
      pageContext = {
        ...pageContext,
        ...result,
        linkUrl: getSafeUrl(result?.linkUrl)
      };
    } catch {
      // Restricted browser pages can still provide their tab title and safe URL.
    }

    elements.capturePage.disabled = !pageContext.url;
    elements.captureSelection.disabled = !pageContext.selection;
    elements.captureLink.disabled = !pageContext.linkUrl;
    elements.pageLabel.textContent = truncateLabel(
      pageContext.title,
      pageContext.url ? "Current page" : "Unavailable here"
    );
    elements.selectionLabel.textContent = truncateLabel(
      pageContext.selection,
      "Nothing selected"
    );
    elements.linkLabel.textContent = truncateLabel(
      pageContext.linkText || pageContext.linkUrl,
      "Focus a link first"
    );
    elements.contextLoading.textContent = "Ready";
  } catch {
    elements.contextLoading.textContent = "Unavailable";
    elements.pageLabel.textContent = "Cannot read this tab";
  }
}

async function saveItem(item, button) {
  button.disabled = true;
  setStatus("Saving locally...");
  try {
    const snapshot = await sendBackgroundRequest("CREATE_ITEM", { item });
    renderState(snapshot);
    setStatus("Saved to your inbox.", "success");
    return true;
  } catch (error) {
    setStatus(error.message, "error");
    return false;
  } finally {
    button.disabled = false;
  }
}

function finishCapture() {
  elements.note.value = "";
  elements.tags.value = "";

  if (settings.postCapture === "open-inbox") {
    void sendBackgroundRequest("OPEN_INBOX").finally(() => window.close());
  } else if (settings.postCapture === "close") {
    window.setTimeout(() => window.close(), 450);
  } else {
    elements.note.focus();
  }
}

elements.form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = elements.note.value.trim();
  if (!text) {
    setStatus("Write something before saving.", "error");
    elements.note.focus();
    return;
  }

  const saved = await saveItem(
    {
      type: "note",
      text,
      tags: elements.tags.value
    },
    elements.saveNote
  );
  if (saved) {
    finishCapture();
  }
});

elements.capturePage.addEventListener("click", async () => {
  const saved = await saveItem(
    {
      type: "page",
      text: pageContext.title || pageContext.url,
      title: pageContext.title,
      url: pageContext.url,
      tags: elements.tags.value
    },
    elements.capturePage
  );
  if (saved) {
    finishCapture();
  }
});

elements.captureSelection.addEventListener("click", async () => {
  const saved = await saveItem(
    {
      type: "selection",
      text: pageContext.selection,
      title: pageContext.title,
      url: pageContext.url,
      tags: elements.tags.value,
      selectionContext: {
        pageTitle: pageContext.title,
        pageUrl: pageContext.url,
        before: pageContext.before,
        after: pageContext.after
      }
    },
    elements.captureSelection
  );
  if (saved) {
    finishCapture();
  }
});

elements.captureLink.addEventListener("click", async () => {
  const saved = await saveItem(
    {
      type: "link",
      text: pageContext.linkText || pageContext.linkUrl,
      title: pageContext.linkText || pageContext.title,
      url: pageContext.linkUrl,
      tags: elements.tags.value,
      selectionContext: {
        pageTitle: pageContext.title,
        pageUrl: pageContext.url
      }
    },
    elements.captureLink
  );
  if (saved) {
    finishCapture();
  }
});

elements.openInbox.addEventListener("click", () => {
  void sendBackgroundRequest("OPEN_INBOX")
    .then(() => window.close())
    .catch((error) => setStatus(error.message, "error"));
});

elements.dismissError.addEventListener("click", async () => {
  try {
    renderState(await sendBackgroundRequest("CLEAR_ERROR"));
    setStatus("Error cleared.", "success");
  } catch (error) {
    setStatus(error.message, "error");
  }
});

document.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
    event.preventDefault();
    elements.form.requestSubmit();
  } else if (event.altKey && event.key.toLocaleLowerCase() === "p") {
    elements.capturePage.click();
  } else if (event.altKey && event.key.toLocaleLowerCase() === "s") {
    elements.captureSelection.click();
  } else if (event.altKey && event.key.toLocaleLowerCase() === "l") {
    elements.captureLink.click();
  }
});

elements.note.focus();
void Promise.all([loadState(), loadPageContext()]);
