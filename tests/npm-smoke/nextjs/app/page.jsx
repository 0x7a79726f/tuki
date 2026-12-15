import { headers } from 'next/headers';
import Counter from './counter';
import { recordRuntime, runtimeInfo } from '../runtime';

export const dynamic = 'force-dynamic';

async function slowGreeting() {
    await new Promise((resolve) => setTimeout(resolve, 5));

    return 'hello from a server component';
}

export default async function Home() {
    const requestHeaders = await headers();
    recordRuntime('ssr');

    return (
        <main>
            <h1 id="greeting">{await slowGreeting()}</h1>
            <p id="proxy">{requestHeaders.get('x-proxy-seen') ?? 'missing'}</p>
            <p id="runtime">{runtimeInfo().runtime}</p>
            <Counter start={41} />
        </main>
    );
}
