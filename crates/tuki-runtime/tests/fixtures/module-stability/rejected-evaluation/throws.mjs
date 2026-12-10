globalThis.throwEvaluations = (globalThis.throwEvaluations ?? 0) + 1;

throw new Error('evaluation failed');
