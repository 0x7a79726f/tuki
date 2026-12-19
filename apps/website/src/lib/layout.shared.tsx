import Image from 'next/image';
import type { BaseLayoutProps } from 'fumadocs-ui/layouts/shared';
import { appName, gitConfig } from './shared';

export function baseOptions(): BaseLayoutProps {
    return {
        nav: {
            title: (
                <span className="flex items-center gap-2">
                    <Image
                        src={(process.env.NEXT_PUBLIC_BASE_PATH || '') + '/icon.webp'}
                        alt=""
                        width={25}
                        height={25}
                        className="rounded-sm"
                        unoptimized
                    />
                    {appName}
                </span>
            ),
        },
        links: [
            { text: 'Docs', url: '/docs' },
            { text: 'Compatibility', url: '/compatibility' },
            { text: 'Benchmarks', url: '/benchmarks' },
        ],
        githubUrl: `https://github.com/${gitConfig.user}/${gitConfig.repo}`,
    };
}
