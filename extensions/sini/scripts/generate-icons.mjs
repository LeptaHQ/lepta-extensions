import { mkdir, writeFile } from "node:fs/promises";
import { deflateSync } from "node:zlib";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SIZES = [16, 32, 48, 128];
const SCALE = 4;
const COLORS = {
  background: [9, 8, 15, 255],
  pink: [255, 95, 143, 255],
  violet: [141, 124, 255, 255],
  mint: [94, 230, 196, 255],
  white: [255, 250, 252, 190],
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

function roundedSquare(x, y, size, radius) {
  const edgeX = x < radius ? radius : x > size - radius ? size - radius : x;
  const edgeY = y < radius ? radius : y > size - radius ? size - radius : y;
  return (x - edgeX) ** 2 + (y - edgeY) ** 2 <= radius ** 2;
}

function circle(x, y, centerX, centerY, radius) {
  return (x - centerX) ** 2 + (y - centerY) ** 2 <= radius ** 2;
}

function polygon(x, y, points) {
  let inside = false;
  for (
    let current = 0, previous = points.length - 1;
    current < points.length;
    previous = current++
  ) {
    const [currentX, currentY] = points[current];
    const [previousX, previousY] = points[previous];
    if (
      currentY > y !== previousY > y &&
      x <
        ((previousX - currentX) * (y - currentY)) /
          (previousY - currentY) +
          currentX
    ) {
      inside = !inside;
    }
  }
  return inside;
}

function samplePixel(x, y, size) {
  if (!roundedSquare(x, y, size, size * 0.28)) {
    return COLORS.transparent;
  }

  if (circle(x, y, size * 0.22, size * 0.31, size * 0.075)) {
    return COLORS.violet;
  }
  if (circle(x, y, size * 0.79, size * 0.72, size * 0.075)) {
    return COLORS.mint;
  }

  const ringDistance = Math.abs(
    Math.hypot(x - size * 0.5, y - size * 0.5) - size * 0.31
  );
  if (ringDistance <= size * 0.018) {
    return COLORS.white;
  }

  if (
    polygon(x, y, [
      [size * 0.41, size * 0.31],
      [size * 0.72, size * 0.5],
      [size * 0.41, size * 0.69]
    ])
  ) {
    return COLORS.pink;
  }
  return COLORS.background;
}

function render(size) {
  const highSize = size * SCALE;
  const highPixels = Array.from({ length: highSize * highSize }, (_, index) =>
    samplePixel(
      (index % highSize) + 0.5,
      Math.floor(index / highSize) + 0.5,
      highSize
    )
  );
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    const rowOffset = y * (size * 4 + 1);
    for (let x = 0; x < size; x += 1) {
      const totals = [0, 0, 0, 0];
      for (let sampleY = 0; sampleY < SCALE; sampleY += 1) {
        for (let sampleX = 0; sampleX < SCALE; sampleX += 1) {
          const color =
            highPixels[
              (y * SCALE + sampleY) * highSize + x * SCALE + sampleX
            ];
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
console.log(`Generated Sini icons: ${SIZES.join(", ")}px`);
