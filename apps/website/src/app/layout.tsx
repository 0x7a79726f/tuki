import { Provider } from '@/components/provider';
import './global.css';

export const metadata = {
    title: { default: 'Tuki', template: '%s | Tuki' },
    description: 'An embeddable JavaScript and TypeScript runtime powered by LibJS and Tokio.',
    ...(process.env.NEXT_PUBLIC_SITE_URL
        ? { metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL) }
        : {}),
};

export default function Layout({ children }: LayoutProps<'/'>) {
    return (
        <html lang="en" suppressHydrationWarning>
            <body className="flex flex-col min-h-screen">
                <Provider>{children}</Provider>
            </body>
        </html>
    );
}
