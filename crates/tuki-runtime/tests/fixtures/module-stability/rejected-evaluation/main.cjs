const results = [];

for (let attempt = 0; attempt < 2; attempt++) {
    try {
        require('./throws.mjs');
        results.push('loaded');
    } catch (error) {
        results.push(error.message);
    }
}

import('./throws.mjs').then(
    () => results.push('imported'),
    (error) => {
        results.push(error.message, globalThis.throwEvaluations);
        console.log(JSON.stringify(results));
    },
);
