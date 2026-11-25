import { NextResponse } from 'next/server';
import { accessToken, ehrFetch, sameOrigin } from '@/lib/server-session';
import { proxyPath, readSmallJson } from '@/lib/ehr-proxy';

// This is a Next.js server route, sometimes called a backend-for-frontend.
// The browser sends its HttpOnly cookie here; this server retrieves the stored
// Cognito access token and sends it to Express. The token stays out of browser JS.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'no-store' };

async function forward(request: Request, parts: string[], method: 'GET' | 'POST') {
  // Never turn this endpoint into an arbitrary URL/path forwarder. Only explicitly
  // supported API routes and the permitted patient filter can reach Express.
  const path = proxyPath(method, parts, new URL(request.url).search);
  if (!path) return NextResponse.json({ message: 'Not found.' }, { status: 404, headers });
  // Cookies are attached by the browser, so write requests need an origin check
  // to reject another site's attempts to act with the user's existing session.
  if (method === 'POST' && !sameOrigin(request)) return NextResponse.json({ message: 'Invalid request origin.' }, { status: 403, headers });
  try {
    const token = await accessToken();
    if (!token) return NextResponse.json({ message: 'Authentication required.' }, { status: 401, headers });
    // The proxy forwards small JSON metadata, not multipart file uploads. The
    // browser sends the file bytes directly to the signed S3 destination instead.
    const body = method === 'POST' ? await readSmallJson(request) : undefined;
    if (body === null) return NextResponse.json({ message: 'Send a small JSON request body.' }, { status: 400, headers });
    // Express still independently verifies the access token and chart permissions.
    // Keep its HTTP status so the UI can distinguish bad input, denied access, etc.
    const response = await ehrFetch(path, token, { method, body });
    return NextResponse.json(await response.json(), { status: response.status, headers });
  } catch {
    return NextResponse.json({ message: 'API unavailable.' }, { status: 503, headers });
  }
}

export async function GET(request: Request, { params }: { params: { path: string[] } }) { return forward(request, params.path, 'GET'); }
export async function POST(request: Request, { params }: { params: { path: string[] } }) { return forward(request, params.path, 'POST'); }
