import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SIZES = [16, 32, 48, 128];
const SCALE = 4;

const COLORS = {
  transparent: [0, 0, 0, 0],
  background: [16, 13, 25, 255],
  backTab: [81, 65, 113, 255],
  violet: [172, 145, 255, 255],
  leaf: [142, 212, 158, 255],
  leafLight: [169, 226, 181, 255],
  white: [248, 245, 255, 255]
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

function isInsideRoundedRect(x, y, left, top, width, height, radius) {
  if (x < left || x > left + width || y < top || y > top + height) {
    return false;
  }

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
  return (x - edgeX) ** 2 + (y - edgeY) ** 2 <= radius ** 2;
}

function isInsideRotatedEllipse(
  x,
  y,
  centerX,
  centerY,
  radiusX,
  radiusY,
  rotation
) {
  const cosine = Math.cos(rotation);
  const sine = Math.sin(rotation);
  const shiftedX = x - centerX;
  const shiftedY = y - centerY;
  const rotatedX = shiftedX * cosine + shiftedY * sine;
  const rotatedY = -shiftedX * sine + shiftedY * cosine;
  return (rotatedX / radiusX) ** 2 + (rotatedY / radiusY) ** 2 <= 1;
}

function samplePixel(x, y, size) {
  if (!isInsideRoundedRect(x, y, 0, 0, size, size, size * 0.25)) {
    return COLORS.transparent;
  }

  const backTab = isInsideRoundedRect(
    x,
    y,
    size * 0.19,
    size * 0.19,
    size * 0.55,
    size * 0.43,
    size * 0.1
  );
  const frontTab = isInsideRoundedRect(
    x,
    y,
    size * 0.27,
    size * 0.28,
    size * 0.57,
    size * 0.47,
    size * 0.11
  );
  const screen = isInsideRoundedRect(
    x,
    y,
    size * 0.34,
    size * 0.35,
    size * 0.43,
    size * 0.33,
    size * 0.065
  );
  const stem =
    x >= size * 0.52 &&
    x <= size * 0.58 &&
    y >= size * 0.42 &&
    y <= size * 0.78;
  const leftLeaf = isInsideRotatedEllipse(
    x,
    y,
    size * 0.46,
    size * 0.49,
    size * 0.13,
    size * 0.065,
    Math.PI / 4
  );
  const rightLeaf = isInsideRotatedEllipse(
    x,
    y,
    size * 0.66,
    size * 0.43,
    size * 0.13,
    size * 0.06,
    -Math.PI / 4
  );
  const highlight =
    (x - size * 0.72) ** 2 + (y - size * 0.38) ** 2 <= (size * 0.025) ** 2;

  if (highlight) {
    return COLORS.white;
  }
  if (rightLeaf) {
    return COLORS.leafLight;
  }
  if (leftLeaf || stem) {
    return COLORS.leaf;
  }
  if (screen) {
    return COLORS.background;
  }
  if (frontTab) {
    return COLORS.violet;
  }
  if (backTab) {
    return COLORS.backTab;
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

console.log(`Generated Tab Garden icons: ${SIZES.join(", ")}px`);
