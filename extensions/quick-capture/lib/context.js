import { getSafeUrl } from "./core.js";

export function collectFrameContext() {
  let framePath = "0";
  try {
    const indexes = [];
    let frameWindow = globalThis;
    while (frameWindow !== frameWindow.top) {
      const parentWindow = frameWindow.parent;
      const frameElement = frameWindow.frameElement;
      const siblings = [
        ...parentWindow.document.querySelectorAll("iframe, frame")
      ];
      const frameIndex = siblings.indexOf(frameElement);
      if (frameIndex < 0) {
        throw new Error("Frame ancestry is unavailable.");
      }
      indexes.unshift(frameIndex);
      frameWindow = parentWindow;
    }
    framePath = `0${indexes.map((index) => `.${index}`).join("")}`;
  } catch {
    framePath = "";
  }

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
  const focusedAnchor = activeElement?.closest("a[href]") || null;
  const anchor = focusedAnchor || selectionElement?.closest?.("a[href]") || null;
  const activeTag =
    activeElement?.localName || activeElement?.tagName?.toLowerCase();

  return {
    selection: selectionText,
    before,
    after,
    linkUrl: anchor?.href || "",
    linkText: anchor?.textContent?.trim() || "",
    linkIsFocused: Boolean(focusedAnchor),
    hasFocus:
      document.hasFocus() && activeTag !== "iframe" && activeTag !== "frame",
    frameTitle: document.title || "",
    frameUrl: globalThis.location?.href || "",
    framePath
  };
}

export function collectAccessibleFrameContexts() {
  const contexts = [];

  function collectWindow(frameWindow, framePath) {
    let frameDocument;
    try {
      frameDocument = frameWindow.document;
      void frameDocument.documentElement;
    } catch {
      return;
    }

    const selection = frameWindow.getSelection?.();
    const selectionText = selection?.toString().trim() || "";
    let before = "";
    let after = "";
    if (selectionText && selection.rangeCount) {
      const range = selection.getRangeAt(0);
      const container =
        range.commonAncestorContainer.nodeType === 3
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

    const activeElement = frameDocument.activeElement;
    const selectionElement =
      selection?.anchorNode?.nodeType === 1
        ? selection.anchorNode
        : selection?.anchorNode?.parentElement;
    const focusedAnchor = activeElement?.closest?.("a[href]") || null;
    const anchor =
      focusedAnchor || selectionElement?.closest?.("a[href]") || null;
    const activeTag =
      activeElement?.localName || activeElement?.tagName?.toLowerCase();
    contexts.push({
      selection: selectionText,
      before,
      after,
      linkUrl: anchor?.href || "",
      linkText: anchor?.textContent?.trim() || "",
      linkIsFocused: Boolean(focusedAnchor),
      hasFocus:
        frameDocument.hasFocus() &&
        activeTag !== "iframe" &&
        activeTag !== "frame",
      frameTitle: frameDocument.title || "",
      frameUrl: frameWindow.location?.href || "",
      framePath
    });

    [...frameDocument.querySelectorAll("iframe, frame")].forEach(
      (frame, index) => {
        try {
          collectWindow(frame.contentWindow, `${framePath}.${index}`);
        } catch {
          // Cross-origin and browser-restricted descendants are intentionally skipped.
        }
      }
    );
  }

  collectWindow(globalThis, "0");
  return contexts;
}

export function collectActiveFrameHint() {
  let frameWindow = globalThis;
  let frameTitle = document.title || "";
  let frameUrl = globalThis.location?.href || "";
  let framePath = "0";

  for (let depth = 0; depth < 20; depth += 1) {
    let activeElement;
    try {
      activeElement = frameWindow.document.activeElement;
    } catch {
      break;
    }

    const activeTag =
      activeElement?.localName || activeElement?.tagName?.toLowerCase();
    if (!["iframe", "frame"].includes(activeTag)) {
      break;
    }

    const frameSiblings = [
      ...frameWindow.document.querySelectorAll("iframe, frame")
    ];
    const frameIndex = frameSiblings.indexOf(activeElement);
    if (frameIndex < 0) {
      break;
    }
    framePath = `${framePath}.${frameIndex}`;
    frameUrl = activeElement.src || frameUrl;
    try {
      frameWindow = activeElement.contentWindow;
      frameTitle = frameWindow.document.title || frameTitle;
      frameUrl = frameWindow.location?.href || frameUrl;
    } catch {
      break;
    }
  }

  return { frameTitle, frameUrl, framePath };
}

function getCandidatePriority(candidate) {
  if (candidate.selection && candidate.hasFocus) {
    return 5;
  }
  if (candidate.linkUrl && candidate.linkIsFocused && candidate.hasFocus) {
    return 4;
  }
  if (candidate.selection) {
    return 3;
  }
  if (candidate.linkUrl && candidate.linkIsFocused) {
    return 2;
  }
  return candidate.linkUrl ? 1 : 0;
}

export function chooseBestFrameContext(injectionResults) {
  const candidates = (Array.isArray(injectionResults) ? injectionResults : [])
    .map((entry, index) => {
      const result = entry?.result;
      if (!result || typeof result !== "object") {
        return null;
      }

      const candidate = {
        frameId: Number.isInteger(entry.frameId)
          ? entry.frameId
          : Number.MAX_SAFE_INTEGER,
        documentId:
          typeof entry.documentId === "string" ? entry.documentId : "",
        originalIndex: index,
        selection: String(result.selection || "").trim(),
        before: String(result.before || ""),
        after: String(result.after || ""),
        linkUrl: getSafeUrl(result.linkUrl),
        linkText: String(result.linkText || "").trim(),
        linkIsFocused: Boolean(result.linkIsFocused),
        hasFocus: Boolean(result.hasFocus || result.wasActive),
        wasActive: Boolean(result.wasActive),
        frameTitle: String(result.frameTitle || "").trim(),
        frameUrl: getSafeUrl(result.frameUrl),
        framePath: typeof result.framePath === "string" ? result.framePath : ""
      };
      candidate.priority = getCandidatePriority(candidate);
      return candidate.priority ? candidate : null;
    })
    .filter(Boolean);

  candidates.sort(
    (left, right) =>
      right.priority - left.priority ||
      left.frameId - right.frameId ||
      left.documentId.localeCompare(right.documentId) ||
      left.originalIndex - right.originalIndex
  );

  return candidates[0] ?? null;
}

export function applyActiveFrameHint(injectionResults, activeFrameHint) {
  const activeFramePath =
    typeof activeFrameHint?.framePath === "string"
      ? activeFrameHint.framePath
      : "";
  if (!activeFramePath) {
    return injectionResults;
  }

  return injectionResults.map((entry) => ({
    ...entry,
    result:
      entry?.result && typeof entry.result === "object"
        ? {
            ...entry.result,
            wasActive: entry.result.framePath === activeFramePath
          }
        : entry?.result
  }));
}

export async function readTabFrameContexts(scripting, tabId) {
  let activeFrameHint = null;
  try {
    const [hint] = await scripting.executeScript({
      target: { tabId },
      func: collectActiveFrameHint
    });
    activeFrameHint = hint?.result ?? null;
  } catch {
    // Context collection still works without a preserved active-frame hint.
  }

  try {
    const results = await scripting.executeScript({
      target: { tabId, allFrames: true },
      func: collectFrameContext
    });
    return applyActiveFrameHint(results, activeFrameHint);
  } catch {
    try {
      const fallback = await scripting.executeScript({
        target: { tabId },
        func: collectAccessibleFrameContexts
      });
      const results = fallback.flatMap((entry) =>
        (Array.isArray(entry.result) ? entry.result : []).map(
          (result, index) => ({
            frameId: Number.isInteger(entry.frameId) ? entry.frameId : 0,
            documentId: `accessible-${result.framePath || index}`,
            result
          })
        )
      );
      return applyActiveFrameHint(results, activeFrameHint);
    } catch {
      return [];
    }
  }
}
