import type { Metadata } from 'next';

export const suites = {
    web: {
        title: 'Web standards',
        suite: 'wpt',
        description:
            'The complete pinned WPT inventory, projected onto a standalone JavaScript runtime.',
    },
    node: {
        title: 'Node.js compatibility',
        suite: 'node',
        description: 'The pinned Node.js test suite, including APIs Tuki has not implemented.',
    },
    npm: {
        title: 'npm package smoke tests',
        suite: 'npm',
        description:
            'Selected pinned packages. These tests do not measure compatibility with the npm ecosystem.',
    },
} as const;

export const reports = {
    ...suites,
    benchmarks: {
        title: 'Benchmarks',
        description: 'Compare Tuki, Node.js, Bun and Deno on the same CI runner.',
    },
    compatibility: {
        title: 'Compatibility',
        description: 'Explore test results for Node.js APIs, web standards and npm packages.',
    },
};

export function reportMetadata(key: keyof typeof reports): Metadata {
    const { title, description } = reports[key];
    const images = ['/og/reports/' + key + '/image.png'];
    if (!process.env.NEXT_PUBLIC_SITE_URL) return { title, description };
    return {
        title,
        description,
        openGraph: { title, description, siteName: 'Tuki', images },
        twitter: { card: 'summary_large_image', title, description, images },
    };
}

export function reportDate(value: string) {
    return (
        new Date(value).toLocaleString('en-US', {
            dateStyle: 'medium',
            timeStyle: 'short',
            timeZone: 'UTC',
        }) + ' UTC'
    );
}
