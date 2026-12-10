try {
    exports.result = require('./leaf.mjs').marker;
} catch (error) {
    exports.result = error.code;
}
