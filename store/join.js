const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const parameters = new URLSearchParams(location.search);
const previewMode = parameters.has("preview");
let roomMediaUrl = null;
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
  status: document.querySelector("#joinStatus"),
  fallback: document.querySelector("#joinFallback")
};

elements.code.textContent = validCode ? code : "INVALID";
elements.displayName.value = localStorage.getItem("siniDisplayName") ?? "";
elements.openButton.disabled = true;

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
    elements.openButton.disabled = false;
    return;
  }
  if (!validCode) {
    elements.openButton.disabled = true;
    elements.status.textContent = "This invitation does not contain a valid room code.";
    return;
  }

  try {
    const response = await fetch(`${apiOrigin()}/api/sini/rooms/${code}/meta`);
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error ?? "That room is unavailable.");
    }
    roomMediaUrl = safeMediaUrl(result.room.media?.url);
    if (!roomMediaUrl) {
      throw new Error("That room does not have a valid watch link.");
    }
    const count = Number(result.participantCount ?? 0);
    elements.description.textContent = `${result.room.media.title} on ${
      result.room.media.platform
    } · ${count} ${count === 1 ? "person is" : "people are"} already inside.`;
    elements.openButton.disabled = false;
  } catch (error) {
    elements.status.textContent = error.message;
    elements.openButton.disabled = true;
  }
}

window.addEventListener("message", (event) => {
  if (event.source !== window || event.origin !== location.origin) {
    return;
  }
  if (event.data?.type === "SINI_EXTENSION_READY") {
    elements.status.textContent = "Sini is installed and ready.";
  }
  if (event.data?.type === "SINI_JOIN_RESULT") {
    if (event.data.ok) {
      elements.status.textContent = roomMediaUrl
        ? "You’re in. Opening the shared title…"
        : "You’re in. Open the shared title from Sini.";
      elements.fallback.hidden = true;
      if (roomMediaUrl) {
        setTimeout(() => location.assign(roomMediaUrl), 300);
      }
    } else {
      elements.status.textContent = event.data.error ?? "Sini could not join the room.";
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
    elements.status.textContent = "Choose a display name before joining.";
    elements.displayName.focus();
    return;
  }

  localStorage.setItem("siniDisplayName", displayName);
  elements.openButton.disabled = true;
  elements.status.textContent = "Opening Sini…";
  window.postMessage(
    {
      type: "SINI_JOIN_REQUEST",
      code,
      displayName
    },
    location.origin
  );

  setTimeout(() => {
    if (elements.status.textContent === "Opening Sini…") {
      elements.status.textContent = "Sini did not answer this invitation.";
      elements.fallback.hidden = false;
      elements.openButton.disabled = false;
    }
  }, 4_000);
});

void loadRoom();
