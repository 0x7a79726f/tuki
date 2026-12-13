import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

const rl = createInterface({
    input: stdin,
    output: stdout,
});

try {
    const name = await rl.question('What is your name? ');
    const age = await rl.question('How old are you? ');

    console.log(`Hello ${name}, you are ${age} years old.`);
} finally {
    rl.close();
}
