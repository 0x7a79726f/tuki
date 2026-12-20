import Image from 'next/image';
import type { BaseLayoutProps } from 'fumadocs-ui/layouts/shared';
import { appName, gitConfig } from './shared';

export function baseOptions(): BaseLayoutProps {
    return {
        nav: {
            title: (
                <span className="tuki-wordmark">
                    <span className="tuki-wordmark-icon">
                        <Image
                            src={(process.env.NEXT_PUBLIC_BASE_PATH || '') + '/icon.webp'}
                            alt=""
                            width={40}
                            height={40}
                            unoptimized
                        />
                    </span>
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
