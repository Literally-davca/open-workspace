import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const svgPath = new URL("../public/icon.svg", import.meta.url);
const outputPath = new URL("../public/icon-maskable-512.png", import.meta.url);
const svg = readFileSync(svgPath);
await sharp(svg).resize(512, 512).png().toFile(fileURLToPath(outputPath));
