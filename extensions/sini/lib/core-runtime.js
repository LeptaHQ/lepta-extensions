(function initializeSiniCore(globalScope) {
  if (globalScope.SiniCore) {
    return;
  }

  const ROOM_CODE_LENGTH = 8;
  const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const PRODUCTION_API_ORIGIN = "https://extensions.lepta.app";
  const PLATFORM_RULES = Object.freeze([
    {
      id: "fixture",
      name: "Sini Test Player",
      hosts: ["127.0.0.1", "localhost"],
      isWatchPath(url) {
        return (
          url.pathname.endsWith("/sini-player.html") &&
          url.searchParams.get("siniFixture") === "1"
        );
      },
      mediaId(url) {
        return url.searchParams.get("id") ?? "demo";
      }
    },
    {
      id: "youtube",
      name: "YouTube",
      hosts: ["youtube.com", "youtu.be"],
      isWatchPath(url) {
        return (
          url.hostname === "youtu.be" ||
          (url.pathname === "/watch" && Boolean(url.searchParams.get("v"))) ||
          url.pathname.startsWith("/shorts/")
        );
      },
      mediaId(url) {
        if (url.hostname === "youtu.be") {
          return url.pathname.split("/").filter(Boolean)[0] ?? "";
        }
        if (url.pathname.startsWith("/shorts/")) {
          return url.pathname.split("/")[2] ?? "";
        }
        return url.searchParams.get("v") ?? "";
      }
    },
    {
      id: "netflix",
      name: "Netflix",
      hosts: ["netflix.com"],
      isWatchPath(url) {
        return /^\/watch\/[^/]+/.test(url.pathname);
      },
      mediaId(url) {
        return url.pathname.match(/^\/watch\/([^/]+)/)?.[1] ?? "";
      }
    },
    {
      id: "disney",
      name: "Disney+",
      hosts: ["disneyplus.com"],
      isWatchPath(url) {
        return /^\/(?:play|video)\/[^/]+/.test(url.pathname);
      },
      mediaId(url) {
        return url.pathname.match(/^\/(?:play|video)\/([^/]+)/)?.[1] ?? "";
      }
    },
    {
      id: "prime",
      name: "Prime Video",
      hosts: [
        "primevideo.com",
        "amazon.com",
        "amazon.ca",
        "amazon.co.uk",
        "amazon.com.au",
        "amazon.de",
        "amazon.es",
        "amazon.fr",
        "amazon.in",
        "amazon.it",
        "amazon.co.jp",
        "amazon.com.br",
        "amazon.com.mx"
      ],
      isWatchPath(url) {
        return (
          /^\/(?:detail|region\/[^/]+\/detail)\/[^/]+/.test(url.pathname) ||
          /^\/gp\/video\/(?:detail|watch)\/[^/]+/.test(url.pathname)
        );
      },
      mediaId(url) {
        const parts = url.pathname.split("/").filter(Boolean);
        const detailIndex = parts.indexOf("detail");
        const watchIndex = parts.indexOf("watch");
        const mediaIndex = detailIndex >= 0 ? detailIndex : watchIndex;
        return mediaIndex >= 0 ? parts[mediaIndex + 1] ?? "" : "";
      }
    },
    {
      id: "hulu",
      name: "Hulu",
      hosts: ["hulu.com"],
      isWatchPath(url) {
        return /^\/watch\/[^/]+/.test(url.pathname);
      },
      mediaId(url) {
        return url.pathname.match(/^\/watch\/([^/]+)/)?.[1] ?? "";
      }
    },
    {
      id: "max",
      name: "Max / HBO",
      hosts: ["max.com", "hbomax.com"],
      isWatchPath(url) {
        return (
          /\/video\/watch\/[^/]+/.test(url.pathname) ||
          /\/page\/urn:hbo:page:[^/]+/.test(url.pathname)
        );
      },
      mediaId(url) {
        return (
          url.pathname.match(/\/video\/watch\/([^/]+)/)?.[1] ??
          url.pathname.match(/\/page\/(urn:hbo:page:[^/]+)/)?.[1] ??
          ""
        );
      }
    }
  ]);

  function isHostOrSubdomain(hostname, expected) {
    return hostname === expected || hostname.endsWith(`.${expected}`);
  }

  function asUrl(value) {
    try {
      const url = new URL(String(value ?? ""));
      return ["https:", "http:"].includes(url.protocol) ? url : null;
    } catch {
      return null;
    }
  }

  function platformForUrl(value, requireWatchPath = true) {
    const url = asUrl(value);
    if (!url) {
      return null;
    }

    const rule =
      PLATFORM_RULES.find(({ hosts }) =>
        hosts.some((host) => isHostOrSubdomain(url.hostname, host))
      ) ?? null;
    if (!rule || (requireWatchPath && !rule.isWatchPath(url))) {
      return null;
    }
    return { id: rule.id, name: rule.name };
  }

  function mediaKey(value) {
    const url = asUrl(value);
    if (!url) {
      return null;
    }

    const rule =
      PLATFORM_RULES.find(({ hosts }) =>
        hosts.some((host) => isHostOrSubdomain(url.hostname, host))
      ) ?? null;
    if (!rule || !rule.isWatchPath(url)) {
      return null;
    }
    const id = rule.mediaId(url);
    return id ? `${rule.id}:${id}` : null;
  }

  function normalizeMediaUrl(value) {
    const url = asUrl(value);
    if (!url || !mediaKey(url)) {
      return null;
    }

    url.hash = "";
    for (const name of [...url.searchParams.keys()]) {
      const lower = name.toLowerCase();
      if (
        lower.startsWith("utm_") ||
        ["si", "ref", "ref_", "tag", "source"].includes(lower)
      ) {
        url.searchParams.delete(name);
      }
    }
    return url.href;
  }

  function sameMedia(left, right) {
    const leftKey = mediaKey(left);
    return Boolean(leftKey && leftKey === mediaKey(right));
  }

  function normalizeRoomCode(value) {
    return String(value ?? "")
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "")
      .slice(0, ROOM_CODE_LENGTH);
  }

  function isRoomCode(value) {
    const code = normalizeRoomCode(value);
    return (
      code.length === ROOM_CODE_LENGTH &&
      [...code].every((character) => ROOM_CODE_ALPHABET.includes(character))
    );
  }

  function cleanText(value, maximumLength) {
    return String(value ?? "")
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, maximumLength);
  }

  function sanitizeDisplayName(value) {
    return cleanText(value, 24);
  }

  function sanitizeApiOrigin(value) {
    const url = asUrl(value);
    if (!url) {
      return PRODUCTION_API_ORIGIN;
    }

    const isProduction = url.origin === PRODUCTION_API_ORIGIN;
    const isLocal =
      url.protocol === "http:" &&
      ["127.0.0.1", "localhost"].includes(url.hostname) &&
      url.port === "8787";
    return isProduction || isLocal ? url.origin : PRODUCTION_API_ORIGIN;
  }

  function buildInviteUrl(apiOrigin, roomCode) {
    const code = normalizeRoomCode(roomCode);
    return `${sanitizeApiOrigin(apiOrigin)}/join.html?room=${encodeURIComponent(code)}`;
  }

  function buildWebSocketUrl(apiOrigin, roomCode) {
    const url = new URL(
      `/api/sini/rooms/${normalizeRoomCode(roomCode)}/connect`,
      sanitizeApiOrigin(apiOrigin)
    );
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    return url.href;
  }

  function finiteNumber(value, fallback = 0) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function expectedPosition(playback, clientNow, clockOffset = 0) {
    const position = Math.max(0, finiteNumber(playback?.position));
    if (!playback || playback.paused !== false) {
      return position;
    }

    const elapsed =
      Math.max(
        0,
        finiteNumber(clientNow) +
          finiteNumber(clockOffset) -
          finiteNumber(playback.serverTime, clientNow)
      ) / 1_000;
    return position + elapsed * finiteNumber(playback.rate, 1);
  }

  function reconcilePlayback(local, remote, clientNow, clockOffset = 0) {
    if (!local || !remote) {
      return { kind: "unavailable", commands: [] };
    }
    if (local.ad) {
      return { kind: "hold", commands: [] };
    }

    const target = expectedPosition(remote, clientNow, clockOffset);
    const commands = [];
    if (Math.abs(finiteNumber(local.rate, 1) - finiteNumber(remote.rate, 1)) > 0.01) {
      commands.push({ type: "rate", value: remote.rate });
    }
    if (Math.abs(finiteNumber(local.position) - target) > 1.25) {
      commands.push({ type: "seek", value: target });
    }
    if (Boolean(local.paused) !== Boolean(remote.paused)) {
      commands.push({ type: remote.paused ? "pause" : "play" });
    }
    return {
      kind: commands.length ? "correct" : "synced",
      target,
      drift: finiteNumber(local.position) - target,
      commands
    };
  }

  function isDirectPlaybackEvent(event) {
    return ["play", "pause", "seeking", "ratechange"].includes(event);
  }

  function shareablePlayback(playback) {
    return {
      ...playback,
      buffering: false,
      ad: false
    };
  }

  function shouldPublishPlayback({
    event,
    canControl,
    self,
    room,
    playback
  }) {
    if (!canControl || !playback || playback.ad) {
      return false;
    }

    if (isDirectPlaybackEvent(event)) {
      return true;
    }
    if (playback.buffering) {
      return false;
    }

    const currentPublisher = room?.playback?.memberId;
    return currentPublisher
      ? currentPublisher === self?.memberId
      : self?.isHost === true;
  }

  function estimateClockOffset(samples) {
    const valid = (Array.isArray(samples) ? samples : [])
      .map((sample) => {
        const sentAt = finiteNumber(sample?.sentAt, NaN);
        const receivedAt = finiteNumber(sample?.receivedAt, NaN);
        const serverTime = finiteNumber(sample?.serverTime, NaN);
        if (![sentAt, receivedAt, serverTime].every(Number.isFinite)) {
          return null;
        }
        return {
          roundTrip: Math.max(0, receivedAt - sentAt),
          offset: serverTime - (sentAt + receivedAt) / 2
        };
      })
      .filter(Boolean)
      .sort((left, right) => left.roundTrip - right.roundTrip);
    return valid[0]?.offset ?? 0;
  }

  function selectPrimaryVideo(candidates) {
    let bestIndex = -1;
    let bestScore = -Infinity;
    (Array.isArray(candidates) ? candidates : []).forEach((candidate, index) => {
      const area =
        Math.max(0, finiteNumber(candidate?.width)) *
        Math.max(0, finiteNumber(candidate?.height));
      const score =
        (candidate?.visible ? 1_000_000 : 0) +
        Math.min(area, 999_999) +
        (finiteNumber(candidate?.duration) > 60 ? 50_000 : 0) +
        (finiteNumber(candidate?.readyState) >= 2 ? 20_000 : 0) +
        (candidate?.paused === false ? 10_000 : 0) -
        (candidate?.ended ? 500_000 : 0) -
        (candidate?.adLike ? 2_000_000 : 0);
      if (score > bestScore) {
        bestScore = score;
        bestIndex = index;
      }
    });
    return bestIndex;
  }

  globalScope.SiniCore = Object.freeze({
    PRODUCTION_API_ORIGIN,
    ROOM_CODE_LENGTH,
    buildInviteUrl,
    buildWebSocketUrl,
    cleanText,
    estimateClockOffset,
    expectedPosition,
    isDirectPlaybackEvent,
    isRoomCode,
    mediaKey,
    normalizeMediaUrl,
    normalizeRoomCode,
    platformForUrl,
    reconcilePlayback,
    sameMedia,
    sanitizeApiOrigin,
    sanitizeDisplayName,
    shareablePlayback,
    shouldPublishPlayback,
    selectPrimaryVideo
  });
})(globalThis);
