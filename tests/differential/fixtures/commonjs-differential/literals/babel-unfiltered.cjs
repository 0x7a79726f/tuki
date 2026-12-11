'use strict';

var _assignments = require('../assignments.cjs');

Object.keys(_assignments).forEach(function (key) {
    exports[key] = _assignments[key];
});
