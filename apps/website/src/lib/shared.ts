import { createGetUrl } from 'fumadocs-core/source';

export const appName = 'Tuki';
export const appDescription =
    'An embeddable JavaScript and TypeScript runtime powered by LibJS and Tokio.';
export const docsRoute = '/docs';
export const docsImageRoute = '/og/docs';

export const gitConfig = {
    user: 'tukijs',
    repo: 'tuki',
    branch: 'main',
};

const getImageUrl = createGetUrl(docsImageRoute);

export function getPageImageUrl(page: { slugs: string[]; locale?: string }) {
    const segments = [...page.slugs, 'image.png'];

    return { segments, url: getImageUrl(segments, page.locale) };
}
