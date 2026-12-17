// Non-standard outbound DNS cache controls are deliberately isolated here.
import { validateString, validateInteger } from 'tuki:node/errors';
import { dnsPrefetch, dnsCacheStats } from 'tuki:node-dns/ops';

export function prefetch(hostname: string, port = 0): void {
    validateString(hostname, 'hostname');
    validateInteger(port, 'port', 0, 65535);
    if (hostname.length !== 0) dnsPrefetch(hostname, port);
}
export function getCacheStats() {
    const stats = dnsCacheStats();
    const cacheHitsCompleted = stats[0];
    const cacheHitsInflight = stats[1];
    const cacheMisses = stats[2];
    const size = stats[3];
    const errors = stats[4];
    const totalCount = stats[5];
    return { cacheHitsCompleted, cacheHitsInflight, cacheMisses, size, errors, totalCount };
}
export default { prefetch, getCacheStats };
