const a = require('./a.cjs');

exports.partial = a.early + ':' + String(a.done);
