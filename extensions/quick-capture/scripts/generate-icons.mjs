import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SIZES = [16, 32, 48, 128];
const SCALE = 4;

const COLORS = {
  charcoal: [16, 24, 23, 255],
  tealDark: [21, 50, 46, 255],
  teal: [40, 215, 192, 255],
  lime: [199, 243, 91, 255],
  white: [243, 255, 249, 255],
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

function isInsideRoundedRect(x, y, left, top, right, bottom, radius) {
  const nearestX = Math.max(left + radius, Math.min(x, right - radius));
  const nearestY = Math.max(top + radius, Math.min(y, bottom - radius));
  return (
    x >= left &&
    x <= right &&
    y >= top &&
    y <= bottom &&
    (x - nearestX) ** 2 + (y - nearestY) ** 2 <= radius ** 2
  );
}

function isInsidePolygon(x, y, points) {
  let inside = false;
  for (
    let current = 0, previous = points.length - 1;
    current < points.length;
    previous = current++
  ) {
    const [currentX, currentY] = points[current];
    const [previousX, previousY] = points[previous];
    const crosses =
      currentY > y !== previousY > y &&
      x <
        ((previousX - currentX) * (y - currentY)) /
          (previousY - currentY) +
          currentX;
    if (crosses) {
      inside = !inside;
    }
  }
  return inside;
}

function scalePoints(size, points) {
  return points.map(([x, y]) => [x * size, y * size]);
}

function isNearSegment(x, y, startX, startY, endX, endY, thickness) {
  const deltaX = endX - startX;
  const deltaY = endY - startY;
  const lengthSquared = deltaX ** 2 + deltaY ** 2;
  const position = Math.max(
    0,
    Math.min(
      1,
      ((x - startX) * deltaX + (y - startY) * deltaY) / lengthSquared
    )
  );
  const nearestX = startX + position * deltaX;
  const nearestY = startY + position * deltaY;
  return (x - nearestX) ** 2 + (y - nearestY) ** 2 <= thickness ** 2;
}

function samplePixel(x, y, size) {
  if (!isInsideRoundedRect(x, y, 0, 0, size, size, size * 0.23)) {
    return COLORS.transparent;
  }

  const inboxOuter = isInsideRoundedRect(
    x,
    y,
    size * 0.16,
    size * 0.23,
    size * 0.84,
    size * 0.8,
    size * 0.08
  );
  const inboxInner = isInsideRoundedRect(
    x,
    y,
    size * 0.23,
    size * 0.31,
    size * 0.77,
    size * 0.69,
    size * 0.025
  );
  const trayLines =
    isNearSegment(
      x,
      y,
      size * 0.17,
      size * 0.59,
      size * 0.38,
      size * 0.59,
      size * 0.035
    ) ||
    isNearSegment(
      x,
      y,
      size * 0.38,
      size * 0.59,
      size * 0.45,
      size * 0.69,
      size * 0.035
    ) ||
    isNearSegment(
      x,
      y,
      size * 0.45,
      size * 0.69,
      size * 0.58,
      size * 0.69,
      size * 0.035
    ) ||
    isNearSegment(
      x,
      y,
      size * 0.58,
      size * 0.69,
      size * 0.65,
      size * 0.59,
      size * 0.035
    ) ||
    isNearSegment(
      x,
      y,
      size * 0.65,
      size * 0.59,
      size * 0.83,
      size * 0.59,
      size * 0.035
    );
  const lightning = isInsidePolygon(
    x,
    y,
    scalePoints(size, [
      [0.56, 0.1],
      [0.32, 0.5],
      [0.49, 0.5],
      [0.44, 0.78],
      [0.7, 0.37],
      [0.54, 0.37]
    ])
  );
  const highlight =
    (x - size * 0.78) ** 2 + (y - size * 0.2) ** 2 <= (size * 0.035) ** 2;

  if (highlight) {
    return COLORS.white;
  }
  if (lightning) {
    return COLORS.lime;
  }
  if (trayLines || (inboxOuter && !inboxInner)) {
    return COLORS.teal;
  }
  if (inboxOuter) {
    return COLORS.tealDark;
  }
  return COLORS.charcoal;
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
          color.forEach((channel, channelIndex) => {
            totals[channelIndex] += channel;
          });
        }
      }

      const pixelOffset = rowOffset + 1 + x * 4;
      totals.forEach((total, channelIndex) => {
        raw[pixelOffset + channelIndex] = Math.round(total / SCALE ** 2);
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

console.log(`Generated Quick Capture icons: ${SIZES.join(", ")}px`);
