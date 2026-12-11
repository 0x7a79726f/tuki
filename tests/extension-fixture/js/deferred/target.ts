globalThis.deferredTargetEvaluations = (globalThis.deferredTargetEvaluations ?? 0) + 1;

export let count = 0;

export function increment(): number {
    count++;

    return count;
}
