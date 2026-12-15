'use client';

import { useState } from 'react';

export default function Counter({ start }) {
    const [count, setCount] = useState(start);

    return (
        <button id="counter" onClick={() => setCount(count + 1)}>
            count:{count}
        </button>
    );
}
