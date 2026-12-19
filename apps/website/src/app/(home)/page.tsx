import Link from 'next/link';
import {
    InstallCommand,
    CodeDemo,
    CompatibilityPreview,
    BenchmarkPreview,
} from '@/components/home-interactive';
import { NextJsIcon, DiscordJsIcon, OxcIcon, TailwindIcon } from '@/components/home-brand-icons';
import './home.css';

const repository = 'https://github.com/tukijs/tuki';

const guides = [
    {
        title: 'Run an existing project',
        description: 'Use your existing package manager and run scripts with Tuki.',
        links: [
            ['Package scripts', '/docs/getting-started#package-scripts'],
            ['Module loading', '/docs/modules'],
            ['Node.js compatibility', '/docs/node-compat'],
        ],
    },
    {
        title: 'Build a server',
        description:
            'Serve HTTP using Request and Response, connect to other services, or handle WebSocket connections.',
        links: [
            ['HTTP server', '/docs/http'],
            ['WebSocket', '/docs/websocket'],
            ['Fetch', '/docs/fetch'],
        ],
    },
    {
        title: 'Embed the runtime',
        description:
            'Use the Rust API to run JavaScript in your application and choose which extensions to install.',
        links: [
            ['Rust embedding', '/docs/getting-started#embedding'],
            ['Extensions', '/docs/extensions'],
            ['Embedded Fetch', '/docs/embedded-fetch'],
        ],
    },
] as const;

const packages = [
    { name: 'Next.js', Icon: NextJsIcon, detail: 'Dev, build and start' },
    { name: 'discord.js', Icon: DiscordJsIcon, detail: 'Bot and gateway APIs' },
    { name: 'Oxc', Icon: OxcIcon, detail: 'WASI parser binding' },
    { name: 'Tailwind CSS', Icon: TailwindIcon, detail: 'Oxide WASI binding' },
] as const;

export default function HomePage() {
    return (
        <main className="tuki-home">
            <div className="tuki-frame">
                <section className="tuki-hero" aria-labelledby="tuki-title">
                    <div className="tuki-intro">
                        <h1 id="tuki-title">JavaScript and TypeScript, powered by LibJS.</h1>
                        <p>
                            Tuki is an open-source runtime written in Rust. Run scripts, build
                            servers, use Node.js packages, or embed the runtime in your Rust
                            application.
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
                    </div>
                    <CodeDemo />
                </section>

                <section className="tuki-packages" aria-labelledby="packages-title">
                    <div>
                        <h2 id="packages-title">Existing packages</h2>
                        <p>
                            Selected manual and automated smoke tests. Compatibility is still in
                            development.
                        </p>
                        <Link className="tuki-text-link" href="/compatibility/npm">
                            npm test results <span aria-hidden="true">→</span>
                        </Link>
                    </div>
                    <ul className="tuki-package-list">
                        {packages.map(({ name, Icon, detail }) => (
                            <li key={name}>
                                <Icon />
                                <div>
                                    <strong>{name}</strong>
                                    <span>{detail}</span>
                                </div>
                            </li>
                        ))}
                    </ul>
                </section>

                <section className="tuki-guides" aria-labelledby="guides-title">
                    <div className="tuki-section-heading">
                        <h2 id="guides-title">Documentation</h2>
                        <Link className="tuki-text-link" href="/docs">
                            All docs <span aria-hidden="true">→</span>
                        </Link>
                    </div>
                    <div className="tuki-guide-list">
                        {guides.map((guide) => (
                            <article key={guide.title}>
                                <h3>{guide.title}</h3>
                                <p>{guide.description}</p>
                                <ul>
                                    {guide.links.map(([label, href]) => (
                                        <li key={href}>
                                            <Link href={href}>
                                                {label} <span aria-hidden="true">→</span>
                                            </Link>
                                        </li>
                                    ))}
                                </ul>
                            </article>
                        ))}
                    </div>
                </section>

                <section className="tuki-section" aria-labelledby="benchmarks-title">
                    <div className="tuki-section-heading">
                        <div>
                            <h2 id="benchmarks-title">HTTP performance</h2>
                            <p>
                                Published release measurements, using each runtime's native HTTP
                                API.
                            </p>
                        </div>
                        <Link className="tuki-text-link" href="/benchmarks">
                            All benchmarks <span aria-hidden="true">→</span>
                        </Link>
                    </div>
                    <BenchmarkPreview />
                    <Link className="tuki-text-link" href="/docs/benchmarks">
                        Benchmark methodology →
                    </Link>
                </section>

                <section className="tuki-section" aria-labelledby="compat-title">
                    <div className="tuki-section-heading">
                        <div>
                            <h2 id="compat-title">Compatibility</h2>
                            <p>
                                Results from upstream Node.js and Web Platform Tests, plus selected
                                npm packages.
                            </p>
                        </div>
                        <Link className="tuki-text-link" href="/compatibility">
                            All reports <span aria-hidden="true">→</span>
                        </Link>
                    </div>
                    <CompatibilityPreview />
                </section>

                <section className="tuki-project" aria-labelledby="project-title">
                    <div>
                        <h2 id="project-title">Built with LibJS and Tokio</h2>
                        <p>
                            Tuki uses Ladybird's JavaScript engine. Rust handles the module loader,
                            native APIs and event loop, while Tokio handles asynchronous I/O.
                        </p>
                        <Link className="tuki-text-link" href="/docs/architecture">
                            Runtime architecture →
                        </Link>
                    </div>
                    <div>
                        <h2>Open source, MIT licensed</h2>
                        <p>
                            Tuki is an independent, experimental project. It is not a security
                            sandbox. Contributions and bug reports are welcome.
                        </p>
                        <a
                            className="tuki-text-link"
                            href={repository + '/blob/main/CONTRIBUTING.md'}
                        >
                            Contribute ↗
                        </a>
                    </div>
                </section>
                <footer className="tuki-footer">
                    <Link href="/">Tuki</Link>
                    <nav aria-label="Footer">
                        <Link href="/docs">Docs</Link>
                        <Link href="/compatibility">Compatibility</Link>
                        <Link href="/benchmarks">Benchmarks</Link>
                        <a href={repository + '/releases'}>Releases</a>
                        <a href={repository}>GitHub</a>
                    </nav>
                    <span>MIT License</span>
                </footer>
            </div>
        </main>
    );
}
