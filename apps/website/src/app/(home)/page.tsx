import Link from 'next/link';
import {
    InstallCommand,
    CodeDemo,
    CompatibilityPreview,
    BenchmarkPreview,
} from '@/components/home-interactive';
import { NextJsIcon, DiscordJsIcon, OxcIcon, TailwindIcon } from '@/components/home-brand-icons';
import { Lamp } from '@/components/lamp';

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
                        <h1 id="tuki-title">
                            Run JavaScript.<span>Embed in Rust.</span>
                        </h1>
                        <p>
                            Tuki runs JavaScript and TypeScript on Ladybird's LibJS engine. Use
                            Node.js packages from the CLI or embed Tuki in your Rust application.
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
                    <Lamp />
                </section>

                <section className="tuki-examples" aria-labelledby="examples-title">
                    <div className="tuki-example-intro">
                        <h2 id="examples-title">Try the runtime</h2>
                        <p>
                            Save the HTTP example as <code>server.ts</code> and run{' '}
                            <code>tuki server.ts</code>. Open <code>localhost:3000</code> to see the
                            response.
                        </p>
                        <Link className="tuki-text-link" href="/docs/getting-started">
                            Follow the quickstart <span aria-hidden="true">→</span>
                        </Link>
                    </div>
                    <CodeDemo />
                </section>

                <section className="tuki-packages" aria-labelledby="packages-title">
                    <div>
                        <h2 id="packages-title">Node.js packages</h2>
                        <p>
                            Tested with real projects and packages. Node.js compatibility is still
                            in development.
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
                        <h2 id="project-title">Built on LibJS</h2>
                        <p>
                            Tuki runs on the same JavaScript engine as the Ladybird browser. The
                            <Link className="tuki-text-link" href="/docs/architecture">
                                Rust runtime
                            </Link>{' '}
                            uses Tokio for asynchronous I/O.
                        </p>
                        <Link className="tuki-text-link" href="/docs/libjs">
                            Engine integration →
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
            </div>
        </main>
    );
}
