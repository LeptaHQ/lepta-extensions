import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SIZES = [16, 32, 48, 128];
const SCALE = 4;

const COLORS = {
  black: [10, 10, 10, 255],
  orange: [255, 90, 31, 255],
  white: [255, 255, 255, 255],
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

function inRoundedSquare(x, y, size, radius) {
  const edgeX = Math.max(radius, Math.min(size - radius, x));
  const edgeY = Math.max(radius, Math.min(size - radius, y));
  return (x - edgeX) ** 2 + (y - edgeY) ** 2 <= radius ** 2;
}

function distanceToSegment(x, y, startX, startY, endX, endY) {
  const lineX = endX - startX;
  const lineY = endY - startY;
  const lengthSquared = lineX ** 2 + lineY ** 2;
  const projection =
    lengthSquared === 0
      ? 0
      : Math.max(
          0,
          Math.min(
            1,
            ((x - startX) * lineX + (y - startY) * lineY) / lengthSquared
          )
        );
  const closestX = startX + projection * lineX;
  const closestY = startY + projection * lineY;
  return Math.hypot(x - closestX, y - closestY);
}

function samplePixel(x, y, size) {
  if (!inRoundedSquare(x, y, size, size * 0.27)) {
    return COLORS.transparent;
  }

  const centerX = size * 0.5;
  const centerY = size * 0.5;
  const distance = Math.hypot(x - centerX, y - centerY);
  const ringRadius = size * 0.29;
  const ringWidth = size * 0.095;
  const onRing = Math.abs(distance - ringRadius) <= ringWidth / 2;
  const onCenter = distance <= size * 0.065;

  const checkWidth = size * 0.085;
  const onCheck =
    distanceToSegment(
      x,
      y,
      size * 0.33,
      size * 0.51,
      size * 0.45,
      size * 0.63
    ) <=
      checkWidth / 2 ||
    distanceToSegment(
      x,
      y,
      size * 0.45,
      size * 0.63,
      size * 0.7,
      size * 0.37
    ) <=
      checkWidth / 2;

  if (onCheck) {
    return COLORS.white;
  }
  if (onRing || onCenter) {
    return COLORS.orange;
  }
  return COLORS.black;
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

console.log(`Generated One Thing icons: ${SIZES.join(", ")}px`);
