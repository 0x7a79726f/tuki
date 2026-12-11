import fs from 'node:fs/promises';
import path from 'node:path';

export async function prepare(work) {
    await fs.symlink('.pnpm/a@1/node_modules/a', path.join(work, 'node_modules/a'));
    await fs.symlink(
        '../../b@1/node_modules/b',
        path.join(work, 'node_modules/.pnpm/a@1/node_modules/b'),
    );
    await fs.symlink('.pnpm/a@1/node_modules/a', path.join(work, 'node_modules/alias'));
}
