Object.defineProperty(exports, 'value', { configurable: true, value: 1 });

Object.defineProperty(exports, 'value', {
    get() {
        return 'not a supported getter';
    },
});
