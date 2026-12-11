import fs from 'node:fs/promises';
import path from 'node:path';

export async function prepare(work) {
    await fs.symlink('original.js', path.join(work, 'alias.js'));
}
