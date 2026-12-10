try {
    module.exports = require('./parent.mjs').result;
} catch (error) {
    module.exports = error.code;
}
