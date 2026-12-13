import { createMDX } from 'fumadocs-mdx/next';

const withMDX = createMDX();

/** @type {import('next').NextConfig} */
const config = {
    output: 'export',
    reactStrictMode: true,
    experimental: { cpus: 1 },
};

export default withMDX(config);
