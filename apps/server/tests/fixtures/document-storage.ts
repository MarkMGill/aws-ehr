import type { DocumentStorage, InspectedObject, StoredObject, UploadObject } from '../../src/features/documents/document.storage.js';
import { HttpError } from '../../src/middleware/error-handler.js';

/** In-memory S3 substitute for service/HTTP tests. A reserved upload intent is
 * separate from uploaded bytes, so tests can reproduce missing or invalid files.
 * This does not test AWS IAM, CORS, networking, or the real S3 service. */
export class FakeDocumentStorage implements DocumentStorage {
  intents: UploadObject[] = [];
  objects = new Map<string, InspectedObject>();
  downloads: Array<StoredObject & { versionId: string; name: string }> = [];
  bucket() { return 'private-test-bucket'; }
  async createUpload(input: UploadObject) {
    this.intents.push(input);
    return { url: 'https://private-test-bucket.s3.us-east-2.amazonaws.com/', fields: { key: input.key } };
  }
  async inspect(input: StoredObject) {
    const object = this.objects.get(input.key);
    if (!object) throw new HttpError(409, 'The uploaded file was not found.');
    return object;
  }
  async download(input: StoredObject & { versionId: string; name: string }) {
    this.downloads.push(input);
    return 'https://private-test-bucket.s3.us-east-2.amazonaws.com/documents/test?versionId=' + encodeURIComponent(input.versionId);
  }
  // Simulate the browser finishing its direct upload; overrides model bad S3 metadata.
  upload(id: string, changes: Partial<InspectedObject> = {}) {
    const intent = this.intents.find((item) => item.id === id)!;
    this.objects.set(intent.key, {
      versionId: 'verified-v1', contentType: intent.contentType, sizeBytes: intent.sizeBytes,
      documentId: id, encryption: 'AES256', header: Buffer.from('%PDF-1.7'), ...changes,
    });
  }
}
