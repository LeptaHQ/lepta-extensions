import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SIZES = [16, 32, 48, 128];
const SCALE = 4;

const COLORS = {
  navy: [9, 18, 39, 255],
  navyLight: [13, 29, 58, 255],
  cyan: [32, 217, 255, 255],
  magenta: [253, 60, 166, 255],
  white: [238, 248, 255, 255],
  transparent: [0, 0, 0, 0]
};

function makeCrcTable() {
  return Array.from({ length: 256 }, (_, index) => {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    return value >>> 0;
  });
}

const CRC_TABLE = makeCrcTable();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data = Buffer.alloc(0)) {
  const typeBuffer = Buffer.from(type);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])));
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function insideRoundedRect(x, y, left, top, right, bottom, radius) {
  if (x < left || x > right || y < top || y > bottom) {
    return false;
  }
  const edgeX = Math.max(left + radius, Math.min(x, right - radius));
  const edgeY = Math.max(top + radius, Math.min(y, bottom - radius));
  return (x - edgeX) ** 2 + (y - edgeY) ** 2 <= radius ** 2;
}

function insideCircle(x, y, centerX, centerY, radius) {
  return (x - centerX) ** 2 + (y - centerY) ** 2 <= radius ** 2;
}

function distanceToSegment(x, y, startX, startY, endX, endY) {
  const deltaX = endX - startX;
  const deltaY = endY - startY;
  const lengthSquared = deltaX ** 2 + deltaY ** 2;
  const amount = lengthSquared
    ? Math.max(
        0,
        Math.min(
          1,
          ((x - startX) * deltaX + (y - startY) * deltaY) / lengthSquared
        )
      )
    : 0;
  const nearestX = startX + amount * deltaX;
  const nearestY = startY + amount * deltaY;
  return Math.hypot(x - nearestX, y - nearestY);
}

function samplePixel(x, y, size) {
  const outerRadius = size * 0.27;
  if (!insideRoundedRect(x, y, 0, 0, size, size, outerRadius)) {
    return COLORS.transparent;
  }

  const blockOuter = insideRoundedRect(
    x,
    y,
    size * 0.2,
    size * 0.22,
    size * 0.8,
    size * 0.79,
    size * 0.1
  );
  const blockInner = insideRoundedRect(
    x,
    y,
    size * 0.26,
    size * 0.29,
    size * 0.74,
    size * 0.73,
    size * 0.055
  );
  const tabLeft =
    insideRoundedRect(
      x,
      y,
      size * 0.28,
      size * 0.13,
      size * 0.35,
      size * 0.3,
      size * 0.035
    ) && y < size * 0.25;
  const tabRight =
    insideRoundedRect(
      x,
      y,
      size * 0.65,
      size * 0.13,
      size * 0.72,
      size * 0.3,
      size * 0.035
    ) && y < size * 0.25;

  const clockOuter = insideCircle(x, y, size * 0.5, size * 0.52, size * 0.235);
  const clockInner = insideCircle(x, y, size * 0.5, size * 0.52, size * 0.19);
  const minuteHand =
    distanceToSegment(
      x,
      y,
      size * 0.5,
      size * 0.52,
      size * 0.5,
      size * 0.39
    ) <=
    size * 0.022;
  const hourHand =
    distanceToSegment(
      x,
      y,
      size * 0.5,
      size * 0.52,
      size * 0.61,
      size * 0.58
    ) <=
    size * 0.025;
  const center = insideCircle(x, y, size * 0.5, size * 0.52, size * 0.035);

  if (tabLeft || tabRight || hourHand) {
    return COLORS.magenta;
  }
  if (minuteHand || center) {
    return COLORS.cyan;
  }
  if (clockOuter && !clockInner) {
    return COLORS.white;
  }
  if (clockInner) {
    return COLORS.navyLight;
  }
  if (blockOuter && !blockInner) {
    return y > size * 0.68 ? COLORS.magenta : COLORS.cyan;
  }
  return COLORS.navy;
}

function render(size) {
  const highSize = size * SCALE;
  const highPixels = Array.from({ length: highSize * highSize }, (_, index) => {
    const x = (index % highSize) + 0.5;
    const y = Math.floor(index / highSize) + 0.5;
    return samplePixel(x, y, highSize);
  });

  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    const rowOffset = y * (size * 4 + 1);
    raw[rowOffset] = 0;
    for (let x = 0; x < size; x += 1) {
      const totals = [0, 0, 0, 0];
      for (let sampleY = 0; sampleY < SCALE; sampleY += 1) {
        for (let sampleX = 0; sampleX < SCALE; sampleX += 1) {
          const highX = x * SCALE + sampleX;
          const highY = y * SCALE + sampleY;
          const color = highPixels[highY * highSize + highX];
          color.forEach((channel, index) => {
            totals[index] += channel;
          });
        }
      }
      const pixelOffset = rowOffset + 1 + x * 4;
      totals.forEach((total, index) => {
        raw[pixelOffset + index] = Math.round(total / SCALE ** 2);
      });
    }
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND")
  ]);
}

await mkdir(resolve(ROOT, "assets"), { recursive: true });
await Promise.all(
  SIZES.map((size) =>
    writeFile(resolve(ROOT, `assets/icon-${size}.png`), render(size))
  )
);

console.log(`Generated Timebox icons: ${SIZES.join(", ")}px`);
