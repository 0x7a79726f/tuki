import fs from 'node:fs';
import path from 'node:path';
const source = process.argv[2];
if (!source) throw new Error('Usage: tuki check.mjs <corpus.json>');
const corpus = JSON.parse(fs.readFileSync(source, 'utf8'));
const nocase = process.platform === 'darwin' || process.platform === 'win32';
let comparisons = 0;
let failures = 0;
for (const [input, pattern, expected] of corpus) {
    for (const [index, flavor] of [
        [nocase ? 1 : 0, 'posix'],
        [nocase ? 3 : 2, 'win32'],
    ]) {
        comparisons++;
        const actual = path[flavor].matchesGlob(input, pattern);
        if (actual !== (expected[index] === '1')) {
            if (++failures <= 8)
                console.error(JSON.stringify([input, pattern, flavor, actual, expected]));
        }
    }
}
console.log(JSON.stringify({ cases: corpus.length, comparisons, failures }));
if (failures) process.exitCode = 1;
