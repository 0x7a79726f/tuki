import Link from 'next/link';
import Image from 'next/image';
import {
    InstallCommand,
    CodeDemo,
    CompatibilityPreview,
    BenchmarkPreview,
} from '@/components/home-interactive';
import { NextJsIcon, DiscordJsIcon, OxcIcon, TailwindIcon } from '@/components/home-brand-icons';
import './home.css';

const repository = 'https://github.com/tukijs/tuki';
const basePath = process.env.NEXT_PUBLIC_BASE_PATH || '';

function LampField() {
    return (
        <div className="tuki-field" aria-hidden="true">
            <svg viewBox="0 0 720 250" fill="none" className="tuki-field-lines">
                <defs>
                    <pattern id="field-grid" width="24" height="24" patternUnits="userSpaceOnUse">
                        <path d="M24 0H0V24" stroke="currentColor" strokeOpacity=".075" />
                    </pattern>
                    <mask id="field-mask">
                        <radialGradient id="field-fade">
                            <stop offset="0" stopColor="white" />
                            <stop offset="1" stopColor="black" />
                        </radialGradient>
                        <rect width="720" height="250" fill="url(#field-fade)" />
                    </mask>
                </defs>
                <g mask="url(#field-mask)">
                    <rect width="720" height="250" fill="url(#field-grid)" />
                    <g stroke="currentColor" strokeOpacity=".19">
                        <ellipse cx="360" cy="125" rx="90" ry="56" />
                        <ellipse cx="360" cy="125" rx="140" ry="83" />
                        <ellipse cx="360" cy="125" rx="194" ry="107" />
                        <ellipse cx="360" cy="125" rx="250" ry="134" strokeDasharray="2 7" />
                        <path
                            d="M0 125H720M360 0V250M150 0L570 250M570 0L150 250"
                            strokeDasharray="3 7"
                        />
                    </g>
                </g>
                <g fill="currentColor" opacity=".45">
                    <circle cx="270" cy="125" r="2" />
                    <circle cx="450" cy="125" r="2" />
                    <circle cx="360" cy="42" r="2" />
                    <circle cx="360" cy="208" r="2" />
                </g>
            </svg>
            <div className="tuki-mark">
                <Image
                    src={basePath + '/icon.webp'}
                    alt=""
                    width={132}
                    height={132}
                    unoptimized
                    priority
                />
            </div>
        </div>
    );
}

function Architecture() {
    return (
        <div className="tuki-architecture">
            <div className="tuki-architecture-intro">
                <h2>Built with LibJS and Rust</h2>
                <p>
                    Tuki uses Ladybird's LibJS instead of V8 or JavaScriptCore. The runtime, module
                    loader and host APIs are written in Rust, with Tokio handling asynchronous I/O.
                </p>
                <Link className="tuki-text-link" href="/docs/extensions">
                    Explore the architecture <span aria-hidden="true">↗</span>
                </Link>
            </div>
            <div
                className="tuki-diagram"
                role="img"
                aria-label="JavaScript, TypeScript and npm modules enter Tuki, which integrates the LibJS engine and Tokio asynchronous I/O."
            >
                <div className="tuki-diagram-top">
                    <span>JavaScript</span>
                    <span>TypeScript</span>
                    <span>npm</span>
                </div>
                <svg viewBox="0 0 360 48" preserveAspectRatio="none" aria-hidden="true">
                    <path d="M60 0V24H300V0M180 0V48" />
                    <circle cx="180" cy="24" r="3" />
                </svg>
                <div className="tuki-diagram-core">
                    <strong>Tuki</strong>
                    <small>Modules · Host APIs · Event loop</small>
                </div>
                <svg viewBox="0 0 360 48" preserveAspectRatio="none" aria-hidden="true">
                    <path d="M180 0V24H90V48M180 24H270V48" />
                    <circle cx="180" cy="24" r="3" />
                </svg>
                <div className="tuki-diagram-bottom">
                    <div>
                        <strong>LibJS</strong>
                        <small>JavaScript engine</small>
                    </div>
                    <div>
                        <strong>Tokio</strong>
                        <small>Asynchronous I/O</small>
                    </div>
                </div>
                <div className="tuki-diagram-base">RUST</div>
            </div>
        </div>
    );
}

function FeatureArt({ kind }: { kind: 'typescript' | 'modules' | 'web' | 'embed' }) {
    return (
        <svg className="tuki-feature-art" viewBox="0 0 280 134" fill="none" aria-hidden="true">
            {kind === 'typescript' && (
                <>
                    <rect x="42" y="23" width="110" height="80" rx="4" className="art-surface" />
                    <path d="M42 41H152M54 34H58M63 34H67" className="art-line" />
                    <text x="56" y="60" className="art-code">
                        main.ts
                    </text>
                    <path d="M56 72H120M56 82H101M56 92H111" className="art-line" />
                    <rect x="128" y="44" width="110" height="70" rx="4" className="art-front" />
                    <text x="142" y="65" className="art-code">
                        $ tuki main.ts
                    </text>
                    <text x="142" y="83" className="art-sub">
                        Hello, Tuki!
                    </text>
                    <path d="M142 95H149" className="art-line" />
                </>
            )}
            {kind === 'modules' && (
                <>
                    <path
                        d="M72 30H140V104M208 30H140M72 104H208"
                        className="art-line"
                        strokeDasharray="3 4"
                    />
                    <rect x="22" y="12" width="100" height="36" rx="4" className="art-surface" />
                    <rect x="158" y="12" width="100" height="36" rx="4" className="art-surface" />
                    <rect x="22" y="86" width="100" height="36" rx="4" className="art-surface" />
                    <rect x="158" y="86" width="100" height="36" rx="4" className="art-surface" />
                    <rect x="95" y="49" width="90" height="36" rx="4" className="art-front" />
                    <g textAnchor="middle" className="art-code">
                        <text x="72" y="34">
                            node:fs
                        </text>
                        <text x="208" y="34">
                            node:http
                        </text>
                        <text x="72" y="108">
                            ESM
                        </text>
                        <text x="208" y="108">
                            CommonJS
                        </text>
                        <text x="140" y="71">
                            npm
                        </text>
                    </g>
                </>
            )}
            {kind === 'web' && (
                <>
                    <rect x="22" y="45" width="92" height="44" rx="4" className="art-surface" />
                    <rect x="166" y="45" width="92" height="44" rx="4" className="art-surface" />
                    <path
                        d="M114 56H166M161 51L166 56L161 61M166 78H114M119 73L114 78L119 83"
                        className="art-line"
                    />
                    <g textAnchor="middle" className="art-code">
                        <text x="68" y="70">
                            Request
                        </text>
                        <text x="212" y="70">
                            Response
                        </text>
                    </g>
                    <text x="140" y="32" textAnchor="middle" className="art-sub">
                        fetch()
                    </text>
                    <text x="140" y="108" textAnchor="middle" className="art-sub">
                        ReadableStream
                    </text>
                </>
            )}
            {kind === 'embed' && (
                <>
                    <rect x="42" y="12" width="196" height="110" rx="4" className="art-surface" />
                    <text x="54" y="30" className="art-sub">
                        Your Rust application
                    </text>
                    <rect x="58" y="40" width="164" height="66" rx="4" className="art-front" />
                    <text x="70" y="57" className="art-code">
                        tuki-core
                    </text>
                    <g className="art-surface">
                        <rect x="70" y="68" width="44" height="25" rx="3" />
                        <rect x="118" y="68" width="44" height="25" rx="3" />
                        <rect x="166" y="68" width="44" height="25" rx="3" />
                    </g>
                    <g className="art-sub" textAnchor="middle">
                        <text x="92" y="84">
                            HTTP
                        </text>
                        <text x="140" y="84">
                            FS
                        </text>
                        <text x="188" y="84">
                            Timers
                        </text>
                    </g>
                </>
            )}
        </svg>
    );
}

const features = [
    {
        kind: 'typescript',
        title: 'Run TypeScript directly',
        description:
            'Execute .ts files without a separate transpilation step. Type checking stays in your existing tooling.',
        href: '/docs/modules',
    },
    {
        kind: 'modules',
        title: 'Node.js modules',
        description:
            'Resolve packages from node_modules, load ES modules and CommonJS, and use supported Node.js built-ins.',
        href: '/docs/node-compat',
    },
    {
        kind: 'web',
        title: 'Standard Web APIs',
        description:
            'Fetch, Web Streams, Web Crypto, URL, Blob and workers. Use familiar interfaces in standalone scripts.',
        href: '/docs/networking',
    },
    {
        kind: 'embed',
        title: 'Embed JavaScript in Rust',
        description:
            'Embed tuki-core in Rust, select the extensions you need, or dispatch requests directly to a JavaScript handler.',
        href: '/docs/extensions',
    },
] as const;

const packageExamples = [
    {
        name: 'Next.js',
        Icon: NextJsIcon,
        detail: 'Development, build and production server',
        href: 'https://nextjs.org/',
    },
    {
        name: 'discord.js',
        Icon: DiscordJsIcon,
        detail: 'Gateway connection and bot APIs',
        href: 'https://github.com/tukijs/tuki/blob/main/tests/npm-smoke/discord.mjs',
    },
    {
        name: 'Oxc',
        Icon: OxcIcon,
        detail: 'Parser through its WASI binding',
        href: 'https://github.com/tukijs/tuki/blob/main/tests/npm-smoke/wasi.mjs',
    },
    {
        name: 'Tailwind CSS',
        Icon: TailwindIcon,
        detail: 'Oxide scanner WASI smoke test',
        href: 'https://github.com/tukijs/tuki/blob/main/tests/npm-smoke/wasi.mjs',
    },
] as const;

function PackageExamples() {
    return (
        <section className="tuki-packages" aria-labelledby="packages-title">
            <div className="tuki-section-heading">
                <h2 id="packages-title">Run existing JavaScript packages</h2>
                <p>
                    Selected manual and automated smoke-test workloads. Package support is still in
                    development.
                </p>
            </div>
            <div className="tuki-package-grid">
                {packageExamples.map(({ name, Icon, detail, href }) => (
                    <a className="tuki-package" href={href} key={name}>
                        <Icon />
                        <strong>{name}</strong>
                        <span>{detail}</span>
                    </a>
                ))}
            </div>
            <Link className="tuki-text-link" href="/compatibility/npm">
                Published npm test results <span aria-hidden="true">↗</span>
            </Link>
        </section>
    );
}

export default function HomePage() {
    return (
        <main className="tuki-home">
            <div className="tuki-frame">
                <section className="tuki-hero" aria-labelledby="tuki-title">
                    <LampField />
                    <h1 id="tuki-title">
                        A different engine.
                        <br />
                        Familiar JavaScript.
                    </h1>
                    <p>
                        An open-source JavaScript and TypeScript runtime powered by LibJS and Rust.
                        Run scripts and servers, or embed JavaScript in your Rust application.
                    </p>
                    <div className="tuki-actions">
                        <Link className="tuki-button tuki-primary" href="/docs/getting-started">
                            Get started <span aria-hidden="true">→</span>
                        </Link>
                        <a className="tuki-button tuki-secondary" href={repository}>
                            GitHub <span aria-hidden="true">↗</span>
                        </a>
                    </div>
                    <InstallCommand />
                </section>
                <section className="tuki-demo-section" aria-label="Runtime examples">
                    <CodeDemo />
                </section>
                <PackageExamples />
                <Architecture />
                <section className="tuki-features" aria-labelledby="feature-title">
                    <div className="tuki-section-heading">
                        <h2 id="feature-title">Run or embed JavaScript</h2>
                    </div>
                    <div className="tuki-feature-grid">
                        {features.map((feature) => (
                            <article
                                key={feature.kind}
                                className={`tuki-feature tuki-feature-${feature.kind}`}
                            >
                                <FeatureArt kind={feature.kind} />
                                <div>
                                    <h3>{feature.title}</h3>
                                    <p>{feature.description}</p>
                                    <Link className="tuki-text-link" href={feature.href}>
                                        Read the docs <span aria-hidden="true">↗</span>
                                    </Link>
                                </div>
                            </article>
                        ))}
                    </div>
                </section>
                <section className="tuki-compat-section" aria-labelledby="compat-title">
                    <div className="tuki-section-heading">
                        <h2 id="compat-title">Compatibility</h2>
                        <p>
                            Track published Node.js, Web Platform and npm test results, including
                            failures and tests that have not run.
                        </p>
                    </div>
                    <CompatibilityPreview />
                    <div className="tuki-report-links">
                        <Link className="tuki-text-link" href="/compatibility">
                            All compatibility reports <span aria-hidden="true">↗</span>
                        </Link>
                    </div>
                </section>
                <section className="tuki-benchmarks" aria-labelledby="benchmarks-title">
                    <div className="tuki-section-heading">
                        <h2 id="benchmarks-title">Benchmarks</h2>
                        <p>Compare release binaries using published workload measurements.</p>
                    </div>
                    <BenchmarkPreview />
                    <div className="tuki-report-links">
                        <Link className="tuki-text-link" href="/benchmarks">
                            All benchmarks <span aria-hidden="true">↗</span>
                        </Link>
                        <Link className="tuki-text-link" href="/docs/benchmarks">
                            Methodology <span aria-hidden="true">↗</span>
                        </Link>
                    </div>
                </section>
                <section className="tuki-project">
                    <div>
                        <h2>Open source</h2>
                        <p>
                            Tuki is an independent, MIT-licensed project. It is experimental and is
                            not a security sandbox. Try it locally, report issues, or contribute on
                            GitHub.
                        </p>
                    </div>
                    <div className="tuki-actions">
                        <a
                            className="tuki-button tuki-primary"
                            href={repository + '/blob/main/CONTRIBUTING.md'}
                        >
                            Contribute <span aria-hidden="true">↗</span>
                        </a>
                        <a className="tuki-button tuki-secondary" href={repository + '/releases'}>
                            Releases <span aria-hidden="true">↗</span>
                        </a>
                    </div>
                </section>
                <footer className="tuki-footer">
                    <Link href="/" className="tuki-footer-brand">
                        <Image
                            src={basePath + '/icon.webp'}
                            alt=""
                            width={24}
                            height={24}
                            unoptimized
                        />{' '}
                        Tuki
                    </Link>
                    <div>
                        <Link href="/docs">Docs</Link>
                        <Link href="/compatibility">Compatibility</Link>
                        <Link href="/benchmarks">Benchmarks</Link>
                        <a href={repository}>GitHub</a>
                    </div>
                    <span>MIT License</span>
                </footer>
            </div>
        </main>
    );
}
