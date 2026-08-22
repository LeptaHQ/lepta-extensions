(function initializeSiniJoinBridge() {
  if (globalThis.__siniJoinBridgeLoaded) {
    return;
  }
  globalThis.__siniJoinBridgeLoaded = true;

  window.addEventListener("message", (event) => {
    if (
      event.source !== window ||
      event.origin !== location.origin ||
      event.data?.type !== "SINI_JOIN_REQUEST"
    ) {
      return;
    }

    const code = globalThis.SiniCore.normalizeRoomCode(event.data.code);
    if (!globalThis.SiniCore.isRoomCode(code)) {
      window.postMessage(
        {
          type: "SINI_JOIN_RESULT",
          ok: false,
          error: "That room code is not valid."
        },
        location.origin
      );
      return;
    }

    void chrome.runtime
      .sendMessage({
        type: "SINI_JOIN_LINK",
        code,
        displayName: globalThis.SiniCore.sanitizeDisplayName(
          event.data.displayName
        )
      })
      .then((result) => {
        window.postMessage(
          {
            type: "SINI_JOIN_RESULT",
            ok: result?.ok === true,
            error: result?.error ?? null
          },
          location.origin
        );
      })
      .catch(() => {
        window.postMessage(
          {
            type: "SINI_JOIN_RESULT",
            ok: false,
            error: "Sini could not open that room."
          },
          location.origin
        );
      });
  });

  window.postMessage({ type: "SINI_EXTENSION_READY" }, location.origin);
})();
