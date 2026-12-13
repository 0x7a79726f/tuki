import type { BaseLayoutProps } from 'fumadocs-ui/layouts/shared';
import { appName, gitConfig } from './shared';

export function baseOptions(): BaseLayoutProps {
    return {
        nav: {
            title: appName,
        },
        links: [
            { text: 'Docs', url: '/docs' },
            { text: 'Compatibility', url: '/compatibility' },
            { text: 'Benchmarks', url: '/benchmarks' },
        ],
        githubUrl: `https://github.com/${gitConfig.user}/${gitConfig.repo}`,
    };
}
