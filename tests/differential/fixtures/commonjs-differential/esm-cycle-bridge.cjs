const { codeOf } = require('./report.cjs');

module.exports = codeOf(() => require('./esm-cycle.mjs'));
