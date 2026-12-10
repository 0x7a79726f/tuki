const results = [];

for (const specifier of ['./direct.mjs', './indirect.mjs', './direct.mjs']) {
    try {
        require(specifier);
        results.push('loaded');
    } catch (error) {
        results.push(error.code);
    }
}

import('./indirect.mjs').then((namespace) => {
    results.push(namespace.value, globalThis.directEvaluations);
    console.log(JSON.stringify(results));
});
