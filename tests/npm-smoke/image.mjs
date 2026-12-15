import { Transformer } from "@napi-rs/image";
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";

const width = 512;
const height = 512;
const pixels = new Uint8Array(width * height * 4);

for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;

        pixels[i] = x % 256;
        pixels[i + 1] = y % 256;
        pixels[i + 2] = 128;
        pixels[i + 3] = 255;
    }
}

const png = await Transformer
    .fromRgbaPixels(pixels, width, height)
    .png();

assert.ok(png.length > 0);
await writeFile("image-original.png", png);
console.log("[PASS] Raw RGBA to PNG");

const metadata = await new Transformer(png).metadata();

assert.equal(metadata.width, 512);
assert.equal(metadata.height, 512);
console.log("[PASS] Metadata extraction");

const webp = await new Transformer(png)
    .resize(256, 256)
    .webp(80);

await writeFile("image-resized.webp", webp);

const resized = await new Transformer(webp).metadata();

assert.equal(resized.width, 256);
assert.equal(resized.height, 256);
console.log("[PASS] Resize and WebP encoding");

const results = await Promise.all(
    Array.from({ length: 8 }, () =>
        new Transformer(png).resize(128, 128).jpeg(85)
    )
);

assert.ok(results.every((result) => result.length > 0));
console.log("[PASS] Concurrent image processing");

console.log("[PASS] All @napi-rs/image tests");