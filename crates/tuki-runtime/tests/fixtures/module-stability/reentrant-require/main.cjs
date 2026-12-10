const outer = require('./outer.mjs');

console.log(JSON.stringify([outer.inner, outer.nested]));
