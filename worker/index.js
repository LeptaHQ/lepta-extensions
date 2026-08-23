import { DurableObject } from "cloudflare:workers";
import {
  EMPTY_ROOM_GRACE_MS,
  MAX_CHAT_MESSAGES,
  MAX_MESSAGE_BYTES,
  MAX_PARTICIPANTS,
  ROOM_LIFETIME_MS,
  cleanText,
  consumeRateLimit,
  createRateLimiter,
  createRoomCode,
  isRoomCode,
  normalizeRoomCode,
  parseClientMessage,
  publicRoom,
  sanitizeChatMessage,
  sanitizeClientId,
  sanitizeDisplayName,
  sanitizeMedia,
  sanitizePlayback
} from "./lib/protocol.js";

const ROOM_PROTOCOL = "sini-v1";
const PASSIVE_PLAYBACK_EVENTS = new Set([
  "snapshot",
  "buffering-ended",
  "ad-started",
  "ad-ended",
  "countdown-start"
]);
const ROOM_COLORS = Object.freeze([
  "#ef4444",
  "#8d7cff",
  "#5ee6c4",
  "#ffbe5c",
  "#72b7ff",
  "#22d3ee"
]);

function json(value, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders
    }
  });
}

async function readJson(request, maximumBytes = 4_096) {
  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (declaredLength > maximumBytes) {
    throw new Error("Request body is too large.");
  }

  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > maximumBytes) {
    throw new Error("Request body is too large.");
  }

  return text ? JSON.parse(text) : {};
}

function roomStub(env, code) {
  return env.SINI_ROOMS.get(env.SINI_ROOMS.idFromName(code));
}

function websocketProtocolAccepted(request) {
  return String(request.headers.get("sec-websocket-protocol") ?? "")
    .split(",")
    .map((value) => value.trim())
    .includes(ROOM_PROTOCOL);
}

function randomSecret(bytes = 24) {
  const value = crypto.getRandomValues(new Uint8Array(bytes));
  let binary = "";
  for (const byte of value) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
}

async function secretHash(secret) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(String(secret ?? ""))
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function roomPath(pathname) {
  const match = pathname.match(/^\/api\/sini\/rooms\/([A-Za-z0-9-]+)\/(meta|connect)$/);
  if (!match) {
    return null;
  }
  return { code: normalizeRoomCode(match[1]), action: match[2] };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/sini/health" && request.method === "GET") {
      return json({ ok: true, service: "sini", protocol: 1 });
    }

    if (url.pathname === "/api/store-config" && request.method === "GET") {
      return json({
        publicDomain: "extensions.lepta.app",
        extensions: {
          "touch-grass": {
            localPath: null,
            chromeWebStoreUrl: env.TOUCH_GRASS_STORE_URL ?? null,
            downloadUrl: "/downloads/touch-grass.zip"
          },
          sini: {
            localPath: null,
            chromeWebStoreUrl: env.SINI_STORE_URL ?? null,
            downloadUrl: "/downloads/sini.zip"
          }
        }
      });
    }

    if (url.pathname === "/api/sini/rooms" && request.method === "POST") {
      let input;
      try {
        input = await readJson(request);
      } catch (error) {
        return json({ error: error.message }, 400);
      }

      const media = sanitizeMedia(
        input.media,
        env.SINI_ALLOW_LOCALHOST === "true"
      );
      if (!media) {
        return json(
          {
            error:
              "Open a video on YouTube, Netflix, Disney+, Prime Video, Hulu, or Max before starting a party."
          },
          400
        );
      }

      for (let attempt = 0; attempt < 5; attempt += 1) {
        const code = createRoomCode();
        const hostKey = randomSecret();
        const response = await roomStub(env, code).fetch(
          new Request("https://room.internal/initialize", {
            method: "POST",
            body: JSON.stringify({
              code,
              hostKeyHash: await secretHash(hostKey),
              media
            })
          })
        );

        if (response.status === 409) {
          continue;
        }
        if (!response.ok) {
          return json({ error: "Sini could not create that room." }, 500);
        }

        return json(
          {
            code,
            hostKey,
            expiresAt: Date.now() + ROOM_LIFETIME_MS,
            shareUrl: `${url.origin}/join.html?room=${code}`
          },
          201
        );
      }

      return json({ error: "Sini could not reserve a room code. Try again." }, 503);
    }

    const match = roomPath(url.pathname);
    if (match && isRoomCode(match.code)) {
      if (match.action === "meta" && request.method === "GET") {
        return roomStub(env, match.code).fetch(
          new Request("https://room.internal/meta")
        );
      }

      if (
        match.action === "connect" &&
        request.method === "GET" &&
        request.headers.get("upgrade")?.toLowerCase() === "websocket"
      ) {
        if (!websocketProtocolAccepted(request)) {
          return json({ error: `WebSocket protocol ${ROOM_PROTOCOL} is required.` }, 426);
        }
        return roomStub(env, match.code).fetch(request);
      }
    }

    if (url.pathname.startsWith("/api/")) {
      return json({ error: "Not found." }, 404);
    }

    return env.ASSETS.fetch(request);
  }
};

export class SiniRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    this.rateLimits = new Map();
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("sini:ping", "sini:pong")
    );
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/initialize" && request.method === "POST") {
      const existing = await this.ctx.storage.get("room");
      if (existing && existing.expiresAt > Date.now()) {
        return json({ error: "Room code already exists." }, 409);
      }

      const input = await readJson(request);
      const media = sanitizeMedia(
        input.media,
        this.env.SINI_ALLOW_LOCALHOST === "true"
      );
      if (!isRoomCode(input.code) || !media || !/^[a-f0-9]{64}$/.test(input.hostKeyHash)) {
        return json({ error: "Invalid room initialization." }, 400);
      }

      const now = Date.now();
      const room = {
        code: input.code,
        hostKeyHash: input.hostKeyHash,
        createdAt: now,
        expiresAt: now + ROOM_LIFETIME_MS,
        emptyExpiresAt: null,
        controlMode: "host",
        media,
        playback: {
          position: 0,
          paused: true,
          rate: 1,
          buffering: false,
          ad: false,
          serverTime: now,
          memberId: null
        },
        revision: 0,
        messages: []
      };

      await this.ctx.storage.put("room", room);
      await this.ctx.storage.setAlarm(room.expiresAt);
      return json({ ok: true }, 201);
    }

    const room = await this.ctx.storage.get("room");
    if (!room || room.expiresAt <= Date.now()) {
      return json(
        {
          error:
            "This watch party has ended. Ask the host to create and share a new room."
        },
        404
      );
    }

    if (url.pathname.endsWith("/meta")) {
      return json({
        room: publicRoom(room, this.hostPresent()),
        participantCount: this.participants().length
      });
    }

    if (!url.pathname.endsWith("/connect")) {
      return json({ error: "Not found." }, 404);
    }

    if (this.ctx.getWebSockets().length >= MAX_PARTICIPANTS + 2) {
      return json(
        { error: "This watch party is full. A room can hold up to 30 people." },
        409
      );
    }

    room.emptyExpiresAt = null;
    await this.ctx.storage.put("room", room);
    await this.ctx.storage.setAlarm(room.expiresAt);

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({
      joined: false,
      acceptedAt: Date.now()
    });
    this.send(server, {
      type: "hello_required",
      protocol: 1,
      serverTime: Date.now()
    });

    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: {
        "Sec-WebSocket-Protocol": ROOM_PROTOCOL
      }
    });
  }

  attachment(socket) {
    try {
      return socket.deserializeAttachment() ?? { joined: false };
    } catch {
      return { joined: false };
    }
  }

  joinedSockets(except = null) {
    return this.ctx
      .getWebSockets()
      .filter((socket) => socket !== except && this.attachment(socket).joined);
  }

  hostPresent(except = null) {
    return this.joinedSockets(except).some(
      (socket) => this.attachment(socket).isHost === true
    );
  }

  participants(except = null) {
    return this.joinedSockets(except)
      .map((socket) => this.attachment(socket))
      .map(({ memberId, name, color, isHost }) => ({
        memberId,
        name,
        color,
        isHost
      }))
      .sort((left, right) => {
        if (left.isHost !== right.isHost) {
          return left.isHost ? -1 : 1;
        }
        return left.name.localeCompare(right.name);
      });
  }

  send(socket, value) {
    try {
      socket.send(JSON.stringify(value));
    } catch {
      // A close racing a broadcast is expected; the close handler updates presence.
    }
  }

  broadcast(value, except = null) {
    const payload = JSON.stringify(value);
    for (const socket of this.joinedSockets(except)) {
      try {
        socket.send(payload);
      } catch {
        // A close racing a broadcast is expected; the close handler updates presence.
      }
    }
  }

  sendError(socket, message, code = "invalid_request") {
    this.send(socket, { type: "error", code, message });
  }

  limiterFor(memberId) {
    if (!this.rateLimits.has(memberId)) {
      this.rateLimits.set(memberId, createRateLimiter());
    }
    return this.rateLimits.get(memberId);
  }

  allowed(attachment, category, limit) {
    return consumeRateLimit(
      this.limiterFor(attachment.memberId),
      category,
      limit
    );
  }

  canControl(room, attachment) {
    return (
      attachment.isHost ||
      room.controlMode === "everyone" ||
      !this.hostPresent()
    );
  }

  async webSocketMessage(socket, rawMessage) {
    if (
      typeof rawMessage !== "string" ||
      new TextEncoder().encode(rawMessage).byteLength > MAX_MESSAGE_BYTES
    ) {
      socket.close(1009, "Message too large");
      return;
    }

    const message = parseClientMessage(rawMessage);
    if (!message) {
      this.sendError(socket, "Sini could not read that message.");
      return;
    }

    const room = await this.ctx.storage.get("room");
    if (!room || room.expiresAt <= Date.now()) {
      socket.close(4004, "Room ended");
      return;
    }

    const attachment = this.attachment(socket);
    if (!attachment.joined) {
      await this.join(socket, room, message);
      return;
    }

    if (message.type === "clock") {
      const clientSentAt = Number(message.clientSentAt);
      if (Number.isFinite(clientSentAt)) {
        this.send(socket, {
          type: "clock",
          clientSentAt,
          serverTime: Date.now()
        });
      }
      return;
    }

    if (message.type === "playback") {
      if (!this.allowed(attachment, "playback", 30)) {
        this.sendError(
          socket,
          "Playback controls are being used too quickly. Wait a moment and try again.",
          "rate_limited"
        );
        return;
      }
      if (!this.canControl(room, attachment)) {
        this.sendError(
          socket,
          "Only the host can play, pause, or seek in this room.",
          "host_only"
        );
        this.send(socket, {
          type: "playback",
          playback: room.playback,
          revision: room.revision,
          serverTime: Date.now()
        });
        return;
      }

      const playback = sanitizePlayback(message.playback);
      if (!playback) {
        this.sendError(socket, "That playback update is invalid.");
        return;
      }
      const playbackEvent = cleanText(message.event, 32);
      if (
        PASSIVE_PLAYBACK_EVENTS.has(playbackEvent) &&
        room.playback.memberId &&
        room.playback.memberId !== attachment.memberId
      ) {
        this.send(socket, {
          type: "playback",
          playback: room.playback,
          revision: room.revision,
          serverTime: Date.now()
        });
        return;
      }

      const now = Date.now();
      room.revision += 1;
      room.playback = {
        ...playback,
        buffering: false,
        ad: false,
        serverTime: now,
        memberId: attachment.memberId
      };
      await this.ctx.storage.put("room", room);
      this.broadcast({
        type: "playback",
        playback: room.playback,
        revision: room.revision,
        serverTime: now
      });
      return;
    }

    if (message.type === "chat") {
      if (!this.allowed(attachment, "chat", 8)) {
        this.sendError(
          socket,
          "Messages are being sent too quickly. Wait a moment and try again.",
          "rate_limited"
        );
        return;
      }

      const text = sanitizeChatMessage(message.text);
      if (!text) {
        return;
      }

      const chat = {
        id: crypto.randomUUID(),
        memberId: attachment.memberId,
        name: attachment.name,
        color: attachment.color,
        text,
        sentAt: Date.now()
      };
      room.messages = [...room.messages, chat].slice(-MAX_CHAT_MESSAGES);
      await this.ctx.storage.put("room", room);
      this.broadcast({ type: "chat", message: chat });
      return;
    }

    if (message.type === "reaction") {
      if (!this.allowed(attachment, "reaction", 12)) {
        return;
      }
      const emoji = ["\u2764\ufe0f", "\ud83d\ude02", "\ud83d\ude2e", "\ud83c\udf7f", "\ud83d\udc4f", "\ud83d\udd25"].includes(
        message.emoji
      )
        ? message.emoji
        : null;
      if (emoji) {
        this.broadcast({
          type: "reaction",
          emoji,
          memberId: attachment.memberId,
          name: attachment.name,
          sentAt: Date.now()
        });
      }
      return;
    }

    if (message.type === "typing") {
      if (!this.allowed(attachment, "typing", 12)) {
        return;
      }
      this.broadcast(
        {
          type: "typing",
          memberId: attachment.memberId,
          name: attachment.name,
          active: message.active === true
        },
        socket
      );
      return;
    }

    if (message.type === "countdown") {
      if (!this.allowed(attachment, "countdown", 3)) {
        return;
      }
      if (!this.canControl(room, attachment)) {
        this.sendError(
          socket,
          "Only the host can start a countdown in this room.",
          "host_only"
        );
        return;
      }
      const targetAt = Date.now() + 4_000;
      this.broadcast({
        type: "countdown",
        targetAt,
        startedBy: attachment.name,
        serverTime: Date.now()
      });
      return;
    }

    if (message.type === "control_mode") {
      if (!attachment.isHost) {
        this.sendError(
          socket,
          "Only the host can change who controls playback.",
          "host_only"
        );
        return;
      }
      const controlMode = message.mode === "everyone" ? "everyone" : "host";
      room.controlMode = controlMode;
      await this.ctx.storage.put("room", room);
      this.broadcast({
        type: "room",
        room: publicRoom(room, this.hostPresent()),
        serverTime: Date.now()
      });
      return;
    }

    if (message.type === "media") {
      if (!this.canControl(room, attachment)) {
        this.sendError(
          socket,
          "Only the host can change the shared watch link.",
          "host_only"
        );
        return;
      }
      const media = sanitizeMedia(
        message.media,
        this.env.SINI_ALLOW_LOCALHOST === "true"
      );
      if (!media) {
        this.sendError(
          socket,
          "That watch link is not supported. Use YouTube, Netflix, Disney+, Prime Video, Hulu, or Max."
        );
        return;
      }
      room.media = media;
      room.revision += 1;
      room.playback = {
        position: 0,
        paused: true,
        rate: 1,
        buffering: false,
        ad: false,
        serverTime: Date.now(),
        memberId: attachment.memberId
      };
      await this.ctx.storage.put("room", room);
      this.broadcast({
        type: "room",
        room: publicRoom(room, this.hostPresent()),
        serverTime: Date.now()
      });
      return;
    }

    this.sendError(socket, "That Sini action is not supported.");
  }

  async join(socket, room, message) {
    if (message.type !== "hello") {
      socket.close(4000, "Hello required");
      return;
    }

    const clientId = sanitizeClientId(message.clientId);
    if (!clientId) {
      socket.close(4000, "Invalid client");
      return;
    }

    const sockets = this.joinedSockets(socket);
    if (sockets.length >= MAX_PARTICIPANTS) {
      socket.close(4003, "Room full");
      return;
    }

    for (const existing of sockets) {
      if (this.attachment(existing).clientId === clientId) {
        existing.close(4001, "Reconnected");
      }
    }

    const candidateHash = message.hostKey
      ? await secretHash(String(message.hostKey))
      : "";
    const isHost =
      candidateHash.length === room.hostKeyHash.length &&
      candidateHash === room.hostKeyHash;
    const memberId = crypto.randomUUID();
    const attachment = {
      joined: true,
      memberId,
      clientId,
      name: sanitizeDisplayName(message.name),
      color: ROOM_COLORS[
        [...clientId].reduce((total, character) => total + character.charCodeAt(0), 0) %
          ROOM_COLORS.length
      ],
      isHost
    };
    socket.serializeAttachment(attachment);

    const hostPresent = this.hostPresent();
    this.send(socket, {
      type: "snapshot",
      self: {
        memberId,
        isHost,
        name: attachment.name,
        color: attachment.color
      },
      room: publicRoom(room, hostPresent),
      participants: this.participants(),
      messages: room.messages,
      serverTime: Date.now()
    });
    this.broadcast({
      type: "presence",
      participants: this.participants(),
      hostPresent,
      controlMode: hostPresent ? room.controlMode : "everyone",
      serverTime: Date.now()
    });
  }

  async handleDisconnect(socket) {
    const attachment = this.attachment(socket);
    if (attachment.memberId) {
      this.rateLimits.delete(attachment.memberId);
    }

    const room = await this.ctx.storage.get("room");
    if (!room) {
      return;
    }

    const hostPresent = this.hostPresent(socket);
    this.broadcast({
      type: "presence",
      participants: this.participants(socket),
      hostPresent,
      controlMode: hostPresent ? room.controlMode : "everyone",
      serverTime: Date.now()
    });

    if (this.joinedSockets(socket).length === 0) {
      room.emptyExpiresAt = Date.now() + EMPTY_ROOM_GRACE_MS;
      await this.ctx.storage.put("room", room);
      await this.ctx.storage.setAlarm(
        Math.min(room.emptyExpiresAt, room.expiresAt)
      );
    }
  }

  async webSocketClose(socket, code, reason) {
    await this.handleDisconnect(socket);
    try {
      socket.close(code, reason);
    } catch {
      // The client may have already completed the closing handshake.
    }
  }

  async webSocketError(socket) {
    await this.handleDisconnect(socket);
    try {
      socket.close(1011, "Connection error");
    } catch {
      // The socket may already be closed.
    }
  }

  async alarm() {
    const room = await this.ctx.storage.get("room");
    if (!room) {
      return;
    }

    const now = Date.now();
    const isEmpty = this.joinedSockets().length === 0;
    const shouldExpire =
      room.expiresAt <= now ||
      (isEmpty && room.emptyExpiresAt && room.emptyExpiresAt <= now);

    if (shouldExpire) {
      this.broadcast({ type: "room_ended", serverTime: now });
      for (const socket of this.ctx.getWebSockets()) {
        try {
          socket.close(4004, "Room ended");
        } catch {
          // Continue closing the remaining sockets.
        }
      }
      await this.ctx.storage.deleteAll();
      return;
    }

    const nextAlarm =
      isEmpty && room.emptyExpiresAt
        ? Math.min(room.emptyExpiresAt, room.expiresAt)
        : room.expiresAt;
    await this.ctx.storage.setAlarm(nextAlarm);
  }
}
