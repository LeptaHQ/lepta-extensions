import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SIZES = [16, 32, 48, 128];
const SCALE = 4;

const COLORS = {
  background: [8, 16, 26, 255],
  blue: [134, 215, 255, 255],
  white: [255, 255, 255, 255],
  whiteMedium: [168, 173, 181, 255],
  whiteSoft: [92, 99, 109, 255],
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

function isInsideCircle(x, y, centerX, centerY, radius) {
  return (x - centerX) ** 2 + (y - centerY) ** 2 <= radius ** 2;
}

function isInsideRoundedRect(x, y, left, top, width, height, radius) {
  const edgeX =
    x < left + radius
      ? left + radius
      : x > left + width - radius
        ? left + width - radius
        : x;
  const edgeY =
    y < top + radius
      ? top + radius
      : y > top + height - radius
        ? top + height - radius
        : y;
  return (
    x >= left &&
    x <= left + width &&
    y >= top &&
    y <= top + height &&
    (x - edgeX) ** 2 + (y - edgeY) ** 2 <= radius ** 2
  );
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

function samplePixel(x, y, size) {
  if (!isInsideRoundedSquare(x, y, size, size * 0.27)) {
    return COLORS.transparent;
  }

  const slash = distanceToSegment(
    x,
    y,
    size * 0.23,
    size * 0.78,
    size * 0.77,
    size * 0.22
  );
  if (slash <= size * 0.035) {
    return COLORS.blue;
  }

  const rows = [
    { y: 0.3, width: 0.39, color: COLORS.white },
    { y: 0.5, width: 0.3, color: COLORS.whiteMedium },
    { y: 0.7, width: 0.21, color: COLORS.whiteSoft }
  ];

  for (const row of rows) {
    if (isInsideCircle(x, y, size * 0.27, size * row.y, size * 0.06)) {
      return COLORS.blue;
    }
    if (
      isInsideRoundedRect(
        x,
        y,
        size * 0.42,
        size * (row.y - 0.045),
        size * row.width,
        size * 0.09,
        size * 0.045
      )
    ) {
      return row.color;
    }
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

console.log(`Generated Quiet Feed icons: ${SIZES.join(", ")}px`);
