import { createCanvas, loadImage } from '@napi-rs/canvas';
import { writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const canvas = createCanvas(800, 400);
const ctx = canvas.getContext('2d');

console.log('[PASS] Native addon loaded');

// Background
ctx.fillStyle = '#18181b';
ctx.fillRect(0, 0, 800, 400);

// Gradient
const gradient = ctx.createLinearGradient(0, 0, 800, 400);
gradient.addColorStop(0, '#6366f1');
gradient.addColorStop(1, '#ec4899');

ctx.fillStyle = gradient;
ctx.fillRect(40, 40, 720, 320);

console.log('[PASS] Gradient rendering');

// Shapes
ctx.fillStyle = '#ffffff';
ctx.beginPath();
ctx.arc(400, 140, 50, 0, Math.PI * 2);
ctx.fill();

console.log('[PASS] Shape rendering');

// Text
ctx.fillStyle = '#ffffff';
ctx.font = 'bold 48px sans-serif';
ctx.textAlign = 'center';
ctx.fillText('Hello from Tuki!', 400, 260);

ctx.font = '20px sans-serif';
ctx.fillText('Rendered using @napi-rs/canvas', 400, 300);

console.log('[PASS] Text rendering');
console.log('Text metrics:', ctx.measureText('Tuki').width);

// Pixel manipulation
ctx.fillStyle = '#ff0000';
ctx.fillRect(0, 0, 10, 10);

const pixel = ctx.getImageData(5, 5, 1, 1);

assert.deepEqual(Array.from(pixel.data), [255, 0, 0, 255]);

console.log('[PASS] Pixel manipulation');

// Synchronous PNG encoding
const syncPng = canvas.toBuffer('image/png');

assert.ok(Buffer.isBuffer(syncPng));
assert.equal(syncPng.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');

console.log('[PASS] Synchronous PNG encoding');

// Asynchronous PNG encoding
const start = performance.now();
const png = await canvas.encode('png');

console.log(
    '[PASS] Async PNG encoding:',
    png.length,
    'bytes in',
    (performance.now() - start).toFixed(2),
    'ms',
);

await writeFile(import.meta.dirname + '/canvas/tuki-canvas.png', png);

// Image decoding
const image = await loadImage(png);

assert.equal(image.width, 800);
assert.equal(image.height, 400);

console.log('[PASS] Image decoding');

// Image scaling
const thumbnail = createCanvas(200, 100);
const thumbnailCtx = thumbnail.getContext('2d');

thumbnailCtx.drawImage(image, 0, 0, 200, 100);

await writeFile(import.meta.dirname + '/canvas/tuki-thumbnail.png', await thumbnail.encode('png'));

console.log('[PASS] Image scaling');

// Other encoding formats
for (const format of ['jpeg', 'webp']) {
    const data = await canvas.encode(format);

    assert.ok(Buffer.isBuffer(data));
    assert.ok(data.length > 0);

    console.log(`[PASS] ${format} encoding:`, data.length, 'bytes');
}

// Concurrent native asynchronous operations
const results = await Promise.all(Array.from({ length: 10 }, () => canvas.encode('png')));

assert.ok(results.every((data) => data.equals(png)));

console.log('[PASS] Concurrent encoding');
console.log('All canvas tests passed.');
