enum Kind {
    Value = 1,
}

function fail(): never {
    throw new Error('mapped marker');
}

Promise.resolve().then(fail);
