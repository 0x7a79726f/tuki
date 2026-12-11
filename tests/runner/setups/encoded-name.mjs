import fs from 'node:fs/promises';
import path from 'node:path';

export async function prepare(work) {
    await fs.rename(path.join(work, 'encoded-name.mjs'), path.join(work, 'space ü #?.mjs'));
}
