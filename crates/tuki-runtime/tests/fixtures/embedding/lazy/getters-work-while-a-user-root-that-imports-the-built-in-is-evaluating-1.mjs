import * as api from 'deferred:api';

assert(api.target().increment() === 1, 'static import');

await null;

assert(api.target().increment() === 2, 'after await');
