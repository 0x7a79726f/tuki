// Non-standard outbound DNS cache controls are deliberately isolated here.
import { validateString, validateInteger } from 'tuki:node/errors';
import { dnsPrefetch, dnsCacheStats } from 'tuki:node-dns/ops';

export function prefetch(hostname: string, port = 0): void {
    validateString(hostname, 'hostname');
    validateInteger(port, 'port', 0, 65535);
    if (hostname.length !== 0) dnsPrefetch(hostname, port);
}
export function getCacheStats() {
    const [cacheHitsCompleted, cacheHitsInflight, cacheMisses, size, errors, totalCount] =
        dnsCacheStats();
    return { cacheHitsCompleted, cacheHitsInflight, cacheMisses, size, errors, totalCount };
}
export default { prefetch, getCacheStats };
