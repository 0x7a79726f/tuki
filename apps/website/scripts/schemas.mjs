// Writes the JSON schemas in public/schemas from the Zod schemas in src/schemas.
// With --check, fails instead when a written schema is out of date.
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { config } from '../src/schemas/tuki.mts';

const schemas = [{ schema: config, file: '../public/schemas/tuki.json' }];
const check = process.argv.includes('--check');
let stale = false;

for (const { schema, file } of schemas) {
    const filename = fileURLToPath(new URL(file, import.meta.url));
    const json = z.toJSONSchema(schema, { target: 'draft-7' });
    const text = `${JSON.stringify(json, null, 2)}\n`;

    if (!check) {
        await fs.writeFile(filename, text);
        continue;
    }

    const current = await fs.readFile(filename, 'utf8').catch(() => null);

    if (current !== text) {
        console.error(`${filename} is out of date. Run pnpm --dir apps/website schemas:generate.`);
        stale = true;
    }
}

if (stale) {
    process.exitCode = 1;
}
