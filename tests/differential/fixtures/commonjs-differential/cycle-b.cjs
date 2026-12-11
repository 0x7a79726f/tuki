const a = require('./cycle-a.cjs');

exports.partial = `${a.early}:${a.done}`;
