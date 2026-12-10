'use strict';

var _assignments = require('../assignments.cjs');

Object.keys(_assignments).forEach(function (key) {
    if (key !== 'default') exports[key] = _assignments[key];
});
