const {
    checkBrand,
    checkInternalConstruction,
    constructInternally,
    defineInterface,
    illegalInvocation,
    requiredArguments,
} = webidl.interfaces;

function expectTypeError(operation, message, label) {
    try {
        operation();
    } catch (error) {
        if (!(error instanceof TypeError) || error.message !== message) {
            throw new Error(`${label}: unexpected ${error}`);
        }

        return;
    }

    throw new Error(`${label}: expected an exception`);
}

requiredArguments(2, 2, 'context');
expectTypeError(
    () => requiredArguments(0, 1, "Failed to execute 'f' on 'I'"),
    "Failed to execute 'f' on 'I': 1 argument required, but only 0 present.",
    'one argument',
);
expectTypeError(
    () => requiredArguments(1, 3, 'context'),
    'context: 3 arguments required, but only 1 present.',
    'several arguments',
);

let isWidget;

class Widget {
    #brand = true;

    static {
        isWidget = (value) => typeof value === 'object' && value !== null && #brand in value;
    }

    constructor() {
        checkInternalConstruction();
    }

    get size() {
        checkBrand(this, isWidget, 'Widget');

        return 1;
    }

    resize() {}
}

expectTypeError(() => new Widget(), 'Illegal constructor', 'public construction');

const widget = constructInternally(Widget);

assert(isWidget(widget), 'internal construction');
expectTypeError(() => new Widget(), 'Illegal constructor', 'flag is consumed');
expectTypeError(
    () => Object.getOwnPropertyDescriptor(Widget.prototype, 'size').get.call({}),
    'Value of "this" must be of type Widget',
    'brand check',
);
assert(illegalInvocation('X') instanceof TypeError, 'illegal invocation');

Object.prototype.get = () => {
    throw new Error('descriptor read an inherited property');
};

try {
    defineInterface(Widget.prototype, 'Widget', ['size', 'resize']);
} finally {
    delete Object.prototype.get;
}

for (const name of ['size', 'resize']) {
    assert(Object.getOwnPropertyDescriptor(Widget.prototype, name).enumerable, name);
}

const tag = Object.getOwnPropertyDescriptor(Widget.prototype, Symbol.toStringTag);

assert(tag.value === 'Widget', 'tag value');
assert(!tag.writable && !tag.enumerable && tag.configurable, 'tag attributes');
assert(Object.prototype.toString.call(widget) === '[object Widget]', 'class string');
