import Link from 'next/link';
import { BenchmarkDashboard } from '@/components/benchmark-dashboard';

export const metadata = { title: 'Benchmarks | Tuki' };

export default function BenchmarksPage() {
    return (
        <main className="site-content">
            <h1>Benchmarks</h1>
            <p>
                Measurements record specific workloads, revisions, build settings, and machines.
                They do not establish general performance relative to another runtime.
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
