import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** @type {import('next').NextConfig} */
export default {
    images: { unoptimized: true },
    // Static generation runs on Next's worker_threads farm, while Turbopack loaders keep
    // their default child process pool, so the build covers both kinds of worker.
    experimental: { workerThreads: true },
    // The test copies this app into a directory beside the smoke package's node_modules.
    // Pin the root there so Turbopack does not resolve through the Tuki repository's tsconfig.
    turbopack: {
        root: path.join(path.dirname(fileURLToPath(import.meta.url)), '..'),
        rules: {
            '*.txt': { loaders: ['./text-loader.cjs'], as: '*.js' },
        },
    },
};
