import Link from 'next/link';

export default function HomePage() {
    return (
        <main className="site-content home-content">
            <h1>Tuki</h1>
            <p className="home-description">
                An embeddable JavaScript and TypeScript runtime written in Rust.
            </p>
            <p>
                Tuki uses Ladybird's LibJS engine and Tokio for asynchronous host work. Run scripts
                from the command line, or select the extensions your Rust application needs.
            </p>
            <pre>
                <code>cargo build --release -p tuki-cli{'\n'}./target/release/tuki example.ts</code>
            </pre>
            <nav className="home-links" aria-label="Project">
                <Link href="/docs">Documentation</Link>
                <Link href="/compatibility">Compatibility</Link>
                <Link href="/benchmarks">Benchmarks</Link>
                <a href="https://github.com/tukijs/tuki">Source code</a>
            </nav>
            <h2>Project status</h2>
            <p>
                Tuki is experimental. Web APIs and Node.js modules are implemented in stages. The
                compatibility reports account for missing functionality, known failures, and tests
                that the infrastructure cannot yet execute.
            </p>
            <Link href="/docs/getting-started">Build and run your first script</Link>
        </main>
    );
}
