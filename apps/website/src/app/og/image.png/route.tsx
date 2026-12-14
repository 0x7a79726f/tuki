import { createOgImage } from '@/lib/og-image';
import { appDescription } from '@/lib/shared';

export const revalidate = false;

export function GET() {
    return createOgImage({
        title: 'JavaScript and TypeScript, embedded in Rust',
        description: appDescription,
        section: 'Runtime',
    });
}
