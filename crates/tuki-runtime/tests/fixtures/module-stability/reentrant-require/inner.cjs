try {
    module.exports = require('./outer.mjs').inner;
} catch (error) {
    module.exports = error.code;
}
