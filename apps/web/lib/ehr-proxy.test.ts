import { test } from 'node:test';
import assert from 'node:assert/strict';
import { proxyPath, readSmallJson } from './ehr-proxy';

// Test the forwarding boundary independently of Next.js sessions: unrecognized
// methods, path segments, and query parameters must never reach the backend.
test('the proxy only forwards intended document operations and a single patient filter', () => {
  assert.equal(proxyPath('POST', ['documents', 'uploads'], ''), '/documents/uploads');
  assert.equal(proxyPath('POST', ['documents', 'test-id', 'complete'], ''), '/documents/test-id/complete');
  assert.equal(proxyPath('POST', ['documents', 'test-id', 'download'], ''), '/documents/test-id/download');
  assert.equal(proxyPath('GET', ['documents'], '?patientId=p-001'), '/documents?patientId=p-001');
  for (const parts of [['auth','login'], ['documents','../private','download'], ['documents','test-id','delete'], ['patients']]) {
    assert.equal(proxyPath('POST', parts, ''), null);
  }
  assert.equal(proxyPath('GET', ['documents'], '?patientId=p-001&patientId=p-002'), null);
  assert.equal(proxyPath('GET', ['documents'], '?url=https://attacker.example'), null);
  assert.equal(proxyPath('GET', ['patients'], '?patientId=p-001'), null);
});

// Only small metadata JSON belongs in this proxy; file bytes go directly to S3.
test('write bodies must be valid JSON and remain within the metadata size limit', async () => {
  const request = (body: string, type = 'application/json') => new Request('http://localhost/api/ehr/documents/uploads', { method: 'POST', headers: { 'Content-Type': type }, body });
  assert.equal(await readSmallJson(request('{"name":"sample.pdf"}')), '{"name":"sample.pdf"}');
  assert.equal(await readSmallJson(request('not json')), null);
  assert.equal(await readSmallJson(request('{}', 'text/plain')), null);
  assert.equal(await readSmallJson(request(JSON.stringify({ payload: 'x'.repeat(17_000) }))), null);
});
