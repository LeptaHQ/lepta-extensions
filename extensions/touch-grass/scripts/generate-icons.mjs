import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SIZES = [16, 32, 48, 128];
const SCALE = 4;

const COLORS = {
  background: [8, 8, 8, 255],
  green: [124, 255, 91, 255],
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

function isInsideRoundedSquare(x, y, size, radius) {
  const edgeX = x < radius ? radius : x > size - radius ? size - radius : x;
  const edgeY = y < radius ? radius : y > size - radius ? size - radius : y;
  return (x - edgeX) ** 2 + (y - edgeY) ** 2 <= radius ** 2;
}

function isInsidePolygon(x, y, points) {
  let inside = false;
  for (let current = 0, previous = points.length - 1; current < points.length; previous = current++) {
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

function isInsideEllipse(x, y, centerX, centerY, radiusX, radiusY) {
  return (
    ((x - centerX) / radiusX) ** 2 + ((y - centerY) / radiusY) ** 2 <= 1
  );
}

function samplePixel(x, y, size) {
  if (!isInsideRoundedSquare(x, y, size, size * 0.27)) {
    return COLORS.transparent;
  }

  const blades = [
    [
      [0.14, 0.8],
      [0.2, 0.2],
      [0.33, 0.8]
    ],
    [
      [0.27, 0.8],
      [0.52, 0.11],
      [0.48, 0.82]
    ],
    [
      [0.43, 0.82],
      [0.77, 0.18],
      [0.61, 0.82]
    ],
    [
      [0.58, 0.83],
      [0.88, 0.34],
      [0.73, 0.84]
    ],
    [
      [0.12, 0.83],
      [0.07, 0.45],
      [0.27, 0.83]
    ]
  ].map((points) => scalePoints(size, points));

  const inGrass =
    blades.some((blade) => isInsidePolygon(x, y, blade)) ||
    isInsideEllipse(x, y, size * 0.5, size * 0.83, size * 0.39, size * 0.14);

  const isHighlight =
    isInsidePolygon(
      x,
      y,
      scalePoints(size, [
        [0.46, 0.75],
        [0.54, 0.23],
        [0.56, 0.76]
      ])
    ) || isInsideEllipse(x, y, size * 0.75, size * 0.2, size * 0.045, size * 0.045);

  if (isHighlight) {
    return COLORS.white;
  }

  if (inGrass) {
    return COLORS.green;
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

console.log(`Generated Touch Grass icons: ${SIZES.join(", ")}px`);
