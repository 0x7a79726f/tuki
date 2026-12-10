try {
    require('./main.mjs');
    exports.result = 'loaded';
} catch (error) {
    exports.result = error.code;
}
