(function initializeSiniContent() {
  if (globalThis.__siniContentLoaded) {
    void chrome.runtime.sendMessage({ type: "SINI_CONTENT_READY" }).catch(() => {});
    return;
  }
  globalThis.__siniContentLoaded = true;

  const core = globalThis.SiniCore;
  let currentVideo = null;
  let currentUrl = location.href;
  let buffering = false;
  let suppressUntil = 0;
  let scanScheduled = false;
  let partyActive = false;
  let overlayShadow = null;
  const videoListeners = [];

  function supportedPlatform() {
    return core.platformForUrl(location.href);
  }

  function isVisible(video) {
    const rect = video.getBoundingClientRect();
    const style = getComputedStyle(video);
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      style.display !== "none" &&
      style.visibility !== "hidden"
    );
  }

  function selectVideo() {
    const videos = [...document.querySelectorAll("video")];
    const index = core.selectPrimaryVideo(
      videos.map((video) => {
        const rect = video.getBoundingClientRect();
        return {
          visible: isVisible(video),
          width: rect.width,
          height: rect.height,
          duration: video.duration,
          readyState: video.readyState
        };
      })
    );
    return index >= 0 ? videos[index] : null;
  }

  function detectAd() {
    const platform = supportedPlatform()?.id;
    if (platform === "youtube") {
      return Boolean(
        document.querySelector(
          ".ad-showing, .ytp-ad-player-overlay, .ytp-ad-text, .video-ads"
        )
      );
    }
    if (platform === "netflix") {
      return Boolean(
        document.querySelector(
          '[data-uia*="ad-"], [data-uia="player-ad-break"], [class*="adBreak"]'
        )
      );
    }
    if (platform === "disney") {
      return Boolean(
        document.querySelector(
          '[data-testid*="ad-"], [class*="ad-break"], [class*="adBreak"]'
        )
      );
    }
    if (platform === "prime") {
      return Boolean(
        document.querySelector(
          ".atvwebplayersdk-ad-timer, .atvwebplayersdk-ad-overlay, [class*='adBreak']"
        )
      );
    }
    if (platform === "hulu") {
      return Boolean(
        document.querySelector(
          '[data-testid*="ad-"], [class*="AdBreak"], [class*="ad-break"]'
        )
      );
    }
    if (platform === "max") {
      return Boolean(
        document.querySelector(
          '[data-testid*="ad-"], [class*="adBreak"], [class*="AdBreak"]'
        )
      );
    }
    return false;
  }

  function playbackState() {
    if (!currentVideo) {
      return null;
    }
    return {
      position: Number.isFinite(currentVideo.currentTime)
        ? currentVideo.currentTime
        : 0,
      paused: currentVideo.paused,
      rate: Number.isFinite(currentVideo.playbackRate)
        ? currentVideo.playbackRate
        : 1,
      buffering,
      ad: detectAd()
    };
  }

  function mediaInfo() {
    const platform = supportedPlatform();
    const url = core.normalizeMediaUrl(location.href);
    if (!platform || !url || !currentVideo) {
      return null;
    }
    return {
      url,
      title: core.cleanText(document.title, 120) || `${platform.name} watch party`,
      platform: platform.name,
      key: core.mediaKey(url),
      playback: playbackState()
    };
  }

  function send(message) {
    return chrome.runtime.sendMessage(message).catch(() => null);
  }

  function reportPlayback(event) {
    if (!partyActive) {
      return;
    }
    const media = mediaInfo();
    if (!media) {
      return;
    }
    void send({
      type: "SINI_LOCAL_PLAYBACK",
      event,
      media: {
        url: media.url,
        title: media.title,
        platform: media.platform
      },
      playback: media.playback
    });
  }

  function removeVideoListeners() {
    for (const [target, type, listener] of videoListeners) {
      target.removeEventListener(type, listener);
    }
    videoListeners.length = 0;
  }

  function listen(target, type, listener) {
    target.addEventListener(type, listener, { passive: true });
    videoListeners.push([target, type, listener]);
  }

  function bindVideo(video) {
    if (video === currentVideo) {
      return;
    }

    removeVideoListeners();
    currentVideo = video;
    buffering = false;
    if (!currentVideo) {
      void send({ type: "SINI_CONTENT_READY", media: null });
      return;
    }

    for (const eventName of ["play", "pause", "seeking", "ratechange"]) {
      listen(currentVideo, eventName, () => {
        if (Date.now() >= suppressUntil && !(eventName === "pause" && buffering)) {
          reportPlayback(eventName);
        }
      });
    }
    for (const eventName of ["waiting", "stalled"]) {
      listen(currentVideo, eventName, () => {
        buffering = true;
        void send({ type: "SINI_LOCAL_STATUS", status: "buffering" });
      });
    }
    for (const eventName of ["playing", "canplay"]) {
      listen(currentVideo, eventName, () => {
        const wasBuffering = buffering;
        buffering = false;
        if (wasBuffering) {
          reportPlayback("buffering-ended");
        }
      });
    }

    void send({ type: "SINI_CONTENT_READY", media: mediaInfo() }).then((result) => {
      partyActive = result?.active === true;
    });
  }

  function scanForVideo() {
    scanScheduled = false;
    if (!supportedPlatform()) {
      bindVideo(null);
      return;
    }
    bindVideo(selectVideo());
  }

  function scheduleScan() {
    if (scanScheduled) {
      return;
    }
    scanScheduled = true;
    setTimeout(scanForVideo, 500);
  }

  function ensureOverlay() {
    if (overlayShadow) {
      return overlayShadow;
    }

    const host = document.createElement("div");
    host.setAttribute("data-sini-overlay", "");
    Object.assign(host.style, {
      all: "initial",
      position: "fixed",
      inset: "0",
      zIndex: "2147483647",
      pointerEvents: "none"
    });
    (document.documentElement || document.body).append(host);
    overlayShadow = host.attachShadow({ mode: "closed" });

    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial; }
      .reaction {
        position: fixed;
        right: 38px;
        bottom: 44px;
        font: 700 58px/1 system-ui, sans-serif;
        filter: drop-shadow(0 12px 22px rgba(0,0,0,.45));
        animation: sini-float 1.8s ease-out forwards;
      }
      .countdown {
        position: fixed;
        inset: 0;
        display: grid;
        place-items: center;
        color: white;
        background: rgba(5, 6, 10, .54);
        font: 900 clamp(72px, 16vw, 190px)/1 system-ui, sans-serif;
        letter-spacing: -.07em;
        text-shadow: 0 18px 48px rgba(0,0,0,.55);
        backdrop-filter: blur(8px);
      }
      .countdown small {
        display: block;
        margin-top: 14px;
        color: #ff6e9d;
        font-size: 14px;
        letter-spacing: .18em;
        text-align: center;
        text-transform: uppercase;
      }
      @keyframes sini-float {
        0% { opacity: 0; transform: translateY(20px) scale(.6) rotate(-8deg); }
        18% { opacity: 1; transform: translateY(0) scale(1.08) rotate(3deg); }
        100% { opacity: 0; transform: translateY(-170px) scale(.85) rotate(10deg); }
      }
    `;
    overlayShadow.append(style);
    return overlayShadow;
  }

  function showReaction(emoji) {
    const reaction = document.createElement("div");
    reaction.className = "reaction";
    reaction.textContent = emoji;
    reaction.style.right = `${30 + Math.round(Math.random() * 80)}px`;
    ensureOverlay().append(reaction);
    setTimeout(() => reaction.remove(), 1_900);
  }

  function showCountdown(targetAt, clockOffset, startedBy) {
    const countdown = document.createElement("div");
    countdown.className = "countdown";
    const value = document.createElement("div");
    const label = document.createElement("small");
    label.textContent = `${core.cleanText(startedBy, 24) || "Someone"} pressed play`;
    value.append(label);
    countdown.append(value);
    ensureOverlay().append(countdown);

    const targetClientTime = Number(targetAt) - Number(clockOffset || 0);
    const update = () => {
      const milliseconds = targetClientTime - Date.now();
      if (milliseconds <= 0) {
        value.firstChild?.remove();
        value.prepend(document.createTextNode("PLAY"));
        if (currentVideo && !detectAd() && !buffering) {
          suppressUntil = Date.now() + 1_200;
          void currentVideo
            .play()
            .then(() => {
              setTimeout(() => reportPlayback("countdown-start"), 1_300);
            })
            .catch(() => {
              void send({
                type: "SINI_LOCAL_STATUS",
                status: "play-blocked",
                message: "Press play once so Sini can control this player."
              });
            });
        }
        setTimeout(() => countdown.remove(), 700);
        return;
      }
      const number = Math.max(1, Math.ceil(milliseconds / 1_000));
      value.firstChild?.remove();
      value.prepend(document.createTextNode(String(number)));
      setTimeout(update, Math.min(120, milliseconds));
    };
    update();
  }

  async function applyPlayback(message) {
    if (!currentVideo) {
      scanForVideo();
    }
    if (!currentVideo || !core.sameMedia(location.href, message.mediaUrl)) {
      return { status: "different-media" };
    }

    const local = playbackState();
    const plan = core.reconcilePlayback(
      local,
      message.playback,
      Date.now(),
      message.clockOffset
    );
    if (plan.kind === "hold") {
      void send({ type: "SINI_LOCAL_STATUS", status: local.ad ? "ad" : "buffering" });
      return { status: plan.kind };
    }

    if (plan.commands.length > 0) {
      suppressUntil = Date.now() + 1_400;
    }
    for (const command of plan.commands) {
      if (command.type === "rate") {
        currentVideo.playbackRate = command.value;
      } else if (command.type === "seek") {
        const maximum = Number.isFinite(currentVideo.duration)
          ? Math.max(0, currentVideo.duration - 0.1)
          : command.value;
        currentVideo.currentTime = Math.max(0, Math.min(command.value, maximum));
      } else if (command.type === "pause") {
        currentVideo.pause();
      } else if (command.type === "play") {
        try {
          await currentVideo.play();
        } catch {
          void send({
            type: "SINI_LOCAL_STATUS",
            status: "play-blocked",
            message: "Press play once so Sini can control this player."
          });
          return { status: "play-blocked" };
        }
      }
    }

    void send({ type: "SINI_LOCAL_STATUS", status: plan.kind });
    return { status: plan.kind, drift: plan.drift ?? 0 };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "SINI_MEDIA_INFO") {
      scanForVideo();
      sendResponse({ media: mediaInfo() });
      return;
    }
    if (message?.type === "SINI_SET_ACTIVE") {
      partyActive = message.active === true;
      sendResponse({ ok: true });
      return;
    }
    if (message?.type === "SINI_APPLY_PLAYBACK") {
      partyActive = true;
      void applyPlayback(message).then(sendResponse);
      return true;
    }
    if (message?.type === "SINI_SHOW_REACTION") {
      showReaction(message.emoji);
      sendResponse({ ok: true });
      return;
    }
    if (message?.type === "SINI_SHOW_COUNTDOWN") {
      showCountdown(message.targetAt, message.clockOffset, message.startedBy);
      sendResponse({ ok: true });
    }
  });

  new MutationObserver(scheduleScan).observe(document.documentElement, {
    childList: true,
    subtree: true
  });
  setInterval(() => {
    if (location.href !== currentUrl) {
      currentUrl = location.href;
      bindVideo(null);
      scheduleScan();
    } else if (!currentVideo?.isConnected) {
      scheduleScan();
    }
  }, 1_000);
  setInterval(() => reportPlayback("snapshot"), 8_000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      scheduleScan();
      reportPlayback("visible");
    }
  });
  scanForVideo();
})();
