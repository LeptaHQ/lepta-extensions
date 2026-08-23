import assert from "node:assert/strict";

const origin = process.env.SINI_API_ORIGIN ?? "http://127.0.0.1:8787";
const socketOrigin = origin.replace(/^http/, "ws");

class RoomClient {
  constructor(name) {
    this.name = name;
    this.messages = [];
    this.waiters = [];
    this.socket = null;
  }

  async connect(code, hostKey = null) {
    this.socket = new WebSocket(
      `${socketOrigin}/api/sini/rooms/${code}/connect`,
      "sini-v1"
    );
    this.socket.addEventListener("message", ({ data }) => {
      if (data === "sini:pong") {
        return;
      }
      const message = JSON.parse(data);
      this.messages.push(message);
      for (const waiter of [...this.waiters]) {
        if (waiter.predicate(message)) {
          clearTimeout(waiter.timer);
          this.waiters.splice(this.waiters.indexOf(waiter), 1);
          waiter.resolve(message);
        }
      }
    });
    await new Promise((resolve, reject) => {
      this.socket.addEventListener("open", resolve, { once: true });
      this.socket.addEventListener("error", reject, { once: true });
    });
    this.send({
      type: "hello",
      clientId: `smoke-${this.name.toLowerCase()}-1234`,
      name: this.name,
      hostKey
    });
    return this.waitFor((message) => message.type === "snapshot");
  }

  send(message) {
    this.socket.send(JSON.stringify(message));
  }

  waitFor(predicate, timeout = 3_000) {
    const existing = this.messages.find(predicate);
    if (existing) {
      return Promise.resolve(existing);
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        predicate,
        resolve,
        timer: setTimeout(() => {
          this.waiters.splice(this.waiters.indexOf(waiter), 1);
          reject(new Error(`${this.name} timed out waiting for a room message.`));
        }, timeout)
      };
      this.waiters.push(waiter);
    });
  }

  close() {
    this.socket?.close(1000, "Smoke complete");
  }
}

const response = await fetch(`${origin}/api/sini/rooms`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    media: {
      url: "https://www.youtube.com/watch?v=sini-smoke",
      title: "Sini Smoke Night"
    }
  })
});
const created = await response.json();
assert.equal(response.status, 201, JSON.stringify(created));
assert.match(created.code, /^[A-HJ-NP-Z2-9]{8}$/);
assert.equal(typeof created.hostKey, "string");

const host = new RoomClient("Maya");
const guest = new RoomClient("Leo");
const hostSnapshot = await host.connect(created.code, created.hostKey);
assert.equal(hostSnapshot.self.isHost, true);
const guestSnapshot = await guest.connect(created.code);
assert.equal(guestSnapshot.self.isHost, false);
await host.waitFor(
  (message) => message.type === "presence" && message.participants.length === 2
);

guest.send({
  type: "playback",
  event: "play",
  playback: {
    position: 90,
    paused: false,
    rate: 1,
    buffering: false,
    ad: false
  }
});
await guest.waitFor(
  (message) => message.type === "error" && message.code === "host_only"
);

host.send({
  type: "playback",
  event: "play",
  playback: {
    position: 42,
    paused: false,
    rate: 1,
    buffering: false,
    ad: false
  }
});
const hostPlayback = await guest.waitFor(
  (message) => message.type === "playback" && message.playback.position === 42
);
assert.equal(hostPlayback.revision, 1);

guest.send({ type: "chat", text: "This is the scene!" });
const chat = await host.waitFor(
  (message) => message.type === "chat" && message.message.name === "Leo"
);
assert.equal(chat.message.text, "This is the scene!");

host.send({ type: "reaction", emoji: "🍿" });
await guest.waitFor(
  (message) => message.type === "reaction" && message.emoji === "🍿"
);

host.send({ type: "countdown" });
const countdown = await guest.waitFor((message) => message.type === "countdown");
assert.ok(countdown.targetAt > Date.now());

host.send({ type: "control_mode", mode: "everyone" });
await guest.waitFor(
  (message) =>
    message.type === "room" && message.room.controlMode === "everyone"
);
guest.send({
  type: "playback",
  event: "pause",
  playback: {
    position: 55,
    paused: true,
    rate: 1,
    buffering: false,
    ad: false
  }
});
const guestPlayback = await host.waitFor(
  (message) => message.type === "playback" && message.playback.position === 55
);
assert.equal(guestPlayback.revision, 2);

host.send({
  type: "playback",
  event: "snapshot",
  playback: {
    position: 99,
    paused: true,
    rate: 1,
    buffering: false,
    ad: false
  }
});
await new Promise((resolve) => setTimeout(resolve, 150));
const unchangedResponse = await fetch(
  `${origin}/api/sini/rooms/${created.code}/meta`
);
const unchanged = await unchangedResponse.json();
assert.equal(unchanged.room.revision, 2);
assert.equal(unchanged.room.playback.position, 55);

guest.send({
  type: "playback",
  event: "play",
  playback: {
    position: 56,
    paused: false,
    rate: 1,
    buffering: true,
    ad: true
  }
});
const sanitizedPlayback = await host.waitFor(
  (message) => message.type === "playback" && message.playback.position === 56
);
assert.equal(sanitizedPlayback.revision, 3);
assert.equal(sanitizedPlayback.playback.buffering, false);
assert.equal(sanitizedPlayback.playback.ad, false);

host.close();
await guest.waitFor(
  (message) =>
    message.type === "presence" &&
    message.hostPresent === false &&
    message.controlMode === "everyone"
);

const metaResponse = await fetch(
  `${origin}/api/sini/rooms/${created.code}/meta`
);
const meta = await metaResponse.json();
assert.equal(metaResponse.status, 200);
assert.equal(meta.room.code, created.code);
assert.equal(meta.participantCount, 1);

guest.close();
console.log(
  `Sini room ${created.code}: create, join, host enforcement, single-publisher sync, ad-state hardening, chat, reaction, countdown, and host-loss fallback passed.`
);
