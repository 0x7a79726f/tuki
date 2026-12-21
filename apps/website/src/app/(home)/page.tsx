import { Globe2 } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { InstallCommand, CodeDemo, RustExample } from '@/components/home-interactive';
import { NextJsIcon, DiscordJsIcon, OxcIcon, TailwindIcon } from '@/components/home-brand-icons';
import { GithubIcon } from '@/components/navigation';
import { Painting } from '@/components/painting';

const capabilities = [
    [
        'TypeScript',
        'Run .ts files directly. Tuki removes type annotations without type checking.',
        '/docs/modules',
        'typescript',
    ],
    [
        'Node.js compatibility',
        'Load npm packages from node_modules and use supported built-ins and Node-API addons.',
        '/docs/node-compat',
        'nodedotjs',
    ],
    [
        'Web APIs',
        'Handle HTTP requests with Fetch APIs, open WebSockets or work directly with TCP and TLS.',
        '/docs/http',
        'web',
    ],
    [
        'Rust embedding',
        'Create a runtime in your application and choose which APIs to expose.',
        '/docs/extensions',
        'rust',
    ],
];

const packages = [
    { name: 'Next.js', Icon: NextJsIcon, detail: 'Dev, build and start' },
    { name: 'discord.js', Icon: DiscordJsIcon, detail: 'Guild /ping command' },
    { name: 'Oxc', Icon: OxcIcon, detail: 'WASI parser binding' },
    { name: 'Tailwind CSS', Icon: TailwindIcon, detail: 'Oxide candidate scanning via WASI' },
] as const;

export default function HomePage() {
    return (
        <main className="tuki-home">
            <section className="tuki-hero">
                <div className="himalayas" aria-hidden="true" />
                <div className="frame">
                    <h1>
                        A JavaScript runtime
                        <br />
                        powered by <em>LibJS.</em>
                    </h1>
                    <p>
                        Tuki runs JavaScript and TypeScript on the same engine as the Ladybird
                        browser. Run it from the command line or embed it in Rust.
                    </p>
                    <div className="tuki-actions">
                        <Link className="tuki-button tuki-primary" href="/docs">
                            Get started <span aria-hidden="true">→</span>
                        </Link>
                        <a
                            className="tuki-button tuki-secondary"
                            href="https://github.com/tukijs/tuki"
                        >
                            <GithubIcon />
                            GitHub
                        </a>
                    </div>
                    <InstallCommand />
                </div>
            </section>
            <div className="frame">
                <section className="features" aria-label="Runtime capabilities">
                    {capabilities.map(([title, description, href, icon]) => (
                        <Link key={title} href={href}>
                            {icon === 'web' ? (
                                <Globe2 size={36} strokeWidth={1.75} aria-hidden="true" />
                            ) : (
                                <Image
                                    src={`${process.env.NEXT_PUBLIC_BASE_PATH || ''}/${icon}.svg`}
                                    width={36}
                                    height={36}
                                    alt=""
                                    unoptimized
                                />
                            )}
                            <h2>{title}</h2>
                            <p>{description}</p>
                        </Link>
                    ))}
                </section>
                <CodeDemo />
                <section className="split">
                    <div>
                        <h2>From the npm ecosystem</h2>
                        <p>
                            These project fixtures exercise specific features. Other versions and
                            code paths may behave differently.
                        </p>
                        <Link href="/compatibility/npm">Explore package tests →</Link>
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
                <section className="split embedding">
                    <Painting name="window" />
                    <div>
                        <h2>JavaScript inside Rust</h2>
                        <p>
                            LibJS executes your code. Tuki drives the event loop and uses Tokio for
                            asynchronous I/O. Inside a Tokio task on the owning thread, load a
                            script with the standard runtime.
                        </p>
                        <RustExample />
                        <Link href="/docs/extensions">Embed Tuki →</Link>
                        <Link href="/docs/architecture">Runtime architecture →</Link>
                    </div>
                </section>
                <section className="project">
                    <h2>Project status</h2>
                    <p>
                        Tuki is experimental. Node.js and Web API support is incomplete. Tuki is not
                        a sandbox for untrusted code.
                    </p>
                    <Link href="/compatibility">Compatibility reports →</Link>
                    <Link href="/benchmarks">Benchmarks →</Link>
                </section>
            </div>
        </main>
    );
}
