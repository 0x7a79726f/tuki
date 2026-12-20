import Link from 'next/link';

export const metadata = {
    title: 'Compatibility',
    description: 'Published Node.js, Web Platform Tests and npm package test results for Tuki.',
};

export default function CompatibilityPage() {
    return (
        <main className="site-content compatibility-content">
            <h1>Compatibility</h1>
            <p>
                Track Tuki against pinned upstream test inventories. Missing APIs, assertion
                failures, unsupported environments, and tests that have not run remain visible.
            </p>
            <ul className="compatibility-navigation">
                <li>
                    <Link href="/compatibility/web">Web standards</Link>
                    <p>WPT inventory, standards, and standalone shell results.</p>
                </li>
                <li>
                    <Link href="/compatibility/node">Node.js</Link>
                    <p>Upstream modules, subsystems, and environment baselines.</p>
                </li>
                <li>
                    <Link href="/compatibility/npm">npm packages</Link>
                    <p>Selected pinned smoke packages, separate from upstream compatibility.</p>
                </li>
            </ul>
            <h2>Implementation progress and test success</h2>
            <p>
                A passing test demonstrates the behavior that test checks. It does not establish
                that an entire API is implemented. API member coverage is reported only when a
                reliable, complete API inventory exists.
            </p>
            <p>
                Overall progress uses passing files divided by the applicable upstream file
                inventory. The pass rate among executed files uses a different denominator. Both
                appear with their exact counts. Expected failures count as failures.
            </p>
            <p>
                Browser-only and ECMAScript language tests stay in the inventory with exclusion
                reasons. Missing runtime APIs stay applicable. Tests that need an unavailable
                execution driver are blocked. Unreviewed relevance stays in the provisional
                denominator.
            </p>
            <p>
                Published snapshots identify the binary's commit, platform, configuration, upstream
                revisions, and measurement date. A complete classification run can still have
                partial execution coverage. Partial runs are labeled and do not displace the latest
                completed run.
            </p>
            <Link href="/docs/compatibility-reporting">
                Read the measurement and reproduction guide
            </Link>
        </main>
    );
}
