exports.early = 'a';

const b = require('./cycle-b.cjs');

exports.seenByA = b.partial;
exports.done = true;
