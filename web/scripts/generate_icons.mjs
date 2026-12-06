// Generates the PNG app icons in public/icons from the SVGs in icons/.
// Run with: npm run icons
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const WEB_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE_DIR = join(WEB_DIR, "icons");
const OUTPUT_DIR = join(WEB_DIR, "public", "icons");

const ICON_JOBS = [
  { source: "icon.svg", output: "icon_192.png", size: 192 },
  { source: "icon.svg", output: "icon_512.png", size: 512 },
  { source: "icon_maskable.svg", output: "icon_maskable_512.png", size: 512 },
  // iOS ignores transparency and rounds corners itself, so use the full-bleed maskable art.
  { source: "icon_maskable.svg", output: "apple_touch_icon.png", size: 180 },
];

async function generate_icons() {
  await mkdir(OUTPUT_DIR, { recursive: true });
  for (const job of ICON_JOBS) {
    const svg = await readFile(join(SOURCE_DIR, job.source));
    await sharp(svg, { density: 384 }).resize(job.size, job.size).png().toFile(join(OUTPUT_DIR, job.output));
    console.log(`wrote public/icons/${job.output} (${job.size}x${job.size})`);
  }
  await copyFile(join(SOURCE_DIR, "icon.svg"), join(OUTPUT_DIR, "favicon.svg"));
  console.log("wrote public/icons/favicon.svg");
}

generate_icons().catch((error) => {
  console.error(error);
  process.exit(1);
});
