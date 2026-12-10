globalThis.slowEvaluations = (globalThis.slowEvaluations ?? 0) + 1;

await new Promise((resolve) => setTimeout(resolve, 5));

export const value = 'slow';
