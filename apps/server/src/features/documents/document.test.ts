import { test } from 'node:test';
import assert from 'node:assert/strict';
import { S3Client, HeadObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { createS3DocumentStorage } from './document.storage.js';
import { parseUpload, isDocumentHeader, MAX_DOCUMENT_BYTES } from './document.validation.js';

// These tests exercise validation and real SDK signing locally. Network reads are
// stubbed below; fake credentials cannot prove that deployed IAM/CORS is correct.
const input = { patientId: 'p-001', name: 'sample.pdf', category: 'lab', contentType: 'application/pdf', sizeBytes: 100 };

test('upload validation rejects oversized files, spoofed extensions, path filenames, and client-selected storage locations', () => {
  assert.equal(parseUpload(input).name, 'sample.pdf');
  for (const change of [
    { sizeBytes: MAX_DOCUMENT_BYTES + 1 }, { sizeBytes: 0 }, { sizeBytes: 1.5 },
    { contentType: 'text/html' }, { name: 'sample.html' }, { name: '../sample.pdf' },
    { name: 'sample.pdf\r\nInjected: value' }, { bucket: 'attacker' }, { s3Key: 'someone-elses-file' },
  ]) assert.throws(() => parseUpload({ ...input, ...change }));
});

test('file header checks distinguish accepted file types from disguised HTML', () => {
  assert.equal(isDocumentHeader('application/pdf', Buffer.from('%PDF-1.7')), true);
  assert.equal(isDocumentHeader('image/png', Uint8Array.from([137,80,78,71,13,10,26,10])), true);
  assert.equal(isDocumentHeader('image/jpeg', Uint8Array.from([255,216,255,224])), true);
  for (const type of ['application/pdf', 'image/png', 'image/jpeg']) assert.equal(isDocumentHeader(type, Buffer.from('<html>')), false);
});

function client() {
  // Fake signing credentials, used locally only. Never contact AWS.
  return new S3Client({ region: 'us-east-2', credentials: { accessKeyId: 'TESTKEY', secretAccessKey: 'test-secret-only' } });
}

test('AWS upload signatures bind the key, MIME, exact size, encryption and document metadata', async () => {
  const s3 = client();
  const storage = createS3DocumentStorage(s3);
  try {
    const result = await storage.createUpload({ bucket: 'test-private-bucket', key: 'documents/test-id', id: 'test-id', contentType: 'application/pdf', sizeBytes: 100 });
    const policy = JSON.parse(Buffer.from(result.fields.Policy, 'base64').toString('utf8'));
    for (const condition of [
      { key: 'documents/test-id' }, ['content-length-range', 100, 100],
      { 'Content-Type': 'application/pdf' }, { 'x-amz-server-side-encryption': 'AES256' },
      { 'x-amz-meta-document-id': 'test-id' },
    ]) assert.ok(policy.conditions.some((actual: unknown) => JSON.stringify(actual) === JSON.stringify(condition)));
    assert.equal(new URL(result.url).protocol, 'https:');
    const remaining = new Date(policy.expiration).getTime() - Date.now();
    assert.ok(remaining > 295_000 && remaining <= 300_000);
  } finally { s3.destroy(); }
});

test('download signatures pin the verified version and force a private attachment', async () => {
  const s3 = client();
  try {
    const url = new URL(await createS3DocumentStorage(s3).download({ bucket: 'test-private-bucket', key: 'documents/test-id', versionId: 'verified-version', name: 'test "report".pdf' }));
    assert.equal(url.searchParams.get('versionId'), 'verified-version');
    assert.equal(url.searchParams.get('X-Amz-Expires'), '60');
    assert.match(url.searchParams.get('response-content-disposition')!, /^attachment;/);
    assert.equal(url.searchParams.get('response-content-type'), 'application/octet-stream');
    assert.equal(url.searchParams.get('response-cache-control'), 'private, no-store');
  } finally { s3.destroy(); }
});

// HEAD and the byte-range read must reference the same version, even if the key
// is overwritten between those requests. A mutable key alone is insufficient.
test('verification reads the exact version returned by HEAD and refuses unversioned storage', async () => {
  const s3 = client();
  let versioned = true;
  const commands: unknown[] = [];
  s3.send = (async (command: HeadObjectCommand | GetObjectCommand) => {
    commands.push(command);
    if (command instanceof HeadObjectCommand) return { VersionId: versioned ? 'v1' : 'null', ContentLength: 100, ContentType: 'application/pdf', Metadata: { 'document-id': 'test-id' }, ServerSideEncryption: 'AES256' };
    return { Body: { transformToByteArray: async () => Buffer.from('%PDF-1.7') } };
  }) as typeof s3.send;
  try {
    const result = await createS3DocumentStorage(s3).inspect({ bucket: 'test-private-bucket', key: 'documents/test-id' });
    assert.equal(result.versionId, 'v1');
    const get = commands[1] as GetObjectCommand;
    assert.equal(get.input.VersionId, 'v1');
    assert.equal(get.input.Range, 'bytes=0-15');
    versioned = false;
    await assert.rejects(() => createS3DocumentStorage(s3).inspect({ bucket: 'test-private-bucket', key: 'documents/test-id' }), /not ready/);
  } finally { s3.destroy(); }
});
