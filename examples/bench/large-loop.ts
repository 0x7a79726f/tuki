let i: number = 500_000_000; // 500 million
let c: number = 0;

const start = Date.now();
for (let j = 0; j < i; j++) {
    c |= j * 2;
}
const end = Date.now() - start;
console.log(`Time taken: ${end}ms for ${i} iterations with result ${c}`);
