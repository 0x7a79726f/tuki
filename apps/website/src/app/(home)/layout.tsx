import Link from 'next/link';
import { Wordmark } from '@/components/navigation';
import './home.css';

const repository = 'https://github.com/tukijs/tuki';

export default function Layout({ children }: LayoutProps<'/'>) {
    return (
        <>
            {children}
            <footer className="frame tuki-footer">
                <div>
                    <Wordmark />
                    <p>Tuki (टुकी) takes its name from a traditional Nepali oil lamp.</p>
                </div>
                <nav aria-label="Resources">
                    <Link href="/docs">Documentation</Link>
                    <Link href="/compatibility">Compatibility</Link>
                    <Link href="/benchmarks">Benchmarks</Link>
                </nav>
                <nav aria-label="Project">
                    <a href={repository}>GitHub ↗</a>
                    <a href={repository + '/releases'}>Releases ↗</a>
                    <a href={repository + '/blob/main/CONTRIBUTING.md'}>Contribute ↗</a>
                    <a href={repository + '/blob/main/LICENSE'}>MIT License</a>
                </nav>
            </footer>
        </>
    );
}
