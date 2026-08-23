import {
  isRoomCode,
  normalizeRoomCode,
  sanitizeDisplayName
} from "./lib/core.js";

const elements = {
  landingView: document.querySelector("#landingView"),
  roomView: document.querySelector("#roomView"),
  composerShell: document.querySelector("#composerShell"),
  connectionPill: document.querySelector("#connectionPill"),
  displayName: document.querySelector("#displayName"),
  createButton: document.querySelector("#createButton"),
  createButtonLabel: document.querySelector("#createButtonLabel"),
  joinForm: document.querySelector("#joinForm"),
  joinButton: document.querySelector("#joinButton"),
  roomCode: document.querySelector("#roomCode"),
  roomCodeLabel: document.querySelector("#roomCodeLabel"),
  copyInviteButton: document.querySelector("#copyInviteButton"),
  leaveButton: document.querySelector("#leaveButton"),
  mediaPlatform: document.querySelector("#mediaPlatform"),
  mediaTitle: document.querySelector("#mediaTitle"),
  syncStatus: document.querySelector("#syncStatus"),
  openMediaButton: document.querySelector("#openMediaButton"),
  bindTabButton: document.querySelector("#bindTabButton"),
  shareMediaButton: document.querySelector("#shareMediaButton"),
  peopleCount: document.querySelector("#peopleCount"),
  peopleList: document.querySelector("#peopleList"),
  controlMode: document.querySelector("#controlMode"),
  countdownButton: document.querySelector("#countdownButton"),
  chatFeed: document.querySelector("#chatFeed"),
  typingStatus: document.querySelector("#typingStatus"),
  chatForm: document.querySelector("#chatForm"),
  chatInput: document.querySelector("#chatInput"),
  notice: document.querySelector("#notice"),
  noticeText: document.querySelector("#noticeText"),
  dismissNotice: document.querySelector("#dismissNotice"),
  miniReaction: document.querySelector("#miniReaction")
};

const pending = new Map();
let requestId = 0;
let currentState = null;
let typingTimer = null;
let port = null;

const previewMode = new URLSearchParams(location.search).has("preview");

function demoState() {
  const now = Date.now();
  return {
    connection: "connected",
    profile: { displayName: "Maya", activeRoomCode: "MVNENYTE" },
    inviteUrl: "https://extensions.lepta.app/join.html?room=MVNENYTE",
    self: {
      memberId: "maya",
      isHost: true,
      name: "Maya",
      color: "#ef4444"
    },
    room: {
      code: "MVNENYTE",
      controlMode: "host",
      preferredControlMode: "host",
      hostPresent: true,
      media: {
        platform: "Netflix",
        title: "The Last Light — Episode 4",
        url: "https://www.netflix.com/watch/123"
      }
    },
    participants: [
      { memberId: "maya", name: "Maya", color: "#ef4444", isHost: true },
      { memberId: "leo", name: "Leo", color: "#8d7cff", isHost: false },
      { memberId: "nia", name: "Nia", color: "#5ee6c4", isHost: false },
      { memberId: "sam", name: "Sam", color: "#ffbe5c", isHost: false }
    ],
    messages: [
      {
        id: "one",
        memberId: "leo",
        name: "Leo",
        color: "#8d7cff",
        text: "Wait, did anyone else see that?",
        sentAt: now - 48_000
      },
      {
        id: "two",
        memberId: "nia",
        name: "Nia",
        color: "#5ee6c4",
        text: "That reveal was WILD 😮",
        sentAt: now - 17_000
      },
      {
        id: "three",
        memberId: "maya",
        name: "Maya",
        color: "#ef4444",
        text: "Nobody press pause. We’re finishing this.",
        sentAt: now - 4_000
      }
    ],
    typing: [{ memberId: "sam", name: "Sam" }],
    boundTabId: 12,
    localStatus: "synced",
    error: null
  };
}

function command(action, payload = {}) {
  if (previewMode) {
    return Promise.resolve({ ok: true });
  }
  if (!port) {
    return Promise.reject(new Error("Sini is reconnecting."));
  }
  const id = ++requestId;
  port.postMessage({ id, action, payload });
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

function initials(name) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();
}

function formatTime(timestamp) {
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit"
  }).format(new Date(timestamp));
}

function connectionLabel(connection) {
  if (connection === "connected") {
    return "Connected";
  }
  if (["connecting", "reconnecting"].includes(connection)) {
    return connection === "connecting" ? "Connecting" : "Reconnecting";
  }
  return "Ready to start";
}

function syncLabel(status) {
  return (
    {
      synced: "Playback is synchronized",
      correct: "Playback was resynchronized",
      connected: "This player tab is connected",
      buffering: "Waiting for the video to finish buffering",
      ad: "Synchronization is paused during this ad",
      "play-blocked": "Press Play once on the video to allow synchronization",
      "different-media": "Open the shared title to connect playback",
      "not-ready": "Open the title, then choose Connect current tab",
      opening: "Opening the shared title in a new tab…",
      connecting: "Joining the watch party…",
      waiting: "Open a supported video to connect playback"
    }[status] ?? "Watching together"
  );
}

function renderParticipants(participants) {
  elements.peopleList.replaceChildren(
    ...participants.map((participant) => {
      const person = document.createElement("div");
      person.className = "person";
      const avatar = document.createElement("div");
      avatar.className = `person-avatar${participant.isHost ? " host" : ""}`;
      avatar.style.background = participant.color;
      avatar.textContent = initials(participant.name);
      const name = document.createElement("span");
      name.textContent = participant.name;
      person.append(avatar, name);
      return person;
    })
  );
  elements.peopleCount.textContent = `${participants.length} ${
    participants.length === 1 ? "person here" : "people here"
  }`;
}

function renderMessages(messages) {
  const wasNearBottom =
    elements.chatFeed.scrollHeight -
      elements.chatFeed.scrollTop -
      elements.chatFeed.clientHeight <
    60;

  if (!messages.length) {
    const empty = document.createElement("p");
    empty.className = "empty-chat";
    empty.textContent = "No messages yet. Say hello to everyone.";
    elements.chatFeed.replaceChildren(empty);
    return;
  }

  elements.chatFeed.replaceChildren(
    ...messages.map((message) => {
      const article = document.createElement("article");
      article.className = "chat-message";
      const avatar = document.createElement("span");
      avatar.className = "chat-avatar";
      avatar.style.background = message.color;
      avatar.textContent = initials(message.name);
      const content = document.createElement("div");
      const header = document.createElement("header");
      const name = document.createElement("strong");
      name.textContent = message.name;
      const time = document.createElement("time");
      time.dateTime = new Date(message.sentAt).toISOString();
      time.textContent = formatTime(message.sentAt);
      const text = document.createElement("p");
      text.textContent = message.text;
      header.append(name, time);
      content.append(header, text);
      article.append(avatar, content);
      return article;
    })
  );
  if (wasNearBottom) {
    elements.chatFeed.scrollTop = elements.chatFeed.scrollHeight;
  }
}

function render(state) {
  currentState = state;
  const inRoom = Boolean(state.room);
  elements.landingView.hidden = inRoom;
  elements.roomView.hidden = !inRoom;
  elements.composerShell.hidden = !inRoom;

  elements.connectionPill.className = `connection-pill ${state.connection}`;
  elements.connectionPill.querySelector("span").textContent = connectionLabel(
    state.connection
  );
  elements.displayName.value ||= state.profile?.displayName ?? "";

  elements.notice.hidden = !state.error;
  elements.noticeText.textContent = state.error ?? "";
  if (!inRoom) {
    return;
  }

  elements.roomCodeLabel.textContent = state.room.code;
  elements.mediaPlatform.textContent = state.room.media?.platform ?? "Watch party";
  elements.mediaTitle.textContent = state.room.media?.title ?? "Choose a title";
  elements.syncStatus.textContent = syncLabel(state.localStatus);
  elements.controlMode.value =
    state.room.preferredControlMode ?? state.room.controlMode ?? "host";

  for (const element of document.querySelectorAll(".host-action")) {
    element.hidden = state.self?.isHost !== true;
  }
  elements.countdownButton.disabled = state.connection !== "connected";
  elements.bindTabButton.hidden = Number.isInteger(state.boundTabId);
  renderParticipants(state.participants ?? []);
  renderMessages(state.messages ?? []);

  const typing = (state.typing ?? []).map(({ name }) => name);
  elements.typingStatus.textContent = typing.length
    ? `${typing.slice(0, 2).join(" & ")} ${
        typing.length === 1 ? "is" : "are"
      } typing…`
    : "";
}

function showReaction(emoji) {
  elements.miniReaction.classList.remove("animate");
  elements.miniReaction.textContent = emoji;
  void elements.miniReaction.offsetWidth;
  elements.miniReaction.classList.add("animate");
}

function connectPort() {
  port = chrome.runtime.connect({ name: "sini-panel" });
  port.onMessage.addListener((message) => {
    if (message.type === "response") {
      const request = pending.get(message.id);
      if (!request) {
        return;
      }
      pending.delete(message.id);
      if (message.error) {
        request.reject(new Error(message.error));
      } else {
        request.resolve(message.result);
      }
      return;
    }
    if (message.type === "state") {
      render(message.state);
      if (message.event?.type === "reaction") {
        showReaction(message.event.emoji);
      }
    }
  });
  port.onDisconnect.addListener(() => {
    port = null;
    for (const { reject } of pending.values()) {
      reject(new Error("Sini restarted. Try that again."));
    }
    pending.clear();
    setTimeout(connectPort, 250);
  });
}

elements.createButton.addEventListener("click", async () => {
  const displayName = sanitizeDisplayName(elements.displayName.value);
  elements.createButton.disabled = true;
  elements.createButtonLabel.textContent = "Creating the watch party…";
  try {
    await command("create", { displayName });
  } catch {
    // The background publishes the actionable error in state.
  } finally {
    elements.createButton.disabled = false;
    elements.createButtonLabel.textContent = "Start a party with this tab";
  }
});

elements.roomCode.addEventListener("input", () => {
  elements.roomCode.value = normalizeRoomCode(elements.roomCode.value);
});

elements.joinForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const code = normalizeRoomCode(elements.roomCode.value);
  if (!isRoomCode(code)) {
    elements.notice.hidden = false;
    elements.noticeText.textContent =
      "Enter all 8 characters from the room invitation.";
    return;
  }
  elements.joinButton.disabled = true;
  elements.joinButton.textContent = "Joining…";
  try {
    await command("join", {
      code,
      displayName: sanitizeDisplayName(elements.displayName.value)
    });
  } catch {
    // The background publishes the actionable error in state.
  } finally {
    elements.joinButton.disabled = false;
    elements.joinButton.textContent = "Join room";
  }
});

elements.copyInviteButton.addEventListener("click", async () => {
  if (!currentState?.inviteUrl) {
    return;
  }
  try {
    await navigator.clipboard.writeText(currentState.inviteUrl);
    elements.copyInviteButton.querySelector("i").textContent = "Link copied";
    setTimeout(() => {
      elements.copyInviteButton.querySelector("i").textContent = "Copy link";
    }, 1_500);
  } catch {
    elements.notice.hidden = false;
    elements.noticeText.textContent =
      "The invite link could not be copied. Share the 8-character room code instead.";
  }
});

elements.leaveButton.addEventListener("click", () => {
  void command("leave").catch(() => {});
});
elements.openMediaButton.addEventListener("click", () => {
  void command("open-media").catch(() => {});
});
elements.bindTabButton.addEventListener("click", () => {
  void command("bind-current").catch(() => {});
});
elements.shareMediaButton.addEventListener("click", () => {
  void command("share-current").catch(() => {});
});
elements.controlMode.addEventListener("change", () => {
  void command("control-mode", { mode: elements.controlMode.value }).catch(() => {});
});
elements.countdownButton.addEventListener("click", () => {
  void command("countdown").catch(() => {});
});

for (const button of document.querySelectorAll("[data-reaction]")) {
  button.addEventListener("click", () => {
    showReaction(button.dataset.reaction);
    void command("reaction", { emoji: button.dataset.reaction }).catch(() => {});
  });
}

elements.chatInput.addEventListener("input", () => {
  void command("typing", {
    active: Boolean(elements.chatInput.value.trim())
  }).catch(() => {});
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => {
    void command("typing", { active: false }).catch(() => {});
  }, 1_800);
});

elements.chatForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = elements.chatInput.value.trim();
  if (!text) {
    return;
  }
  elements.chatInput.value = "";
  clearTimeout(typingTimer);
  try {
    await command("chat", { text });
    await command("typing", { active: false });
  } catch {
    elements.chatInput.value = text;
  }
});

elements.dismissNotice.addEventListener("click", () => {
  elements.notice.hidden = true;
  void command("dismiss-error").catch(() => {});
});

if (previewMode || !globalThis.chrome?.runtime?.connect) {
  render(demoState());
} else {
  connectPort();
}
