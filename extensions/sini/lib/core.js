import "./core-runtime.js";

const core = globalThis.SiniCore;

export const {
  PRODUCTION_API_ORIGIN,
  ROOM_CODE_LENGTH,
  buildInviteUrl,
  buildWebSocketUrl,
  cleanText,
  estimateClockOffset,
  expectedPosition,
  isRoomCode,
  mediaKey,
  normalizeMediaUrl,
  normalizeRoomCode,
  platformForUrl,
  reconcilePlayback,
  sameMedia,
  sanitizeApiOrigin,
  sanitizeDisplayName,
  selectPrimaryVideo
} = core;
