import { recordRuntime, runtimeInfo } from '../../../runtime';

export const dynamic = 'force-dynamic';

export async function GET(request) {
    recordRuntime('route');
    const url = new URL(request.url);

    return Response.json({
        query: url.searchParams.get('name'),
        proxy: request.headers.get('x-proxy-seen'),
        runtime: runtimeInfo().runtime,
    });
}

export async function POST(request) {
    const body = await request.json();

    return Response.json({ echoed: body }, { status: 201 });
}
