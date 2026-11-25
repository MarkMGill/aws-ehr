import { randomUUID } from 'node:crypto';
import { Document, Patient } from '../../database/models/index.js';
import { sequelize } from '../../database/sequelize.js';
import { patientWhere } from '../../middleware/permissions.js';
import { HttpError } from '../../middleware/error-handler.js';
import type { AppUser } from '../users/user.types.js';
import type { DocumentStorage } from './document.storage.js';
import { isDocumentHeader, parseUpload, UPLOAD_URL_SECONDS, DOWNLOAD_URL_SECONDS } from './document.validation.js';

/**
 * Services coordinate the EHR rules, database records, and storage adapter.
 * PostgreSQL tracks which chart a file belongs to; S3 stores the file bytes.
 * Controllers call these methods after Cognito authentication has populated user.
 */

// Choose response fields explicitly so storage configuration and internal version
// identifiers are not automatically exposed when the database model grows.
function publicDocument(record: Document) {
  return {
    id: record.id, patientId: record.patientId, name: record.name, category: record.category,
    s3Key: record.s3Key, uploadedAt: record.uploadedAt, status: record.status,
    contentType: record.contentType, sizeBytes: record.sizeBytes, uploadedBy: record.uploadedBy,
  };
}

// Check chart access before issuing an S3 capability. A 404 also avoids revealing
// whether another patient's chart exists. patientWhere adds the database filter.
async function requirePatient(user: AppUser, id: string) {
  if (user.role === 'patient' && id !== user.patientId) throw new HttpError(404, 'Patient not found.');
  const patient = await Patient.findOne({ where: { id, ...patientWhere(user, 'id') } });
  if (!patient) throw new HttpError(404, 'Patient not found.');
  return patient;
}

// The document ID alone is never proof of access. Apply the patient's chart
// boundary when fetching metadata, before touching S3 or signing a download.
async function requireDocument(user: AppUser, id: string) {
  const record = await Document.findOne({ where: { id, ...patientWhere(user) } });
  if (!record) throw new HttpError(404, 'Document not found.');
  return record;
}

// Injecting storage keeps AWS calls separate from EHR rules. Production passes
// the S3 adapter; integration tests pass an in-memory adapter using the same API.
export function createDocumentService(storage: DocumentStorage) {
  return {
    async list(user: AppUser, patientId?: string) {
      // A selected chart narrows the existing access boundary; it cannot expand
      // a patient's access. Without a selection, staff can list all chart documents.
      if (patientId) await requirePatient(user, patientId);
      const where = { ...patientWhere(user), ...(patientId ? { patientId } : {}) };
      const records = await Document.findAll({ where, order: [['uploadedAt', 'DESC'], ['id', 'ASC']] });
      return records.map(publicDocument);
    },
    async beginUpload(user: AppUser, body: unknown) {
      const input = parseUpload(body);
      await requirePatient(user, input.patientId);
      // Generate the key on the server. Keeping filenames and patient identifiers
      // out of S3 object names reduces information exposed in URLs and AWS logs.
      const id = randomUUID();
      const bucket = storage.bucket();
      const key = `documents/${id}`;
      // Sign first so a missing AWS profile does not leave a database row behind.
      // The browser receives the form only after the pending row is saved below.
      const upload = await storage.createUpload({
        id, bucket, key, contentType: input.contentType, sizeBytes: input.sizeBytes,
      });
      // "pending" is an upload reservation, not evidence that a file exists.
      // Signing lasts five minutes; the longer confirmation window allows retries
      // after the browser finishes transferring the file but loses its connection.
      const record = await Document.create({
        id, patientId: input.patientId, name: input.name, category: input.category,
        s3Key: key, storageBucket: bucket, contentType: input.contentType, sizeBytes: input.sizeBytes,
        status: 'pending', uploadedBy: user.id, uploadExpiresAt: new Date(Date.now() + 15 * 60_000),
      });
      return { document: publicDocument(record), upload, expiresIn: UPLOAD_URL_SECONDS };
    },
    async completeUpload(user: AppUser, id: string) {
      const record = await requireDocument(user, id);
      if (record.uploadedBy !== user.id && user.role !== 'admin') throw new HttpError(403, 'Only the uploader or an administrator can confirm this upload.');
      // Confirmation is idempotent: retrying after success returns the same ready
      // record and never switches it to a newer object version.
      if (record.status === 'ready') return publicDocument(record);
      if (record.status !== 'pending' || !record.storageBucket) throw new HttpError(409, 'This document has no pending upload.');
      if (!record.uploadExpiresAt || record.uploadExpiresAt.getTime() < Date.now()) throw new HttpError(410, 'This upload has expired. Please upload the file again.');
      // Never trust a browser's "upload succeeded" claim. Read the real S3 metadata
      // and the file signature of the inspected version before making it available.
      const object = await storage.inspect({ bucket: record.storageBucket, key: record.s3Key });
      if (!object.versionId || object.versionId === 'null' || object.documentId !== record.id ||
          object.contentType !== record.contentType || object.sizeBytes !== record.sizeBytes || object.encryption !== 'AES256' ||
          !isDocumentHeader(record.contentType!, object.header)) {
        throw new HttpError(422, 'The uploaded file does not match its expected type, size, or upload details. Please upload a matching file.');
      }
      // S3 verification happens outside the transaction so a network request does
      // not hold a database lock. The row lock below serializes simultaneous
      // confirmations: the first verified version wins and later requests reuse it.
      return sequelize.transaction(async (transaction) => {
        const locked = await Document.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
        if (!locked) throw new HttpError(404, 'Document not found.');
        if (locked.status === 'ready') return publicDocument(locked);
        await locked.update({ status: 'ready', s3VersionId: object.versionId, uploadedAt: new Date() }, { transaction });
        return publicDocument(locked);
      });
    },
    async download(user: AppUser, id: string) {
      const record = await requireDocument(user, id);
      if (record.status !== 'ready' || !record.storageBucket || !record.s3VersionId) throw new HttpError(409, 'This document is not available for download.');
      // A fresh permission check grants only a short-lived download of the saved
      // version. The returned URL is a bearer capability; treat it as private.
      return { url: await storage.download({
        bucket: record.storageBucket, key: record.s3Key, versionId: record.s3VersionId, name: record.name,
      }), expiresIn: DOWNLOAD_URL_SECONDS };
    },
  };
}

export type DocumentService = ReturnType<typeof createDocumentService>;
