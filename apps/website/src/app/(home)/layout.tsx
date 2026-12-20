import Link from 'next/link';
import './home.css';
import { HomeLayout } from 'fumadocs-ui/layouts/home';
import { baseOptions } from '@/lib/layout.shared';

const repository = 'https://github.com/tukijs/tuki';

export default function Layout({ children }: LayoutProps<'/'>) {
    return (
        <HomeLayout {...baseOptions()}>
            {children}
            <div className="tuki-home">
                <div className="tuki-frame">
                    <footer className="tuki-footer">
                        <Link href="/">Tuki</Link>
                        <nav aria-label="Footer">
                            <Link href="/docs">Docs</Link>
                            <Link href="/compatibility">Compatibility</Link>
                            <Link href="/benchmarks">Benchmarks</Link>
                            <a href={repository + '/releases'}>Releases</a>
                            <a href={repository}>GitHub</a>
                        </nav>
                        <span>MIT License</span>
                    </footer>
                </div>
            </div>
        </HomeLayout>
    );
}
