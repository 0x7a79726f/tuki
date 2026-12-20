import { createOgImage } from '@/lib/og-image';

export const revalidate = false;

export function GET() {
    return createOgImage({
        title: 'Run JavaScript. Embed it in Rust.',
        description: 'An open-source JavaScript and TypeScript runtime powered by LibJS.',
        section: 'Runtime',
        home: true,
    });
}
