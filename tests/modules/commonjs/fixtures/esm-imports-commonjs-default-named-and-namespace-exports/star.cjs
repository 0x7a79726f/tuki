function __exportStar(source, target) {
    for (const key in source) {
        target[key] = source[key];
    }
}

__exportStar(require('./assignments.cjs'), exports);
