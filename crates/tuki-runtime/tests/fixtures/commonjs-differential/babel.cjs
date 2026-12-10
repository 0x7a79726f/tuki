'use strict';

Object.defineProperty(exports, '__esModule', { value: true });

var _assignments = require('./assignments.cjs');

Object.keys(_assignments).forEach(function (key) {
    if (key === 'default' || key === '__esModule') return;
    if (key in exports && exports[key] === _assignments[key]) return;

    Object.defineProperty(exports, key, {
        enumerable: true,
        get: function () {
            return _assignments[key];
        },
    });
});

exports.default = 'babel default';
