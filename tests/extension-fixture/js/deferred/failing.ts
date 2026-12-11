globalThis.deferredFailingEvaluations = (globalThis.deferredFailingEvaluations ?? 0) + 1;

const message: string = 'deferred failure';

throw new Error(message);
