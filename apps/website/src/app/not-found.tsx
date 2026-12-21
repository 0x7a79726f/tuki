import Link from 'next/link';
import { Painting } from '@/components/painting';

export default function NotFound() {
    return (
        <main className="site-content lost-page">
            <Painting name="lost" />
            <h1>404. Page not found</h1>
            <Link href="/">Return home</Link> or <Link href="/docs">browse the documentation</Link>.
        </main>
    );
}
