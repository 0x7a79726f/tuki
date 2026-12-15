import { NextResponse } from 'next/server';

export function proxy(request) {
    if (request.nextUrl.pathname === '/old-static') {
        return NextResponse.rewrite(new URL('/static', request.url));
    }

    const requestHeaders = new Headers(request.headers);
    requestHeaders.set('x-proxy-seen', 'yes');

    const response = NextResponse.next({ request: { headers: requestHeaders } });
    response.headers.set('x-proxy', process.versions.tuki === undefined ? 'node' : 'tuki');

    return response;
}

export const config = { matcher: ['/', '/api/:path*', '/old-static'] };
