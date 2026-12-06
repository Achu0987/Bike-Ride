// node tools/make-icons.mjs  (needs: npm i sharp)  -> icons/*.png
import sharp from "sharp"; import fs from "fs";
const svg = fs.readFileSync("icons/icon.svg");
for (const s of [192, 512]) await sharp(svg).resize(s, s).png().toFile(`icons/icon-${s}.png`);
await sharp(svg).resize(180, 180).png().toFile("icons/apple-touch-icon.png");
// maskable: art inside the safe zone
const inner = await sharp(svg).resize(360, 360).png().toBuffer();
await sharp({ create: { width: 512, height: 512, channels: 4, background: "#2a1030" } }).composite([{ input: inner, gravity: "center" }]).png().toFile("icons/maskable-512.png");
