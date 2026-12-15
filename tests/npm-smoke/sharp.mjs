import sharp from "sharp";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";

await mkdir(import.meta.dirname + "/sharp", { recursive: true });

console.log("Versions:", sharp.versions);
console.log("Concurrency:", sharp.concurrency());

const png = await sharp({
    create: {
        width: 512,
        height: 512,
        channels: 4,
        background: "#6366f1",
    },
})
    .png()
    .toBuffer();

assert.ok(Buffer.isBuffer(png));
console.log("[PASS] Image creation");

const metadata = await sharp(png).metadata();

assert.equal(metadata.width, 512);
assert.equal(metadata.height, 512);
console.log("[PASS] Metadata extraction");

await sharp(png)
    .resize(256, 256)
    .webp({ quality: 80 })
    .toFile(import.meta.dirname + "/sharp/sharp-resized.webp");

console.log("[PASS] Resize and WebP encoding");

const { data, info } = await sharp(png)
    .resize(128, 128)
    .raw()
    .toBuffer({ resolveWithObject: true });

assert.equal(data.length, 128 * 128 * info.channels);
console.log("[PASS] Raw pixel extraction");

await sharp(png)
    .rotate(90)
    .blur(2)
    .grayscale()
    .jpeg({ quality: 90 })
    .toFile(import.meta.dirname + "/sharp/sharp-processed.jpg");

console.log("[PASS] Image transformations");

const results = await Promise.all(
    Array.from({ length: 16 }, (_, i) =>
        sharp(png)
            .resize(64 + i, 64 + i)
            .png()
            .toBuffer()
    )
);

assert.equal(results.length, 16);
assert.ok(results.every((result) => result.length > 0));
console.log("[PASS] Concurrent image processing");

const chunks = [];

const pipeline = sharp()
    .resize(128, 128)
    .png();

pipeline.end(png);

for await (const chunk of pipeline) {
    chunks.push(chunk);
}

assert.ok(Buffer.concat(chunks).length > 0);
console.log("[PASS] Stream processing");

console.log("[PASS] All sharp tests");