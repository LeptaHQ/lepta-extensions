import assert from "node:assert/strict";
import test from "node:test";

function chromeEvent() {
  let listener = null;
  return {
    addListener(nextListener) {
      listener = nextListener;
    },
    get listener() {
      return listener;
    }
  };
}

const onMessage = chromeEvent();
const onConnect = chromeEvent();
const onInstalled = chromeEvent();
const onAlarm = chromeEvent();
const sockets = [];
const tabMessages = [];

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;

  constructor() {
    this.readyState = FakeWebSocket.CONNECTING;
    this.listeners = new Map();
    this.sent = [];
    sockets.push(this);
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? [];
    this.listeners.set(type, [...listeners, listener]);
  }

  send(value) {
    this.sent.push(value);
  }

  emit(type, event) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }

  close() {
    this.readyState = 3;
  }
}

let sessionState = {
  connection: "connected",
  room: {
    code: "ABCD2345",
    media: { url: "https://www.hulu.com/watch/example" },
    playback: { paused: false },
    controlMode: "host",
    hostPresent: true
  },
  self: { memberId: "member-host", isHost: true },
  participants: [
    { memberId: "member-host" },
    { memberId: "member-guest" }
  ],
  messages: [{ id: "message-1", text: "Still here" }],
  typing: [],
  boundTabId: 42,
  localStatus: "connected",
  error: null,
  clockOffset: 0
};

globalThis.chrome = {
  alarms: {
    clear: async () => true,
    onAlarm
  },
  runtime: {
    onConnect,
    onInstalled,
    onMessage
  },
  sidePanel: {
    setPanelBehavior: async () => {}
  },
  storage: {
    local: {
      async get() {
        return {
          siniProfile: {
            version: 1,
            clientId: "background-test-client",
            displayName: "Maya",
            activeRoom: { code: "ABCD2345", hostKey: "host-key" },
            apiOrigin: "https://extensions.lepta.app"
          }
        };
      },
      async set() {}
    },
    session: {
      async get() {
        return { siniSession: structuredClone(sessionState) };
      },
      async set(value) {
        sessionState = structuredClone(value.siniSession);
      }
    }
  },
  tabs: {
    async sendMessage(tabId, message) {
      tabMessages.push({ tabId, message });
      if (message.type === "SINI_MEDIA_INFO") {
        return {
          media: {
            playback: {
              position: 17,
              paused: false,
              rate: 1,
              buffering: true,
              ad: true
            }
          }
        };
      }
      return { ok: true };
    }
  }
};
globalThis.WebSocket = FakeWebSocket;

await import(`../background.js?background-test=${Date.now()}`);

function sendFromTab(message, tabId) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("Background response timed out.")),
      1_000
    );
    const keepChannelOpen = onMessage.listener(
      message,
      { tab: { id: tabId } },
      (response) => {
        clearTimeout(timeout);
        resolve(response);
      }
    );
    assert.equal(keepChannelOpen, true);
  });
}

test("hydrates before applying status and ignores unrelated tabs", async () => {
  const blocked = await sendFromTab(
    {
      type: "SINI_LOCAL_STATUS",
      status: "play-blocked",
      mediaUrl: "https://www.hulu.com/watch/example",
      message: "Press Play once."
    },
    42
  );
  assert.deepEqual(blocked, { ok: true });
  assert.equal(sessionState.room.code, "ABCD2345");
  assert.equal(sessionState.boundTabId, 42);
  assert.equal(sessionState.participants.length, 2);
  assert.equal(sessionState.messages.length, 1);
  assert.equal(sessionState.localStatus, "play-blocked");
  assert.equal(sessionState.error, "Press Play once.");

  const beforeUnrelatedStatus = structuredClone(sessionState);
  const unrelated = await sendFromTab(
    {
      type: "SINI_LOCAL_STATUS",
      status: "connected",
      mediaUrl: "https://www.hulu.com/watch/example",
      clearError: true
    },
    99
  );
  assert.deepEqual(unrelated, { ok: false });
  assert.deepEqual(sessionState, beforeUnrelatedStatus);

  const wrongMedia = await sendFromTab(
    {
      type: "SINI_LOCAL_STATUS",
      status: "connected",
      mediaUrl: "https://www.hulu.com/watch/different",
      clearError: true
    },
    42
  );
  assert.deepEqual(wrongMedia, { ok: false });
  assert.deepEqual(sessionState, beforeUnrelatedStatus);

  const wrongPlayback = await sendFromTab(
    {
      type: "SINI_LOCAL_PLAYBACK",
      event: "play",
      media: { url: "https://www.hulu.com/watch/different" },
      playback: { paused: false, position: 20, rate: 1 }
    },
    42
  );
  assert.deepEqual(wrongPlayback, { accepted: false });
  assert.deepEqual(sessionState, beforeUnrelatedStatus);

  const navigatedAway = await sendFromTab(
    {
      type: "SINI_CONTENT_READY",
      media: { url: "https://www.hulu.com/watch/different" }
    },
    42
  );
  assert.deepEqual(navigatedAway, { ok: true, active: false });
  assert.equal(sessionState.localStatus, "different-media");
  assert.equal(sessionState.room.code, "ABCD2345");

  const recovered = await sendFromTab(
    {
      type: "SINI_LOCAL_STATUS",
      status: "connected",
      mediaUrl: "https://www.hulu.com/watch/example",
      clearError: true
    },
    42
  );
  assert.deepEqual(recovered, { ok: true });
  assert.equal(sessionState.room.code, "ABCD2345");
  assert.equal(sessionState.localStatus, "connected");
  assert.equal(sessionState.error, null);
});

test("publishes a normalized initial host snapshot", async () => {
  const ready = await sendFromTab(
    {
      type: "SINI_CONTENT_READY",
      media: { url: "https://www.hulu.com/watch/example" }
    },
    42
  );
  assert.equal(ready.active, true);

  const socket = sockets.at(-1);
  assert.ok(socket);
  socket.readyState = FakeWebSocket.OPEN;
  socket.emit("message", {
    data: JSON.stringify({
      type: "snapshot",
      self: { memberId: "member-host", isHost: true },
      room: {
        code: "ABCD2345",
        media: { url: "https://www.hulu.com/watch/example" },
        playback: null,
        controlMode: "host",
        hostPresent: true,
        revision: 0
      },
      participants: [{ memberId: "member-host" }],
      messages: []
    })
  });

  for (let index = 0; index < 10; index += 1) {
    if (socket.sent.some((value) => JSON.parse(value).type === "playback")) {
      break;
    }
    await new Promise((resolve) => setImmediate(resolve));
  }

  const playback = socket.sent
    .map((value) => JSON.parse(value))
    .find((message) => message.type === "playback");
  assert.deepEqual(playback, {
    type: "playback",
    event: "snapshot",
    playback: {
      position: 17,
      paused: false,
      rate: 1,
      buffering: false,
      ad: false
    }
  });
  assert.ok(
    tabMessages.some(
      ({ message }) =>
        message.type === "SINI_SET_ACTIVE" &&
        message.mediaUrl === "https://www.hulu.com/watch/example"
    )
  );
});
