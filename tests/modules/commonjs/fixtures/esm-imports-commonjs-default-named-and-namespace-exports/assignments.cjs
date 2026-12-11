const gamma = 3;

exports.alpha = 1;
module.exports.beta = 2;

// Node only detects getters that return a binding or member expression.
Object.defineProperty(exports, 'gamma', {
    enumerable: true,
    get() {
        return gamma;
    },
});
