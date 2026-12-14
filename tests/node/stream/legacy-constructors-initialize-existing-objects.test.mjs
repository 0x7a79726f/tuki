import { Readable, Writable, Duplex, Transform, PassThrough } from 'node:stream';
import Stream from 'node:stream';
import fs from 'node:fs';
import util from 'node:util';
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

function collect(stream) {
    return new Promise((resolve, reject) => {
        let output = '';
        stream.on('data', (chunk) => {
            output += chunk;
        });
        stream.on('end', () => resolve(output));
        stream.on('error', reject);
    });
}

test('stream constructors support util.inherits subclasses', async () => {
    function Counter(options) {
        Readable.call(this, options);
        this.count = 0;
    }
    util.inherits(Counter, Readable);
    Counter.prototype._read = function () {
        this.count += 1;
        this.push(this.count <= 3 ? String(this.count) : null);
    };

    const counter = new Counter();
    assert(counter instanceof Readable, 'instanceof Readable');
    assert(counter instanceof Stream, 'instanceof Stream');
    equal(await collect(counter), '123');

    function Upper() {
        Transform.call(this);
    }
    util.inherits(Upper, Transform);
    Upper.prototype._transform = function (chunk, encoding, callback) {
        callback(null, String(chunk).toUpperCase());
    };
    const upper = new Upper();
    const output = collect(upper);
    upper.end('abc');
    equal(await output, 'ABC');
});

test('stream constructors keep Node names, inheritance and call behavior', () => {
    equal(Readable.name, 'Readable');
    equal(Object.getPrototypeOf(Readable), Stream);
    equal(Object.getPrototypeOf(Duplex), Readable);
    equal(Object.getPrototypeOf(PassThrough), Transform);
    equal(new PassThrough().constructor, PassThrough);
    assert(Readable() instanceof Readable, 'call without new constructs');
    assert(new Duplex() instanceof Writable, 'Duplex is a Writable');
    assert(!(new Readable() instanceof Writable), 'Readable is not a Writable');
    equal(typeof Readable.from, 'function');

    class Modern extends Writable {}
    assert(new Modern() instanceof Writable, 'class subclasses still work');
});

test('file stream constructors support graceful-fs style open overrides', async () => {
    const directory = fs.mkdtempSync('tuki-stream-legacy-');
    const file = `${directory}/data.txt`;
    fs.writeFileSync(file, 'data');

    try {
        function ReadStream(...args) {
            fs.ReadStream.call(this, ...args);
        }
        Object.setPrototypeOf(ReadStream.prototype, fs.ReadStream.prototype);
        Object.setPrototypeOf(ReadStream, fs.ReadStream);
        let opened = 0;
        ReadStream.prototype.open = function () {
            fs.open(this.path, this.flags, this.mode, (error, fd) => {
                if (error) {
                    this.emit('error', error);
                    return;
                }
                opened += 1;
                this.fd = fd;
                this.emit('open', fd);
            });
        };

        const stream = new ReadStream(file);
        equal(await collect(stream), 'data');
        equal(opened, 1);
        equal(stream.flags, 'r');
        equal(stream.mode, 0o666);
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});
