import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SIZES = [16, 32, 48, 128];
const SCALE = 4;

const COLORS = {
  background: [21, 19, 9, 255],
  citrus: [255, 216, 74, 255],
  orange: [255, 159, 67, 255],
  cream: [255, 251, 234, 255],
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
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])));
  return Buffer.concat([length, typeBuffer, data, checksum]);
}

function isInsideRoundedSquare(x, y, size, radius) {
  const edgeX = x < radius ? radius : x > size - radius ? size - radius : x;
  const edgeY = y < radius ? radius : y > size - radius ? size - radius : y;
  return (x - edgeX) ** 2 + (y - edgeY) ** 2 <= radius ** 2;
}

function roundedRectDistance(x, y, centerX, centerY, width, height, radius) {
  const offsetX = Math.abs(x - centerX) - (width / 2 - radius);
  const offsetY = Math.abs(y - centerY) - (height / 2 - radius);
  return (
    Math.hypot(Math.max(offsetX, 0), Math.max(offsetY, 0)) +
    Math.min(Math.max(offsetX, offsetY), 0) -
    radius
  );
}

function rotatePoint(x, y, centerX, centerY, angle) {
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const offsetX = x - centerX;
  const offsetY = y - centerY;
  return [
    centerX + offsetX * cosine - offsetY * sine,
    centerY + offsetX * sine + offsetY * cosine
  ];
}

function isInsideLinkRing(x, y, size, centerX, centerY) {
  const [localX, localY] = rotatePoint(
    x,
    y,
    size * centerX,
    size * centerY,
    (35 * Math.PI) / 180
  );
  const outer = roundedRectDistance(
    localX,
    localY,
    size * centerX,
    size * centerY,
    size * 0.49,
    size * 0.235,
    size * 0.115
  );
  const inner = roundedRectDistance(
    localX,
    localY,
    size * centerX,
    size * centerY,
    size * 0.34,
    size * 0.105,
    size * 0.05
  );
  return outer <= 0 && inner > 0;
}

function distanceToSegment(x, y, startX, startY, endX, endY) {
  const lengthSquared = (endX - startX) ** 2 + (endY - startY) ** 2;
  const position = Math.max(
    0,
    Math.min(
      1,
      ((x - startX) * (endX - startX) +
        (y - startY) * (endY - startY)) /
        lengthSquared
    )
  );
  const projectedX = startX + position * (endX - startX);
  const projectedY = startY + position * (endY - startY);
  return Math.hypot(x - projectedX, y - projectedY);
}

function isInsideCircle(x, y, centerX, centerY, radius) {
  return (x - centerX) ** 2 + (y - centerY) ** 2 <= radius ** 2;
}

function samplePixel(x, y, size) {
  if (!isInsideRoundedSquare(x, y, size, size * 0.27)) {
    return COLORS.transparent;
  }

  const slashDistance = distanceToSegment(
    x,
    y,
    size * 0.28,
    size * 0.23,
    size * 0.72,
    size * 0.77
  );
  if (slashDistance <= size * 0.032) {
    return COLORS.orange;
  }
  if (slashDistance <= size * 0.072) {
    return COLORS.background;
  }

  if (
    isInsideCircle(x, y, size * 0.25, size * 0.2, size * 0.036)
  ) {
    return COLORS.cream;
  }
  if (
    isInsideCircle(x, y, size * 0.76, size * 0.81, size * 0.03)
  ) {
    return COLORS.citrus;
  }

  if (
    isInsideLinkRing(x, y, size, 0.36, 0.56) ||
    isInsideLinkRing(x, y, size, 0.64, 0.44)
  ) {
    return COLORS.citrus;
  }

  return COLORS.background;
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

console.log(`Generated Link Scrub icons: ${SIZES.join(", ")}px`);
