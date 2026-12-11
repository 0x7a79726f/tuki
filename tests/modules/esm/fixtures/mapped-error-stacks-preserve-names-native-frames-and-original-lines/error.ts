enum Kind {
    Value = 1,
}

export function fail(): never {
    throw new Error('mapped marker');
}
