import tty, { ReadStream, WriteStream } from 'node:tty';

console.log({ isTTY: tty.isatty(0) });

console.log({ stdInIsReadStream: process.stdin instanceof ReadStream });
console.log({ stdOutIsWriteStream: process.stdout instanceof WriteStream });

// When attached to a terminal:
process.stdin.setRawMode(true);
console.log(process.stdout.getWindowSize());
