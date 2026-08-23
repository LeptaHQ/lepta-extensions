import {
  buildInviteUrl,
  buildWebSocketUrl,
  estimateClockOffset,
  isDirectPlaybackEvent,
  isRoomCode,
  normalizeRoomCode,
  platformForUrl,
  sameMedia,
  sanitizeApiOrigin,
  sanitizeDisplayName,
  shareablePlayback,
  shouldPublishPlayback
} from "./lib/core.js";

const PROFILE_KEY = "siniProfile";
const SESSION_KEY = "siniSession";
const RECONNECT_ALARM = "sini-reconnect";
const PANEL_PORT = "sini-panel";

let profilePromise = null;
let hydratedPromise = null;
let socket = null;
let pingTimer = null;
let reconnectTimer = null;
let reconnectAttempt = 0;
let intentionallyClosing = false;
let socketRoomCode = null;
let clockSamples = [];
const panelPorts = new Set();

let state = {
  connection: "idle",
  room: null,
  self: null,
  participants: [],
  messages: [],
  typing: [],
  boundTabId: null,
  localStatus: "waiting",
  error: null,
  clockOffset: 0
};

function createClientId() {
  return crypto.randomUUID();
}

async function loadProfile() {
  if (!profilePromise) {
    profilePromise = chrome.storage.local.get(PROFILE_KEY).then(async (stored) => {
      const raw = stored[PROFILE_KEY] ?? {};
      const profile = {
        version: 1,
        clientId:
          typeof raw.clientId === "string" && raw.clientId.length >= 8
            ? raw.clientId
            : createClientId(),
        displayName: sanitizeDisplayName(raw.displayName),
        activeRoom:
          raw.activeRoom && isRoomCode(raw.activeRoom.code)
            ? {
                code: normalizeRoomCode(raw.activeRoom.code),
                hostKey:
                  typeof raw.activeRoom.hostKey === "string"
                    ? raw.activeRoom.hostKey
                    : null
              }
            : null,
        apiOrigin: sanitizeApiOrigin(raw.apiOrigin)
      };
      await chrome.storage.local.set({ [PROFILE_KEY]: profile });
      return profile;
    });
  }
  return profilePromise;
}

async function saveProfile(profile) {
  profilePromise = Promise.resolve(profile);
  await chrome.storage.local.set({ [PROFILE_KEY]: profile });
}

function publicState(profile) {
  return {
    ...state,
    profile: {
      displayName: profile.displayName,
      activeRoomCode: profile.activeRoom?.code ?? null
    },
    inviteUrl:
      profile.activeRoom?.code && state.room
        ? buildInviteUrl(profile.apiOrigin, profile.activeRoom.code)
        : null
  };
}

async function persistAndBroadcast(event = null) {
  const profile = await loadProfile();
  await chrome.storage.session.set({
    [SESSION_KEY]: {
      ...state,
      typing: []
    }
  });
  const message = {
    type: "state",
    state: publicState(profile),
    event
  };
  for (const port of panelPorts) {
    try {
      port.postMessage(message);
    } catch {
      panelPorts.delete(port);
    }
  }
}

async function hydrate() {
  if (!hydratedPromise) {
    hydratedPromise = Promise.all([
      loadProfile(),
      chrome.storage.session.get(SESSION_KEY)
    ]).then(([, stored]) => {
      const saved = stored[SESSION_KEY];
      if (saved && typeof saved === "object") {
        state = {
          ...state,
          ...saved,
          connection: "idle",
          typing: [],
          error: null
        };
      }
    });
  }
  return hydratedPromise;
}

function clearTimers() {
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function sendSocket(message) {
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    throw new Error("Sini is reconnecting. Try again in a moment.");
  }
  socket.send(JSON.stringify(message));
}

async function scheduleReconnect() {
  const profile = await loadProfile();
  if (!profile.activeRoom || intentionallyClosing) {
    return;
  }

  const delay = Math.min(15_000, 1_000 * 2 ** reconnectAttempt);
  reconnectAttempt += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connectRoom();
  }, delay);
  await chrome.alarms.create(RECONNECT_ALARM, { delayInMinutes: 0.5 });
}

function updateClock(serverTime, sentAt = null) {
  const receivedAt = Date.now();
  if (Number.isFinite(sentAt)) {
    clockSamples = [
      ...clockSamples,
      { sentAt, receivedAt, serverTime }
    ].slice(-8);
    state.clockOffset = estimateClockOffset(clockSamples);
  } else if (clockSamples.length === 0 && Number.isFinite(serverTime)) {
    state.clockOffset = serverTime - receivedAt;
  }
}

async function sendToBoundTab(message) {
  if (!Number.isInteger(state.boundTabId)) {
    return null;
  }
  try {
    return await chrome.tabs.sendMessage(state.boundTabId, message);
  } catch (error) {
    state.localStatus = "not-ready";
    state.error =
      "Open the shared title, start the video, then choose Connect current tab.";
    await persistAndBroadcast();
    return { error: error.message };
  }
}

async function handleServerMessage(message) {
  updateClock(message.serverTime, message.clientSentAt);

  if (message.type === "snapshot") {
    state.connection = "connected";
    state.self = message.self;
    state.room = message.room;
    state.participants = message.participants ?? [];
    state.messages = message.messages ?? [];
    state.error = null;
    reconnectAttempt = 0;
    await chrome.alarms.clear(RECONNECT_ALARM);
    await persistAndBroadcast();
    await sendToBoundTab({
      type: "SINI_SET_ACTIVE",
      active: true,
      mediaUrl: state.room?.media?.url
    });
    if (state.self?.isHost && state.room?.revision === 0) {
      const media = await sendToBoundTab({ type: "SINI_MEDIA_INFO" });
      if (media?.media?.playback) {
        sendSocket({
          type: "playback",
          event: "snapshot",
          playback: shareablePlayback(media.media.playback)
        });
      }
    } else if (state.room?.playback) {
      await sendToBoundTab({
        type: "SINI_APPLY_PLAYBACK",
        playback: state.room.playback,
        mediaUrl: state.room.media?.url,
        clockOffset: state.clockOffset
      });
    }
    return;
  }

  if (message.type === "clock") {
    await persistAndBroadcast();
    return;
  }

  if (message.type === "presence") {
    state.participants = message.participants ?? [];
    if (state.room) {
      state.room = {
        ...state.room,
        hostPresent: message.hostPresent,
        controlMode: message.controlMode
      };
    }
    await persistAndBroadcast();
    return;
  }

  if (message.type === "room") {
    state.room = message.room;
    await persistAndBroadcast();
    return;
  }

  if (message.type === "playback") {
    if (state.room) {
      state.room = {
        ...state.room,
        playback: message.playback,
        revision: message.revision
      };
    }
    await sendToBoundTab({
      type: "SINI_APPLY_PLAYBACK",
      playback: message.playback,
      mediaUrl: state.room?.media?.url,
      clockOffset: state.clockOffset
    });
    await persistAndBroadcast();
    return;
  }

  if (message.type === "chat") {
    state.messages = [...state.messages, message.message].slice(-80);
    await persistAndBroadcast({ type: "chat", message: message.message });
    return;
  }

  if (message.type === "reaction") {
    await sendToBoundTab({
      type: "SINI_SHOW_REACTION",
      emoji: message.emoji
    });
    await persistAndBroadcast({ type: "reaction", ...message });
    return;
  }

  if (message.type === "countdown") {
    await sendToBoundTab({
      type: "SINI_SHOW_COUNTDOWN",
      targetAt: message.targetAt,
      startedBy: message.startedBy,
      clockOffset: state.clockOffset
    });
    await persistAndBroadcast({ type: "countdown", ...message });
    return;
  }

  if (message.type === "typing") {
    state.typing = message.active
      ? [
          ...state.typing.filter(({ memberId }) => memberId !== message.memberId),
          { memberId: message.memberId, name: message.name }
        ]
      : state.typing.filter(({ memberId }) => memberId !== message.memberId);
    await persistAndBroadcast();
    return;
  }

  if (message.type === "error") {
    state.error = message.message;
    if (message.code === "host_only" && state.room?.playback) {
      await sendToBoundTab({
        type: "SINI_APPLY_PLAYBACK",
        playback: state.room.playback,
        mediaUrl: state.room.media?.url,
        clockOffset: state.clockOffset
      });
    }
    await persistAndBroadcast();
    return;
  }

  if (message.type === "room_ended") {
    await leaveRoom(
      "This watch party has ended. Ask the host to create and share a new room."
    );
  }
}

async function connectRoom() {
  await hydrate();
  const profile = await loadProfile();
  if (!profile.activeRoom) {
    return;
  }

  if (
    socket &&
    socketRoomCode === profile.activeRoom.code &&
    [WebSocket.OPEN, WebSocket.CONNECTING].includes(socket.readyState)
  ) {
    return;
  }

  if (socket) {
    const previousSocket = socket;
    socket = null;
    socketRoomCode = null;
    try {
      previousSocket.close(1000, "Changed rooms");
    } catch {
      // The previous socket may already be closed.
    }
  }

  clearTimers();
  intentionallyClosing = false;
  state.connection = "connecting";
  state.error = null;
  await persistAndBroadcast();

  const currentSocket = new WebSocket(
    buildWebSocketUrl(profile.apiOrigin, profile.activeRoom.code),
    "sini-v1"
  );
  socket = currentSocket;
  socketRoomCode = profile.activeRoom.code;

  currentSocket.addEventListener("open", () => {
    if (socket !== currentSocket) {
      return;
    }
    currentSocket.send(
      JSON.stringify({
        type: "hello",
        clientId: profile.clientId,
        name: profile.displayName || "Guest",
        hostKey: profile.activeRoom.hostKey
      })
    );
    currentSocket.send(
      JSON.stringify({ type: "clock", clientSentAt: Date.now() })
    );
    pingTimer = setInterval(() => {
      if (currentSocket.readyState === WebSocket.OPEN) {
        currentSocket.send("sini:ping");
        currentSocket.send(
          JSON.stringify({ type: "clock", clientSentAt: Date.now() })
        );
      }
    }, 20_000);
  });

  currentSocket.addEventListener("message", (event) => {
    if (socket !== currentSocket || event.data === "sini:pong") {
      return;
    }
    try {
      void handleServerMessage(JSON.parse(event.data));
    } catch (error) {
      console.error("Sini received an unreadable room message.", error);
    }
  });

  currentSocket.addEventListener("close", (event) => {
    if (socket !== currentSocket) {
      return;
    }
    socket = null;
    socketRoomCode = null;
    clearTimers();
    if (event.code === 4004) {
      void leaveRoom(
        "This watch party has ended. Ask the host to create and share a new room."
      );
      return;
    }
    if (!intentionallyClosing) {
      state.connection = "reconnecting";
      void persistAndBroadcast();
      void scheduleReconnect();
    }
  });

  currentSocket.addEventListener("error", () => {
    if (socket === currentSocket) {
      state.error =
        "The room connection was interrupted. Sini is reconnecting automatically.";
      void persistAndBroadcast();
    }
  });
}

async function currentTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab ?? null;
}

async function mediaForTab(tab) {
  if (!tab?.id || !platformForUrl(tab.url)) {
    throw new Error(
      "Open a video on YouTube, Netflix, Disney+, Prime Video, Hulu, or Max before starting a party."
    );
  }

  try {
    const result = await chrome.tabs.sendMessage(tab.id, {
      type: "SINI_MEDIA_INFO"
    });
    if (result?.media) {
      return result.media;
    }
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["lib/core-runtime.js", "content.js"]
    });
  }

  await new Promise((resolve) => setTimeout(resolve, 120));
  const result = await chrome.tabs.sendMessage(tab.id, {
    type: "SINI_MEDIA_INFO"
  });
  if (!result?.media) {
    throw new Error(
      "Sini found the streaming site but not its video player. Start the video, then try again."
    );
  }
  return result.media;
}

async function createRoom(displayName) {
  const name = sanitizeDisplayName(displayName);
  if (!name) {
    throw new Error("Enter a display name so friends know who joined.");
  }

  const tab = await currentTab();
  const media = await mediaForTab(tab);
  const profile = await loadProfile();
  const response = await fetch(`${profile.apiOrigin}/api/sini/rooms`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      media: {
        url: media.url,
        title: media.title,
        platform: media.platform
      }
    })
  });
  const result = await response.json();
  if (!response.ok) {
    throw new Error(result.error ?? "Sini could not create that room.");
  }

  await saveProfile({
    ...profile,
    displayName: name,
    activeRoom: {
      code: result.code,
      hostKey: result.hostKey
    }
  });
  state = {
    ...state,
    connection: "idle",
    room: {
      code: result.code,
      media: {
        url: media.url,
        title: media.title,
        platform: media.platform
      }
    },
    self: null,
    participants: [],
    messages: [],
    boundTabId: tab.id,
    localStatus: "connecting",
    error: null
  };
  await chrome.tabs
    .sendMessage(tab.id, {
      type: "SINI_SET_ACTIVE",
      active: true,
      mediaUrl: state.room.media.url
    })
    .catch(() => {});
  await connectRoom();
  return { code: result.code };
}

async function joinRoom(roomCode, displayName = null) {
  const code = normalizeRoomCode(roomCode);
  if (!isRoomCode(code)) {
    throw new Error("Enter all 8 characters from the Sini room invitation.");
  }

  const profile = await loadProfile();
  const name =
    sanitizeDisplayName(displayName ?? profile.displayName) || "Guest";
  const response = await fetch(
    `${profile.apiOrigin}/api/sini/rooms/${code}/meta`
  );
  const result = await response.json();
  if (!response.ok) {
    throw new Error(result.error ?? "That Sini room is unavailable.");
  }

  let boundTabId = null;
  const tab = await currentTab();
  if (tab?.id && sameMedia(tab.url, result.room.media?.url)) {
    try {
      await mediaForTab(tab);
      boundTabId = tab.id;
    } catch {
      boundTabId = null;
    }
  }

  await saveProfile({
    ...profile,
    displayName: name,
    activeRoom: { code, hostKey: null }
  });
  state = {
    ...state,
    connection: "idle",
    room: result.room,
    self: null,
    participants: [],
    messages: [],
    boundTabId,
    localStatus: boundTabId ? "connecting" : "different-media",
    error: null
  };
  if (boundTabId) {
    await chrome.tabs
      .sendMessage(boundTabId, {
        type: "SINI_SET_ACTIVE",
        active: true,
        mediaUrl: state.room.media?.url
      })
      .catch(() => {});
  }
  await connectRoom();
  return { code };
}

async function leaveRoom(message = null) {
  if (Number.isInteger(state.boundTabId)) {
    await chrome.tabs
      .sendMessage(state.boundTabId, { type: "SINI_SET_ACTIVE", active: false })
      .catch(() => {});
  }
  intentionallyClosing = true;
  clearTimers();
  await chrome.alarms.clear(RECONNECT_ALARM);
  if (socket) {
    const closingSocket = socket;
    socket = null;
    socketRoomCode = null;
    try {
      closingSocket.close(1000, "Left room");
    } catch {
      // The socket may already be closed.
    }
  }

  const profile = await loadProfile();
  await saveProfile({ ...profile, activeRoom: null });
  state = {
    connection: "idle",
    room: null,
    self: null,
    participants: [],
    messages: [],
    typing: [],
    boundTabId: null,
    localStatus: "waiting",
    error: message,
    clockOffset: 0
  };
  await chrome.storage.session.remove(SESSION_KEY);
  await persistAndBroadcast();
}

async function bindCurrentTab(shareMedia = false) {
  const tab = await currentTab();
  const media = await mediaForTab(tab);
  if (state.room?.media?.url && !sameMedia(media.url, state.room.media.url)) {
    if (!shareMedia) {
      throw new Error(
        "This tab is showing a different title. Open the title shared by the host, then connect again."
      );
    }
    sendSocket({
      type: "media",
      media: {
        url: media.url,
        title: media.title,
        platform: media.platform
      }
    });
  }
  if (Number.isInteger(state.boundTabId) && state.boundTabId !== tab.id) {
    await chrome.tabs
      .sendMessage(state.boundTabId, { type: "SINI_SET_ACTIVE", active: false })
      .catch(() => {});
  }
  state.boundTabId = tab.id;
  state.localStatus = "connected";
  state.error = null;
  await persistAndBroadcast();
  await chrome.tabs
    .sendMessage(tab.id, {
      type: "SINI_SET_ACTIVE",
      active: true,
      mediaUrl: state.room?.media?.url
    })
    .catch(() => {});
  if (state.room?.playback) {
    await sendToBoundTab({
      type: "SINI_APPLY_PLAYBACK",
      playback: state.room.playback,
      mediaUrl: state.room.media?.url,
      clockOffset: state.clockOffset
    });
  }
}

async function handlePanelAction(action, payload = {}) {
  await hydrate();
  if (action === "create") {
    return createRoom(payload.displayName);
  }
  if (action === "join") {
    return joinRoom(payload.code, payload.displayName);
  }
  if (action === "leave") {
    await leaveRoom();
    return { ok: true };
  }
  if (action === "chat") {
    sendSocket({ type: "chat", text: payload.text });
    return { ok: true };
  }
  if (action === "reaction") {
    sendSocket({ type: "reaction", emoji: payload.emoji });
    return { ok: true };
  }
  if (action === "typing") {
    sendSocket({ type: "typing", active: payload.active === true });
    return { ok: true };
  }
  if (action === "countdown") {
    sendSocket({ type: "countdown" });
    return { ok: true };
  }
  if (action === "control-mode") {
    sendSocket({ type: "control_mode", mode: payload.mode });
    return { ok: true };
  }
  if (action === "bind-current") {
    await bindCurrentTab(false);
    return { ok: true };
  }
  if (action === "share-current") {
    await bindCurrentTab(true);
    return { ok: true };
  }
  if (action === "open-media") {
    if (!state.room?.media?.url) {
      throw new Error(
        "This room has no watch link. Ask the host to create a new party from the video page."
      );
    }
    const tab = await chrome.tabs.create({ url: state.room.media.url });
    state.boundTabId = tab.id ?? null;
    state.localStatus = "opening";
    await persistAndBroadcast();
    return { ok: true };
  }
  if (action === "dismiss-error") {
    state.error = null;
    await persistAndBroadcast();
    return { ok: true };
  }
  throw new Error("That Sini action is not available.");
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PANEL_PORT) {
    return;
  }
  panelPorts.add(port);
  void hydrate().then(async () => {
    const profile = await loadProfile();
    port.postMessage({ type: "state", state: publicState(profile) });
    if (profile.activeRoom) {
      void connectRoom();
    }
  });

  port.onMessage.addListener((message) => {
    void handlePanelAction(message.action, message.payload)
      .then((result) => {
        port.postMessage({ type: "response", id: message.id, result });
      })
      .catch((error) => {
        state.error = error.message;
        void persistAndBroadcast();
        port.postMessage({
          type: "response",
          id: message.id,
          error: error.message
        });
      });
  });
  port.onDisconnect.addListener(() => panelPorts.delete(port));
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "SINI_JOIN_LINK" && sender.tab?.id) {
    const openPanel = chrome.sidePanel.open({ tabId: sender.tab.id });
    void Promise.all([
      openPanel,
      joinRoom(message.code, message.displayName)
    ])
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message?.type === "SINI_CONTENT_READY") {
    void hydrate()
      .then(async () => {
        if (
          sender.tab?.id &&
          state.room?.media?.url &&
          message.media?.url &&
          sameMedia(message.media.url, state.room.media.url)
        ) {
          state.boundTabId = sender.tab.id;
          state.localStatus = "connected";
          await persistAndBroadcast();
          await connectRoom();
          if (state.room.playback) {
            await sendToBoundTab({
              type: "SINI_APPLY_PLAYBACK",
              playback: state.room.playback,
              mediaUrl: state.room.media?.url,
              clockOffset: state.clockOffset
            });
          }
        } else if (sender.tab?.id === state.boundTabId && state.room) {
          state.localStatus = "different-media";
          await persistAndBroadcast();
        }
        sendResponse({
          ok: true,
          active:
            sender.tab?.id === state.boundTabId &&
            Boolean(
              message.media?.url &&
                sameMedia(message.media.url, state.room?.media?.url)
            )
        });
      })
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message?.type === "SINI_LOCAL_PLAYBACK") {
    void hydrate()
      .then(async () => {
        if (
          sender.tab?.id !== state.boundTabId ||
          !state.room ||
          !message.media?.url ||
          !sameMedia(message.media.url, state.room.media?.url)
        ) {
          sendResponse({ accepted: false });
          return;
        }
        const canControl =
          state.self?.isHost ||
          state.room.controlMode === "everyone" ||
          state.room.hostPresent === false;
        const shouldPublish = shouldPublishPlayback({
          event: message.event,
          canControl,
          self: state.self,
          room: state.room,
          playback: message.playback
        });
        const directControl = isDirectPlaybackEvent(message.event);
        if (
          message.playback?.ad ||
          (message.playback?.buffering && !directControl)
        ) {
          const localStatus = message.playback.ad ? "ad" : "buffering";
          if (state.localStatus !== localStatus) {
            state.localStatus = localStatus;
            await persistAndBroadcast();
          }
          sendResponse({ accepted: false, held: true });
          return;
        }
        if (shouldPublish) {
          sendSocket({
            type: "playback",
            event: message.event,
            playback: shareablePlayback(message.playback)
          });
        } else if (state.room.playback) {
          await sendToBoundTab({
            type: "SINI_APPLY_PLAYBACK",
            playback: state.room.playback,
            mediaUrl: state.room.media?.url,
            clockOffset: state.clockOffset
          });
        }
        sendResponse({ accepted: shouldPublish });
      })
      .catch((error) => sendResponse({ accepted: false, error: error.message }));
    return true;
  }

  if (message?.type === "SINI_LOCAL_STATUS") {
    void hydrate()
      .then(async () => {
        if (
          sender.tab?.id !== state.boundTabId ||
          !state.room ||
          !sameMedia(message.mediaUrl, state.room.media?.url)
        ) {
          sendResponse({ ok: false });
          return;
        }
        state.localStatus = message.status ?? "waiting";
        if (message.clearError === true) {
          state.error = null;
        }
        if (message.message) {
          state.error = message.message;
        }
        await persistAndBroadcast();
        sendResponse({ ok: true });
      })
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === RECONNECT_ALARM) {
    void connectRoom();
  }
});

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});

void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
