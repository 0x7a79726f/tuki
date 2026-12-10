async function main() {
    let same = true;

    for (let index = 0; index < 200; index++) {
        const required = require('./value.mjs');
        const imported = await import('./value.mjs');

        same = same && required === imported;
    }

    console.log(JSON.stringify([same, globalThis.evaluations]));
}

main();
