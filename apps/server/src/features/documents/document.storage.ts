import { GetObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { config } from '../../config/env.js';
import { HttpError } from '../../middleware/error-handler.js';
import { DOWNLOAD_URL_SECONDS, UPLOAD_URL_SECONDS } from './document.validation.js';

/**
 * This adapter translates storage operations into AWS SDK calls. It contains no
 * chart-permission rules; those belong to document.service.ts and run first.
 * An S3 key is an object's name inside a bucket, not a public URL or local path.
 */
export interface StoredObject { bucket: string; key: string }
export interface UploadObject extends StoredObject { id: string; contentType: string; sizeBytes: number }
export interface InspectedObject {
  versionId: string;
  contentType: string;
  sizeBytes: number;
  documentId?: string;
  encryption?: string;
  header: Uint8Array;
}
export interface DocumentStorage {
  bucket(): string;
  createUpload(input: UploadObject): Promise<{ url: string; fields: Record<string, string> }>;
  inspect(input: StoredObject): Promise<InspectedObject>;
  download(input: StoredObject & { versionId: string; name: string }): Promise<string>;
}

// These fields are signed as exact-match POST conditions. A browser cannot
// change the declared type, encryption, or document ID without invalidating them.
// document-id ties the object back to its upload reservation in PostgreSQL.
export function uploadPolicyFields(input: UploadObject) {
  return {
    'Content-Type': input.contentType,
    'x-amz-server-side-encryption': 'AES256',
    'x-amz-meta-document-id': input.id,
    success_action_status: '204',
  };
}

// No access keys are embedded here. The SDK resolves credentials from the normal
// AWS chain, such as AWS_PROFILE=ehr-dev locally or an IAM role on a hosted server.
// Creating the client does not create a bucket or authenticate a Cognito user.
export function createS3DocumentStorage(client = new S3Client({ region: config.awsRegion })): DocumentStorage {
  return {
    bucket() {
      if (!config.documentsBucket) throw new HttpError(503, 'Document storage is unavailable. Contact your administrator.');
      return config.documentsBucket;
    },
    async createUpload(input) {
      try {
        const fields = uploadPolicyFields(input);
        // This creates a signed form locally; it does not upload the file itself.
        // The browser sends these fields plus the bytes directly to S3. The form
        // includes signing identifiers and a signature, not the secret access key.
        return await createPresignedPost(client, {
          Bucket: input.bucket, Key: input.key, Fields: fields, Expires: UPLOAD_URL_SECONDS,
          Conditions: [
            { key: input.key },
            // Equal minimum and maximum bind the upload to the declared byte count.
            // The service already capped that declaration at 10 MiB.
            ['content-length-range', input.sizeBytes, input.sizeBytes],
            ...Object.entries(fields).map(([field, value]) => ({ [field]: value })),
          ],
        });
      } catch { throw new HttpError(503, 'Document storage is unavailable. Please try again later.'); }
    },
    async inspect(input) {
      try {
        // HEAD fetches metadata without downloading the entire object. S3 assigns
        // VersionId when versioning is enabled; an ETag is not a version identifier.
        const head = await client.send(new HeadObjectCommand({ Bucket: input.bucket, Key: input.key }));
        if (!head.VersionId || head.VersionId === 'null') {
          throw new HttpError(503, 'Document storage is not ready. Contact your administrator.');
        }
        // Another upload could replace the latest object after HEAD. Pin this GET
        // to HEAD's version so the inspected metadata and bytes refer to one file.
        // Only sixteen bytes are needed for the supported file signature checks.
        const object = await client.send(new GetObjectCommand({
          Bucket: input.bucket, Key: input.key, VersionId: head.VersionId, Range: 'bytes=0-15',
        }));
        return {
          versionId: head.VersionId, contentType: head.ContentType ?? '', sizeBytes: head.ContentLength ?? 0,
          documentId: head.Metadata?.['document-id'], encryption: head.ServerSideEncryption,
          header: await object.Body?.transformToByteArray() ?? new Uint8Array(),
        };
      // AWS failures may contain request details. Return safe application messages
      // instead of exposing SDK error objects, signed requests, or storage details.
      } catch (error) {
        if (error instanceof HttpError) throw error;
        if (error && typeof error === 'object' && 'name' in error && ['NotFound', 'NoSuchKey', 'NoSuchVersion'].includes(String(error.name))) {
          throw new HttpError(409, 'The uploaded file was not found. Please finish the upload and try again.');
        }
        throw new HttpError(503, 'Document verification is unavailable. Please try again later.');
      }
    },
    async download(input) {
      try {
        // Signing grants temporary GET access to one verified version. An attachment
        // response downloads the file rather than intentionally rendering it inline;
        // no-store asks browsers/proxies not to retain the response in their caches.
        return await getSignedUrl(client, new GetObjectCommand({
          Bucket: input.bucket, Key: input.key, VersionId: input.versionId,
          ResponseContentDisposition: `attachment; filename="document"; filename*=UTF-8''${encodeURIComponent(input.name).replace(/['()*]/g, (character) => '%' + character.charCodeAt(0).toString(16).toUpperCase())}`,
          ResponseContentType: 'application/octet-stream', ResponseCacheControl: 'private, no-store',
        }), { expiresIn: DOWNLOAD_URL_SECONDS });
      } catch { throw new HttpError(503, 'Document download is unavailable. Please try again later.'); }
    },
  };
}
