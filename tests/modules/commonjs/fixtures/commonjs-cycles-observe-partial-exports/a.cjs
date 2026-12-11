exports.early = 'a';

const b = require('./b.cjs');

exports.seenByA = b.partial;
exports.done = true;
