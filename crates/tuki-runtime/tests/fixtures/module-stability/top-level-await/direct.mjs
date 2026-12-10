globalThis.directEvaluations = (globalThis.directEvaluations ?? 0) + 1;

await Promise.resolve();

export const value = 'direct';
