/**
 * Pure proxy helpers, separated from Next.js session code so they can be tested
 * without cookies, a running server, or AWS. Returning null rejects the route.
 */
const reads = new Set(['dashboard', 'patients', 'clinical-notes', 'prescriptions', 'billing', 'documents', 'portal', 'me']);

export function proxyPath(method: 'GET' | 'POST', parts: string[], search: string): string | null {
  // Simple route segments exclude slashes, traversal, and encoded URL fragments.
  // Then validate the entire route shape rather than trusting a shared prefix.
  if (parts.some((part) => !/^[a-zA-Z0-9_-]{1,80}$/.test(part))) return null;
  // Only document actions are writable through this proxy. Other feature routes
  // stay read-only until they get their own validation and authorization design.
  if (method === 'POST') {
    if (search) return null;
    if (parts.length === 2 && parts[0] === 'documents' && parts[1] === 'uploads') return '/documents/uploads';
    if (parts.length === 3 && parts[0] === 'documents' && ['complete', 'download'].includes(parts[2])) return '/' + parts.join('/');
    return null;
  }
  if (parts.length !== 1 || !reads.has(parts[0])) return null;
  if (!search) return '/' + parts[0];
  const query = new URLSearchParams(search);
  // Repeated patientId parameters are ambiguous across parsers. Accept exactly
  // one filter and rebuild its query string instead of forwarding raw input.
  const keys = Array.from(query.keys());
  if (parts[0] !== 'documents' || keys.length !== 1 || keys[0] !== 'patientId') return null;
  const patient = query.get('patientId')!;
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(patient)) return null;
  return '/documents?' + new URLSearchParams({ patientId: patient });
}

// Limit bytes while reading, not just via Content-Length, which may be absent
// or untrustworthy. Streaming decoding also handles UTF-8 across chunk boundaries.
export async function readSmallJson(request: Request): Promise<string | null> {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return null;
  const reader = request.body?.getReader();
  if (!reader) return '{}';
  let bytes = 0;
  let body = '';
  const decoder = new TextDecoder();
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    bytes += chunk.value.byteLength;
    // Cancelling stops consuming an oversized body before buffering the whole thing.
    if (bytes > 16_384) { await reader.cancel(); return null; }
    body += decoder.decode(chunk.value, { stream: true });
  }
  body += decoder.decode();
  try { JSON.parse(body); return body; } catch { return null; }
}
