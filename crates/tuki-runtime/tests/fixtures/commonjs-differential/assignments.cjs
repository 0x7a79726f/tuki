exports.alpha = 1;
module.exports.beta = 2;

Object.defineProperty(exports, 'gamma', {
    enumerable: true,
    get() {
        return 3;
    },
});

if (false) {
    exports.unreachable = 4;
}
