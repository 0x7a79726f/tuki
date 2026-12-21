'use client';

import Image from 'next/image';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import { ThemeSwitch } from 'fumadocs-ui/layouts/shared/slots/theme-switch';
import { useSearchContext } from 'fumadocs-ui/contexts/search';

const repository = 'https://github.com/tukijs/tuki';

const links = [
    ['Docs', '/docs'],
    ['Compatibility', '/compatibility'],
    ['Benchmarks', '/benchmarks'],
    ['Releases ↗', repository + '/releases'],
];

export function Wordmark() {
    return (
        <Link className="tuki-wordmark" href="/">
            <Image
                src={(process.env.NEXT_PUBLIC_BASE_PATH || '') + '/lamp.svg'}
                width={31}
                height={38}
                alt=""
                unoptimized
            />
            Tuki
        </Link>
    );
}

export function GithubIcon() {
    return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M12 .3a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2.3c-3.3.7-4-1.4-4-1.4-.6-1.4-1.4-1.8-1.4-1.8-1.1-.8.1-.8.1-.8 1.2.1 1.9 1.3 1.9 1.3 1.1 1.9 2.8 1.4 3.5 1 .1-.8.4-1.3.8-1.6-2.7-.3-5.5-1.3-5.5-6 0-1.3.5-2.4 1.3-3.2-.1-.3-.6-1.5.1-3.2 0 0 1-.3 3.3 1.2a11 11 0 0 1 6 0c2.3-1.5 3.3-1.2 3.3-1.2.7 1.7.2 2.9.1 3.2.8.8 1.3 1.9 1.3 3.2 0 4.7-2.8 5.7-5.5 6 .4.4.8 1.1.8 2.2v3.4c0 .3.2.7.8.6A12 12 0 0 0 12 .3Z" />
        </svg>
    );
}

export function Navigation() {
    const pathname = usePathname();
    const { setOpenSearch, hotKey } = useSearchContext();
    const [open, setOpen] = useState(false);

    return (
        <header
            className="masthead"
            onKeyDown={(event) => {
                if (event.key === 'Escape') setOpen(false);
            }}
        >
            <div className="frame">
                <Wordmark />
                <button
                    className="menu-toggle"
                    aria-expanded={open}
                    aria-controls="primary"
                    onClick={() => setOpen(!open)}
                >
                    Menu
                </button>
                <nav id="primary" aria-label="Main" data-open={open}>
                    {links.map(([name, href]) => (
                        <Link
                            key={href}
                            href={href}
                            onClick={() => setOpen(false)}
                            data-active={pathname.startsWith(href)}
                        >
                            {name}
                        </Link>
                    ))}
                </nav>
                <button
                    className="find"
                    aria-label="Search documentation"
                    onClick={() => {
                        setOpen(false);
                        setOpenSearch(true);
                    }}
                >
                    <svg
                        width="18"
                        height="18"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        aria-hidden="true"
                    >
                        <circle cx="10" cy="10" r="7" />
                        <path d="m16 16 6 6" />
                    </svg>
                    <span>Search docs</span>
                    <kbd>{hotKey.map((key) => key.display)}</kbd>
                </button>
                <a href={repository} aria-label="GitHub">
                    <GithubIcon />
                </a>
                <ThemeSwitch mode="light-dark-system" />
            </div>
        </header>
    );
}
