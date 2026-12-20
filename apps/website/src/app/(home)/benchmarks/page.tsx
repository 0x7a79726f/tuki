import Link from 'next/link';
import { BenchmarkDashboard } from '@/components/benchmark-dashboard';

export const metadata = {
    title: 'Benchmarks',
    description: 'Published performance measurements for Tuki, Node.js, Bun and Deno.',
};

export default function BenchmarksPage() {
    return (
        <main className="site-content">
            <h1>Benchmarks</h1>
            <p>
                Latest published CI measurements for Tuki, Node.js, Bun, and Deno. Each report
                identifies its tested revision, runtime versions, and runner. Results describe
                specific workloads, not general runtime performance.
            </p>
            <p>
                Use optimized executables directly. Keep startup time, delivered work, and peak
                process memory separate, and retain the raw samples.
            </p>
            <BenchmarkDashboard />
            <Link href="/docs/benchmarks">Benchmark methods, results, and reproduction</Link>
        </main>
    );
}
