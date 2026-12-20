import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { CompatibilityDashboard } from '@/components/compatibility-dashboard';

const suites = {
    web: {
        title: 'Web standards',
        suite: 'wpt',
        description:
            'The complete pinned WPT inventory, projected onto a standalone JavaScript runtime.',
    },
    node: {
        title: 'Node.js compatibility',
        suite: 'node',
        description: 'The pinned Node.js test suite, including APIs Tuki has not implemented.',
    },
    npm: {
        title: 'npm package smoke tests',
        suite: 'npm',
        description:
            'Selected pinned packages. These tests do not measure compatibility with the npm ecosystem.',
    },
} as const;

export function generateStaticParams() {
    return Object.keys(suites).map((suite) => ({ suite }));
}

export async function generateMetadata({
    params,
}: PageProps<'/compatibility/[suite]'>): Promise<Metadata> {
    const { suite } = await params;
    if (!(suite in suites)) notFound();
    const selected = suites[suite as keyof typeof suites];
    return { title: selected.title, description: selected.description };
}

export default async function CompatibilitySuitePage({
    params,
}: PageProps<'/compatibility/[suite]'>) {
    const { suite } = await params;
    if (!(suite in suites)) notFound();
    const selected = suites[suite as keyof typeof suites];
    return (
        <main className="site-content compatibility-content">
            <h1>{selected.title}</h1>
            <p>{selected.description}</p>
            <CompatibilityDashboard suite={selected.suite} />
        </main>
    );
}
