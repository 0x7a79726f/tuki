const q = { p: 'p' };
const b = 'b';

Object.defineProperty(exports, 'a', {
    enumerable: true,
    get: function () {
        return q.p;
    },
});
Object.defineProperty(exports, 'b', {
    enumerable: true,
    get: function () {
        return q['p'];
    },
});
Object.defineProperty(exports, 'c', {
    enumerable: true,
    get() {
        return b;
    },
});
Object.defineProperty(exports, 'd', { value: 'd' });
Object.defineProperty(exports, 'unsafeLiteral', {
    get() {
        return 'nope';
    },
});
Object.defineProperty(exports, 'notEnumerable', {
    enumerable: false,
    get() {
        return b;
    },
});
Object.defineProperty(exports, 'configurable', {
    configurable: true,
    get() {
        return b;
    },
});
Object.defineProperty(exports, 'arrow', {
    get: () => b,
});

exports.overridden = 1;

Object.defineProperty(exports, 'overridden', {
    get() {
        return dynamic();
    },
});

function dynamic() {
    return 'dynamic';
}

exports['quoted'] = 2;
exports.compound = 0;
exports.compound += 1;
