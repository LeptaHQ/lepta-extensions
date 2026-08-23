(function initializeSiniContent() {
  const INVALIDATED_CONTEXT_MESSAGE = "Extension context invalidated.";

  function isInvalidatedContextError(error) {
    return error?.message === INVALIDATED_CONTEXT_MESSAGE;
  }

  if (globalThis.__siniContentLoaded) {
    try {
      void chrome.runtime
        .sendMessage({ type: "SINI_CONTENT_READY" })
        .catch((error) => {
          if (!isInvalidatedContextError(error)) {
            console.warn("Sini could not notify its background service.", error);
          }
        });
    } catch (error) {
      if (!isInvalidatedContextError(error)) {
        throw error;
      }
    }
    return;
  }
  globalThis.__siniContentLoaded = true;

  const core = globalThis.SiniCore;
  let currentVideo = null;
  let currentUrl = location.href;
  let buffering = false;
  let lastAdState = false;
  let scanScheduled = false;
  let scanTimer = null;
  let partyActive = false;
  let overlayShadow = null;
  let overlayHost = null;
  let mutationObserver = null;
  let disposed = false;
  let playbackApplyChain = Promise.resolve();
  let remotePlaybackIntent = 0;
  let remoteWantsPaused = true;
  const videoListeners = [];
  const expectedRemoteEchoes = new Map();
  const recurringTimers = [];
  const scheduledTimers = new Set();
  const HULU_AD_CANDIDATES =
    '#web-player-app [data-testid*="ad-break" i], #web-player-app [data-testid*="ad-overlay" i], #web-player-app [data-testid*="ad-timer" i], #web-player-app [data-testid*="ad-countdown" i], #web-player-app [data-automationid*="ad-break" i], #web-player-app [data-automationid*="ad-overlay" i], #web-player-app [data-automationid*="ad-timer" i], #web-player-app [data-automationid*="ad-countdown" i], #web-player-app [class*="adbreak" i], #web-player-app [class*="ad-break" i], #web-player-app [class*="adoverlay" i], #web-player-app [class*="ad-overlay" i], #web-player-app [class*="adtimer" i], #web-player-app [class*="ad-timer" i], #web-player-app [class*="adcountdown" i], #web-player-app [class*="ad-countdown" i]';
  const HULU_TIMELINE_CONTEXT =
    '#web-player-app [role="slider"], #web-player-app [role="progressbar"], #web-player-app [class*="marker" i], #web-player-app [class*="tick" i], #web-player-app [class*="segment" i], #web-player-app [class*="cue" i], #web-player-app [class*="avail" i], #web-player-app [class*="scrub" i], #web-player-app [class*="progress" i], #web-player-app [class*="timeline" i], #web-player-app [class*="seek" i], #web-player-app [data-testid*="progress" i], #web-player-app [data-automationid*="progress" i], #web-player-app [data-automationid*="scrub" i]';
  const HULU_AD_VIDEO_CONTEXT =
    '#web-player-app [class*="adplayer" i], #web-player-app [class*="ad-video" i], #web-player-app [data-automationid*="ad-player" i], #web-player-app [data-testid*="ad-player" i]';
  const HULU_PLAY_CONTROLS =
    '#web-player-app [class*="playbutton" i], #web-player-app [aria-label="play" i], #web-player-app [title="play" i], #web-player-app [data-automationid*="play-pause" i]';
  const HULU_PAUSE_CONTROLS =
    '#web-player-app [class*="pausebutton" i], #web-player-app [aria-label="pause" i], #web-player-app [title="pause" i], #web-player-app [data-automationid*="play-pause" i]';

  function schedule(callback, delay) {
    if (disposed) {
      return null;
    }
    const timer = setTimeout(() => {
      scheduledTimers.delete(timer);
      if (!disposed) {
        callback();
      }
    }, delay);
    scheduledTimers.add(timer);
    return timer;
  }

  function dispose() {
    if (disposed) {
      return;
    }
    disposed = true;
    remotePlaybackIntent += 1;
    partyActive = false;
    scanScheduled = false;
    scanTimer = null;
    mutationObserver?.disconnect();
    mutationObserver = null;
    for (const timer of recurringTimers) {
      clearInterval(timer);
    }
    recurringTimers.length = 0;
    for (const timer of scheduledTimers) {
      clearTimeout(timer);
    }
    scheduledTimers.clear();
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    removeVideoListeners();
    expectedRemoteEchoes.clear();
    currentVideo = null;
    overlayHost?.remove();
    overlayHost = null;
    overlayShadow = null;
  }

  function supportedPlatform() {
    return core.platformForUrl(location.href);
  }

  function isVisible(element) {
    if (
      !element?.isConnected ||
      element.hidden ||
      element.getAttribute("aria-hidden") === "true" ||
      (typeof element.checkVisibility === "function" &&
        !element.checkVisibility())
    ) {
      return false;
    }

    for (
      let current = element;
      current && current.nodeType === Node.ELEMENT_NODE;
      current = current.parentElement
    ) {
      const style = getComputedStyle(current);
      if (
        style.display === "none" ||
        ["hidden", "collapse"].includes(style.visibility) ||
        Number.parseFloat(style.opacity) === 0
      ) {
        return false;
      }
    }

    const rect = element.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1;
  }

  function hasVisibleAdMarker(selector) {
    return [...document.querySelectorAll(selector)].some(isVisible);
  }

  function hasActiveHuluAdMarker() {
    return [...document.querySelectorAll(HULU_AD_CANDIDATES)].some(
      (element) => {
        if (!isVisible(element) || element.closest(HULU_TIMELINE_CONTEXT)) {
          return false;
        }
        const rect = element.getBoundingClientRect();
        if (rect.width < 24 || rect.height < 12) {
          return false;
        }

        const text = core.cleanText(
          [
            element.textContent,
            element.getAttribute("aria-label"),
            element.getAttribute("title")
          ].join(" "),
          240
        );
        const identity = [
          element.className,
          element.getAttribute("data-testid"),
          element.getAttribute("data-automationid")
        ]
          .join(" ")
          .toLowerCase();
        const hasAdCopy =
          /\b(?:ad|ads|advertisement|commercial|sponsored)\b/i.test(text);
        const hasCountdown = /\b\d{1,2}:\d{2}\b/.test(text);
        const isTimedAdControl =
          /ad[-_\s]?(?:overlay|timer|countdown)/i.test(identity);
        return hasAdCopy || (hasCountdown && isTimedAdControl);
      }
    );
  }

  function lacksFutureData() {
    return Boolean(
      currentVideo &&
        currentVideo.readyState < HTMLMediaElement.HAVE_FUTURE_DATA
    );
  }

  function isActivelyBuffering() {
    return Boolean(
      buffering && currentVideo && !currentVideo.paused && lacksFutureData()
    );
  }

  function setBuffering(nextBuffering) {
    if (buffering === nextBuffering) {
      return;
    }
    buffering = nextBuffering;
    void sendLocalStatus(buffering ? "buffering" : "connected", {
      clearError: !buffering
    });
    if (!buffering) {
      reportPlayback("buffering-ended");
    }
  }

  function selectVideo() {
    const videos = [...document.querySelectorAll("video")];
    const isHulu = supportedPlatform()?.id === "hulu";
    const index = core.selectPrimaryVideo(
      videos.map((video) => {
        const rect = video.getBoundingClientRect();
        return {
          visible: isVisible(video),
          width: rect.width,
          height: rect.height,
          duration: video.duration,
          readyState: video.readyState,
          paused: video.paused,
          ended: video.ended,
          adLike: isHulu && Boolean(video.closest(HULU_AD_VIDEO_CONTEXT))
        };
      })
    );
    return index >= 0 ? videos[index] : null;
  }

  function clickHuluPlaybackControl(desiredPaused) {
    if (!["hulu", "fixture"].includes(supportedPlatform()?.id)) {
      return false;
    }
    const selector = desiredPaused ? HULU_PAUSE_CONTROLS : HULU_PLAY_CONTROLS;
    const match = [...document.querySelectorAll(selector)].find(isVisible);
    const control = match?.closest("button, [role='button']") ?? match;
    if (!control || !isVisible(control)) {
      return false;
    }
    control.click();
    return true;
  }

  function scheduleHuluControlFallback(video, intent, desiredPaused) {
    schedule(
      () => {
        if (
          currentVideo === video &&
          intent === remotePlaybackIntent &&
          remoteWantsPaused === desiredPaused &&
          video.paused !== desiredPaused
        ) {
          const eventName = desiredPaused ? "pause" : "play";
          const expectation = expectRemoteEcho(
            eventName,
            () => currentVideo === video && video.paused === desiredPaused,
            400
          );
          if (!clickHuluPlaybackControl(desiredPaused)) {
            cancelRemoteEcho(eventName, expectation);
          }
        }
      },
      desiredPaused ? 120 : 350
    );
  }

  function detectAd() {
    const platform = supportedPlatform()?.id;
    if (platform === "youtube") {
      return hasVisibleAdMarker(
        "#movie_player.ad-showing, .html5-video-player.ad-showing, .ytp-ad-player-overlay, .ytp-ad-text"
      );
    }
    if (platform === "netflix") {
      return hasVisibleAdMarker(
        '[data-uia="player-ad-break"], [data-uia="advisory-ad"], [class*="adBreak"]'
      );
    }
    if (platform === "disney") {
      return hasVisibleAdMarker(
        '[data-testid*="ad-break"], [data-testid*="ad-overlay"], [class*="ad-break"], [class*="adBreak"]'
      );
    }
    if (platform === "prime") {
      return hasVisibleAdMarker(
        ".atvwebplayersdk-ad-timer, .atvwebplayersdk-ad-overlay, [class*='adBreak']"
      );
    }
    if (platform === "hulu") {
      return hasActiveHuluAdMarker();
    }
    if (platform === "max") {
      return hasVisibleAdMarker(
        '[data-testid*="ad-break"], [data-testid*="ad-overlay"], [data-testid*="ad-timer"], [class*="adBreak"], [class*="AdBreak"]'
      );
    }
    if (platform === "fixture") {
      return hasActiveHuluAdMarker();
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
      buffering: isActivelyBuffering(),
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

  async function send(message) {
    if (disposed) {
      return null;
    }
    try {
      if (!chrome.runtime?.id) {
        dispose();
        return null;
      }
      return await chrome.runtime.sendMessage(message);
    } catch (error) {
      if (isInvalidatedContextError(error)) {
        dispose();
      } else {
        console.warn("Sini could not reach its background service.", error);
      }
      return null;
    }
  }

  function sendLocalStatus(status, options = {}) {
    if (!partyActive) {
      return Promise.resolve(null);
    }
    return send({
      type: "SINI_LOCAL_STATUS",
      status,
      mediaUrl: location.href,
      ...options
    });
  }

  function expectRemoteEcho(eventName, matches, timeout = 600) {
    const expectation = {
      expiresAt: Date.now() + timeout,
      matches
    };
    const pending = expectedRemoteEchoes.get(eventName) ?? [];
    expectedRemoteEchoes.set(eventName, [...pending, expectation].slice(-4));
    return expectation;
  }

  function cancelRemoteEcho(eventName, expectation) {
    const pending = expectedRemoteEchoes.get(eventName) ?? [];
    const remaining = pending.filter((entry) => entry !== expectation);
    if (remaining.length) {
      expectedRemoteEchoes.set(eventName, remaining);
    } else {
      expectedRemoteEchoes.delete(eventName);
    }
  }

  function consumeRemoteEcho(eventName) {
    const now = Date.now();
    const pending = (expectedRemoteEchoes.get(eventName) ?? []).filter(
      ({ expiresAt }) => expiresAt >= now
    );
    const matchIndex = pending.findIndex(({ matches }) => {
      try {
        return matches();
      } catch {
        return false;
      }
    });
    if (matchIndex < 0) {
      if (pending.length) {
        expectedRemoteEchoes.set(eventName, pending);
      } else {
        expectedRemoteEchoes.delete(eventName);
      }
      return false;
    }
    pending.splice(matchIndex, 1);
    if (pending.length) {
      expectedRemoteEchoes.set(eventName, pending);
    } else {
      expectedRemoteEchoes.delete(eventName);
    }
    return true;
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
    if (disposed) {
      return;
    }
    if (video === currentVideo) {
      return;
    }

    removeVideoListeners();
    expectedRemoteEchoes.clear();
    currentVideo = video;
    remotePlaybackIntent += 1;
    remoteWantsPaused = currentVideo?.paused ?? true;
    buffering = false;
    if (!currentVideo) {
      lastAdState = false;
      void send({ type: "SINI_CONTENT_READY", media: null });
      return;
    }
    lastAdState = detectAd();

    for (const eventName of ["play", "pause", "seeking", "ratechange"]) {
      listen(currentVideo, eventName, () => {
        if (eventName === "play") {
          void sendLocalStatus(
            isActivelyBuffering() ? "buffering" : "connected",
            {
              clearError: true
            }
          );
        }
        if (!consumeRemoteEcho(eventName)) {
          reportPlayback(eventName);
        }
      });
    }
    for (const eventName of ["waiting", "stalled"]) {
      listen(currentVideo, eventName, () => {
        if (!currentVideo.paused && lacksFutureData()) {
          setBuffering(true);
        }
      });
    }
    for (const eventName of ["playing", "canplay", "canplaythrough", "progress"]) {
      listen(currentVideo, eventName, () => {
        if (buffering && !lacksFutureData()) {
          setBuffering(false);
        }
      });
    }

    const boundVideo = currentVideo;
    void send({ type: "SINI_CONTENT_READY", media: mediaInfo() }).then((result) => {
      if (currentVideo !== boundVideo) {
        return;
      }
      partyActive = result?.active === true;
      if (partyActive && lastAdState) {
        void sendLocalStatus("ad");
      }
    });
  }

  function scanForVideo() {
    scanScheduled = false;
    scanTimer = null;
    if (disposed) {
      return;
    }
    if (!supportedPlatform()) {
      bindVideo(null);
      return;
    }
    bindVideo(selectVideo());
  }

  function scheduleScan() {
    if (disposed || scanScheduled) {
      return;
    }
    scanScheduled = true;
    scanTimer = schedule(scanForVideo, 500);
  }

  function checkAdTransition() {
    if (disposed || !currentVideo) {
      return;
    }
    const ad = detectAd();
    if (ad === lastAdState) {
      return;
    }
    lastAdState = ad;
    void sendLocalStatus(ad ? "ad" : "connected");
    reportPlayback(ad ? "ad-started" : "ad-ended");
  }

  function checkBufferingTransition() {
    if (
      buffering &&
      (!currentVideo || currentVideo.paused || !lacksFutureData())
    ) {
      setBuffering(false);
    }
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
    overlayHost = host;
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
        color: #ff6464;
        font-size: 16px;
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
    schedule(() => reaction.remove(), 1_900);
  }

  function showCountdown(targetAt, clockOffset, startedBy) {
    const countdown = document.createElement("div");
    countdown.className = "countdown";
    const value = document.createElement("div");
    const label = document.createElement("small");
    label.textContent = `${
      core.cleanText(startedBy, 24) || "Someone"
    } started a synchronized countdown`;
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
          const expectedPlay = expectRemoteEcho(
            "play",
            () => currentVideo && !currentVideo.paused,
            2_000
          );
          void currentVideo
            .play()
            .then(() => {
              schedule(() => reportPlayback("countdown-start"), 1_300);
            })
            .catch(() => {
              cancelRemoteEcho("play", expectedPlay);
              void sendLocalStatus("play-blocked", {
                message:
                  "Press Play once on the video so Chrome allows Sini to synchronize it."
              });
            });
        }
        schedule(() => countdown.remove(), 700);
        return;
      }
      const number = Math.max(1, Math.ceil(milliseconds / 1_000));
      value.firstChild?.remove();
      value.prepend(document.createTextNode(String(number)));
      schedule(update, Math.min(120, milliseconds));
    };
    update();
  }

  async function applyPlayback(message) {
    if (!currentVideo) {
      scanForVideo();
    }
    if (!currentVideo || !core.sameMedia(location.href, message.mediaUrl)) {
      partyActive = false;
      return { status: "different-media" };
    }
    partyActive = true;

    const intent = ++remotePlaybackIntent;
    remoteWantsPaused = message.playback?.paused !== false;
    const local = playbackState();
    const plan = core.reconcilePlayback(
      local,
      message.playback,
      Date.now(),
      message.clockOffset
    );
    if (plan.kind === "hold") {
      void sendLocalStatus(local.ad ? "ad" : "buffering");
      return { status: plan.kind };
    }

    for (const command of plan.commands) {
      if (command.type === "rate") {
        expectRemoteEcho(
          "ratechange",
          () =>
            currentVideo &&
            Math.abs(currentVideo.playbackRate - command.value) < 0.01
        );
        currentVideo.playbackRate = command.value;
      } else if (command.type === "seek") {
        const maximum = Number.isFinite(currentVideo.duration)
          ? Math.max(0, currentVideo.duration - 0.1)
          : command.value;
        const target = Math.max(0, Math.min(command.value, maximum));
        expectRemoteEcho(
          "seeking",
          () => currentVideo && Math.abs(currentVideo.currentTime - target) < 0.75
        );
        currentVideo.currentTime = target;
      } else if (command.type === "pause") {
        const video = currentVideo;
        expectRemoteEcho(
          "pause",
          () => currentVideo === video && video.paused,
          250
        );
        video.pause();
        scheduleHuluControlFallback(video, intent, true);
      } else if (command.type === "play") {
        const video = currentVideo;
        const expectedPlay = expectRemoteEcho(
          "play",
          () => currentVideo === video && !video.paused,
          2_000
        );
        let playRequest;
        try {
          playRequest = video.play();
        } catch (error) {
          cancelRemoteEcho("play", expectedPlay);
          void sendLocalStatus("play-blocked", {
            message:
              error?.name === "NotAllowedError"
                ? "Press Play once on the video so Chrome allows Sini to synchronize it."
                : "The video player rejected playback. Press Play on the video, then try again."
          });
          return { status: "play-blocked" };
        }
        scheduleHuluControlFallback(video, intent, false);
        void Promise.resolve(playRequest)
          .then(() => {
            if (
              !disposed &&
              currentVideo === video &&
              intent !== remotePlaybackIntent &&
              remoteWantsPaused &&
              !video.paused
            ) {
              const latestIntent = remotePlaybackIntent;
              expectRemoteEcho("pause", () => video.paused, 250);
              video.pause();
              scheduleHuluControlFallback(video, latestIntent, true);
            }
          })
          .catch((error) => {
            cancelRemoteEcho("play", expectedPlay);
            if (
              disposed ||
              currentVideo !== video ||
              intent !== remotePlaybackIntent
            ) {
              return;
            }
            void sendLocalStatus("play-blocked", {
              message:
                error?.name === "NotAllowedError"
                  ? "Press Play once on the video so Chrome allows Sini to synchronize it."
                  : "The video player rejected playback. Press Play on the video, then try again."
            });
          });
      }
    }

    void sendLocalStatus(plan.kind);
    return { status: plan.kind, drift: plan.drift ?? 0 };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "SINI_MEDIA_INFO") {
      scanForVideo();
      sendResponse({ media: mediaInfo() });
      return;
    }
    if (message?.type === "SINI_SET_ACTIVE") {
      partyActive =
        message.active === true &&
        core.sameMedia(location.href, message.mediaUrl);
      sendResponse({ ok: true });
      return;
    }
    if (message?.type === "SINI_APPLY_PLAYBACK") {
      const apply = playbackApplyChain.then(() => applyPlayback(message));
      playbackApplyChain = apply.catch(() => {});
      void apply.then(sendResponse, (error) => {
        console.error("Sini could not apply remote playback.", error);
        sendResponse({ status: "error", error: error?.message ?? String(error) });
      });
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

  function handleVisibilityChange() {
    if (!document.hidden) {
      scheduleScan();
      reportPlayback("visible");
    }
  }

  mutationObserver = new MutationObserver(scheduleScan);
  mutationObserver.observe(document.documentElement, {
    childList: true,
    subtree: true
  });
  recurringTimers.push(
    setInterval(() => {
      if (location.href !== currentUrl) {
        currentUrl = location.href;
        bindVideo(null);
        scheduleScan();
      } else {
        const selectedVideo = selectVideo();
        if (selectedVideo !== currentVideo) {
          bindVideo(selectedVideo);
        } else if (!currentVideo?.isConnected) {
          scheduleScan();
        }
      }
    }, 1_000),
    setInterval(checkAdTransition, 1_000),
    setInterval(checkBufferingTransition, 1_000),
    setInterval(() => reportPlayback("snapshot"), 8_000)
  );
  document.addEventListener("visibilitychange", handleVisibilityChange);
  scanForVideo();
})();
