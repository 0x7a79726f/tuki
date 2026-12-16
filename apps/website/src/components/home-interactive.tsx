'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { dataUrl, type Catalog } from '@/lib/compatibility';

function CopyButton({ value }: { value: string }) {
    const [status, setStatus] = useState('Copy');
    useEffect(() => {
        if (status === 'Copy') return;
        const timer = window.setTimeout(() => setStatus('Copy'), 1800);
        return () => window.clearTimeout(timer);
    }, [status]);

    async function copy() {
        try {
            await navigator.clipboard.writeText(value);
            setStatus('Copied');
        } catch {
            setStatus('Copy failed');
        }
    }

    return (
        <button type="button" className="tuki-copy" onClick={copy} aria-label="Copy code">
            <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
                {status === 'Copied' ? (
                    <path d="M3 8l3 3 7-7" />
                ) : (
                    <>
                        <rect x="5" y="5" width="8" height="8" rx="1.5" />
                        <path d="M10 3H4a1 1 0 0 0-1 1v6" />
                    </>
                )}
            </svg>
            <span aria-live="polite">{status}</span>
        </button>
    );
}

const commands = {
    unix: 'curl -fsSL https://tuki.js.org/install.sh | sh',
    windows: 'irm https://tuki.js.org/install.ps1 | iex',
};

export function InstallCommand() {
    const [platform, setPlatform] = useState<'unix' | 'windows'>('unix');
    useEffect(() => {
        if (/Windows/i.test(navigator.userAgent)) setPlatform('windows');
    }, []);
    return (
        <div className="tuki-install">
            <div className="tuki-install-top">
                <span>Install Tuki</span>
                <div className="tuki-choice" role="group" aria-label="Installation platform">
                    <button
                        type="button"
                        aria-pressed={platform === 'unix'}
                        onClick={() => setPlatform('unix')}
                    >
                        macOS / Linux
                    </button>
                    <button
                        type="button"
                        aria-pressed={platform === 'windows'}
                        onClick={() => setPlatform('windows')}
                    >
                        Windows
                    </button>
                </div>
            </div>
            <div className="tuki-command">
                <span className="tuki-prompt" aria-hidden="true">
                    {platform === 'unix' ? '$' : '>'}
                </span>
                <code>{commands[platform]}</code>
                <CopyButton value={commands[platform]} />
            </div>
            <Link className="tuki-install-details" href="/docs/installation">
                Other installation options ↗
            </Link>
        </div>
    );
}

const examples = [
    {
        name: 'HTTP server',
        file: 'server.ts',
        code: "import { serve } from 'tuki:http';\n\nconst server = serve({\n  port: 3000,\n  fetch: () => new Response('Hello from Tuki'),\n});\n\nconsole.log(server.url.href);",
        command: 'tuki server.ts',
        output: 'http://localhost:3000/\n\n$ curl localhost:3000\nHello from Tuki',
        note: 'An HTTP server using the standard Fetch Request and Response interfaces.',
    },
    {
        name: 'TypeScript',
        file: 'main.ts',
        code: "interface User {\n  name: string;\n}\n\nconst user: User = { name: 'Tuki' };\nconsole.log('Hello, ' + user.name + '!');",
        command: 'tuki main.ts',
        output: 'Hello, Tuki!',
        note: 'Run TypeScript files directly, with type checking handled by your existing tools.',
    },
    {
        name: 'Node.js APIs',
        file: 'hash.mjs',
        code: "import { createHash } from 'node:crypto';\n\nconst hash = createHash('sha256')\n  .update('hello')\n  .digest('hex');\n\nconsole.log(hash);",
        command: 'tuki hash.mjs',
        output: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
        note: 'Use supported Node.js built-ins with the same import syntax.',
    },
    {
        name: 'Rust embedding',
        file: 'main.rs',
        code: '// Use the standard runtime.\nlet runtime = tuki_runtime::builder().build()?;\n\n// Or select only the extensions you need.\nlet minimal = tuki_core::Tuki::builder()\n    .extension(tuki_timers::init())\n    .build()?;',
        command: 'cargo build',
        output: 'Configure the runtime with Cargo features\nand extension descriptors.',
        note: 'A construction snippet for embedding Tuki inside a Rust application.',
    },
] as const;

// These are fixed examples, not arbitrary user input. Keep highlighting local
// so the static site needs neither a syntax-highlighting service nor a dependency.
function Highlight({ line }: { line: string }) {
    const tokens = line.split(
        /(\/\/.*$|'[^']*'|"[^"]*"|\b(?:import|from|const|interface|let|new|return)\b|\b\d+\b)/g,
    );
    return (
        <>
            {tokens.map((token, index) => {
                const kind = token.startsWith('//')
                    ? 'comment'
                    : /^['"]/.test(token)
                      ? 'string'
                      : /^(import|from|const|interface|let|new|return)$/.test(token)
                        ? 'keyword'
                        : /^\d+$/.test(token)
                          ? 'number'
                          : '';
                return kind ? (
                    <span key={index} className={'tuki-token-' + kind}>
                        {token}
                    </span>
                ) : (
                    token
                );
            })}
        </>
    );
}

export function CodeDemo() {
    const [active, setActive] = useState(0);
    const example = examples[active];
    return (
        <div className="tuki-demo">
            <div className="tuki-demo-top">
                <span className="tuki-kicker">Try the runtime</span>
                <div className="tuki-demo-tabs" role="group" aria-label="Code example">
                    {examples.map((item, index) => (
                        <button
                            key={item.name}
                            type="button"
                            aria-pressed={active === index}
                            onClick={() => setActive(index)}
                        >
                            {item.name}
                        </button>
                    ))}
                </div>
            </div>
            <div className="tuki-demo-body">
                <div className="tuki-editor">
                    <div className="tuki-pane-heading">
                        <span>
                            <i className="tuki-file-dot" />
                            {example.file}
                        </span>
                        <CopyButton value={example.code} />
                    </div>
                    <pre tabIndex={0} aria-label={example.file}>
                        <code>
                            {example.code.split('\n').map((line, index) => (
                                <span className="tuki-code-line" key={index}>
                                    <span className="tuki-line-number" aria-hidden="true">
                                        {index + 1}
                                    </span>
                                    <Highlight line={line} />
                                    {'\n'}
                                </span>
                            ))}
                        </code>
                    </pre>
                </div>
                <div className="tuki-terminal">
                    <div className="tuki-pane-heading">
                        <span>
                            <i className="tuki-terminal-dot" />
                            Terminal
                        </span>
                        <span className="tuki-example-label">
                            {active === 3 ? 'Usage' : 'Example output'}
                        </span>
                    </div>
                    <pre tabIndex={0}>
                        <code>
                            <span className="tuki-terminal-command">$ {example.command}</span>
                            {'\n\n'}
                            {example.output}
                        </code>
                    </pre>
                </div>
            </div>
            <div className="tuki-demo-note">
                {example.note}
                <Link href="/docs/getting-started">Get started ↗</Link>
            </div>
        </div>
    );
}

const suites = [
    {
        id: 'node',
        title: 'Node.js',
        description: 'Upstream Node.js test inventory',
        href: '/compatibility/node',
    },
    {
        id: 'wpt',
        title: 'Web standards',
        description: 'Web Platform Tests',
        href: '/compatibility/web',
    },
    {
        id: 'npm',
        title: 'npm packages',
        description: 'Selected package smoke tests',
        href: '/compatibility/npm',
    },
] as const;

export function CompatibilityPreview() {
    const [catalog, setCatalog] = useState<Catalog>();
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        const controller = new AbortController();
        fetch(dataUrl('catalog.json'), { signal: controller.signal })
            .then((response) => {
                if (!response.ok) throw new Error('Catalog unavailable');
                return response.json() as Promise<Catalog>;
            })
            .then((value) => {
                if (value.schemaVersion !== 1 || !Array.isArray(value.reports))
                    throw new Error('Invalid catalog');
                if (!controller.signal.aborted) setCatalog(value);
            })
            .catch(() => {
                if (!controller.signal.aborted) setFailed(true);
            });
        return () => controller.abort();
    }, []);

    return (
        <div className="tuki-report-grid">
            {suites.map((suite) => {
                // Use only a snapshot explicitly selected by the publisher as latest.
                // Do not replace a completed run with a more recent partial run.
                const snapshot = catalog?.reports
                    .filter(
                        (report) =>
                            report.suite === suite.id &&
                            catalog.latest[report.key] === report.snapshotId,
                    )
                    .sort(
                        (a, b) =>
                            b.generatedAt.localeCompare(a.generatedAt) ||
                            a.key.localeCompare(b.key),
                    )[0];
                const ratio = snapshot?.totals.metrics.overallProgress;
                const percent = ratio?.percent;
                return (
                    <Link href={suite.href} className="tuki-report" key={suite.id}>
                        <div className="tuki-report-title">
                            <strong>{suite.title}</strong>
                            <span aria-hidden="true">↗</span>
                        </div>
                        <span className="tuki-report-description">{suite.description}</span>
                        {snapshot &&
                        ratio &&
                        typeof percent === 'number' &&
                        Number.isFinite(percent) ? (
                            <>
                                <div className="tuki-report-value">
                                    {percent.toFixed(1)}
                                    <small>%</small>
                                </div>
                                <div className="tuki-report-track" aria-hidden="true">
                                    <span
                                        style={{ width: Math.min(100, Math.max(0, percent)) + '%' }}
                                    />
                                </div>
                                <span className="tuki-report-description">
                                    {ratio.numerator.toLocaleString('en-US')} /{' '}
                                    {ratio.denominator.toLocaleString('en-US')} applicable files
                                    passing
                                </span>
                                {suite.id === 'wpt' && (
                                    <span className="tuki-report-description">
                                        {snapshot.totals.metrics.executedPassRate.percent?.toFixed(1) ?? 'N/A'}
                                        {'% pass rate · '}
                                        {snapshot.totals.metrics.executionCoverage.percent?.toFixed(1) ?? 'N/A'}
                                        {'% execution coverage'}
                                    </span>
                                )}
                                <span className="tuki-report-provenance">
                                    {snapshot.platform} · {snapshot.architecture} ·{' '}
                                    {snapshot.build.configuration} ·{' '}
                                    {snapshot.generatedAt.slice(0, 10)}
                                </span>
                            </>
                        ) : (
                            <div className="tuki-report-empty">
                                {failed
                                    ? 'Report catalog unavailable'
                                    : catalog
                                      ? 'No published latest result'
                                      : 'Loading published reports…'}
                            </div>
                        )}
                    </Link>
                );
            })}
        </div>
    );
}
