const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const parameters = new URLSearchParams(location.search);
const previewMode = parameters.has("preview");
let roomMediaUrl = null;
let roomPlatformName = "the video";
let extensionReady = false;
let roomReady = false;
let joinPending = false;
const code = String(parameters.get("room") ?? "")
  .toUpperCase()
  .replace(/[^A-Z0-9]/g, "")
  .slice(0, 8);
const validCode =
  code.length === 8 &&
  [...code].every((character) => ROOM_CODE_ALPHABET.includes(character));

const elements = {
  code: document.querySelector("#inviteCode"),
  description: document.querySelector("#roomDescription"),
  displayName: document.querySelector("#joinDisplayName"),
  openButton: document.querySelector("#openSiniButton"),
  openButtonLabel: document.querySelector("#openSiniButtonLabel"),
  status: document.querySelector("#joinStatus"),
  fallback: document.querySelector("#joinFallback")
};

elements.code.textContent = validCode ? code : "INVALID";
elements.displayName.value = localStorage.getItem("siniDisplayName") ?? "";
elements.openButton.disabled = true;

function setStatus(message, tone = "neutral") {
  elements.status.textContent = message;
  elements.status.dataset.tone = tone;
  elements.status.setAttribute("role", tone === "error" ? "alert" : "status");
  elements.status.setAttribute(
    "aria-live",
    tone === "error" ? "assertive" : "polite"
  );
}

function showReadyStatus() {
  setStatus(
    extensionReady
      ? "Sini is installed. Enter your name, then join the party."
      : "Room found. Enter your name, then join the party.",
    extensionReady ? "success" : "neutral"
  );
}

function apiOrigin() {
  return location.hostname === "localhost" || location.hostname === "127.0.0.1"
    ? "http://127.0.0.1:8787"
    : location.origin;
}

function safeMediaUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:") {
      return url.href;
    }
    if (
      url.protocol === "http:" &&
      ["localhost", "127.0.0.1"].includes(location.hostname) &&
      ["localhost", "127.0.0.1"].includes(url.hostname)
    ) {
      return url.href;
    }
  } catch {
    // The room metadata did not contain a usable watch URL.
  }
  return null;
}

async function loadRoom() {
  if (previewMode) {
    elements.description.textContent =
      "Maya invited you to watch The Last Light — Episode 4 with 3 friends.";
    roomReady = true;
    extensionReady = true;
    setStatus("Sini is installed. Enter your name, then join the party.", "success");
    elements.openButton.disabled = false;
    return;
  }
  if (!validCode) {
    elements.openButton.disabled = true;
    setStatus(
      "This invitation is missing a valid 8-character room code. Ask the host for a new link.",
      "error"
    );
    return;
  }

  try {
    setStatus("Checking whether this watch party is still available…", "progress");
    const response = await fetch(`${apiOrigin()}/api/sini/rooms/${code}/meta`);
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error ?? "That room is unavailable.");
    }
    roomMediaUrl = safeMediaUrl(result.room.media?.url);
    if (!roomMediaUrl) {
      throw new Error(
        "This party has no valid watch link. Ask the host to start a new room."
      );
    }
    roomPlatformName = String(result.room.media.platform || "the video");
    const count = Number(result.participantCount ?? 0);
    elements.description.textContent = `${result.room.media.title} on ${
      result.room.media.platform
    } · ${count} ${count === 1 ? "person is" : "people are"} already inside.`;
    elements.openButtonLabel.textContent = `Join party and open ${roomPlatformName}`;
    roomReady = true;
    elements.openButton.disabled = false;
    showReadyStatus();
  } catch (error) {
    roomReady = false;
    setStatus(error.message, "error");
    elements.openButton.disabled = true;
  }
}

window.addEventListener("message", (event) => {
  if (event.source !== window || event.origin !== location.origin) {
    return;
  }
  if (event.data?.type === "SINI_EXTENSION_READY") {
    extensionReady = true;
    if (roomReady && !joinPending) {
      showReadyStatus();
    }
  }
  if (event.data?.type === "SINI_JOIN_RESULT") {
    joinPending = false;
    if (event.data.ok) {
      setStatus(
        roomMediaUrl
          ? `Joined. Opening ${roomPlatformName} now…`
          : "Joined. Open the shared title from Sini.",
        "success"
      );
      elements.fallback.hidden = true;
      if (roomMediaUrl) {
        setTimeout(() => location.assign(roomMediaUrl), 300);
      }
    } else {
      setStatus(
        event.data.error ??
          "Sini could not join this room. Check the code and try again.",
        "error"
      );
      elements.openButton.disabled = false;
    }
  }
});

elements.openButton.addEventListener("click", () => {
  const displayName = elements.displayName.value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 24);
  if (!displayName) {
    setStatus("Enter your name so everyone knows who joined.", "error");
    elements.displayName.focus();
    return;
  }

  localStorage.setItem("siniDisplayName", displayName);
  joinPending = true;
  elements.openButton.disabled = true;
  setStatus("Joining the party and preparing the shared video…", "progress");
  window.postMessage(
    {
      type: "SINI_JOIN_REQUEST",
      code,
      displayName
    },
    location.origin
  );

  setTimeout(() => {
    if (
      elements.status.textContent ===
      "Joining the party and preparing the shared video…"
    ) {
      joinPending = false;
      setStatus(
        "Sini did not answer. Install or enable the extension, reload this page, and try again.",
        "error"
      );
      elements.fallback.hidden = false;
      elements.openButton.disabled = false;
    }
  }, 4_000);
});

void loadRoom();
