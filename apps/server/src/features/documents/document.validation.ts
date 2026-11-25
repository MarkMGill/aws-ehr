import { z } from 'zod';
import { HttpError } from '../../middleware/error-handler.js';

// Frontend checks help the user, but these server limits are authoritative.
// MiB means 1024 * 1024 bytes; the UI uses the familiar "10 MB" label.
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
export const UPLOAD_URL_SECONDS = 300;
export const DOWNLOAD_URL_SECONDS = 60;
export const documentTypes = ['application/pdf', 'image/png', 'image/jpeg'] as const;
export type DocumentContentType = typeof documentTypes[number];

// Accept metadata only, never a bucket, S3 key, uploader, or ready status supplied
// by the caller. strict() rejects those extra fields; the service chooses them.
// Filename/type agreement is a first check, followed by actual byte inspection.
export const uploadSchema = z.object({
  patientId: z.string().min(1).max(80).regex(/^[a-zA-Z0-9_-]+$/),
  name: z.string().trim().min(1).max(180).refine((name) => !/[\x00-\x1f\x7f/\\]/.test(name), 'Invalid filename.'),
  category: z.enum(['lab', 'care-plan', 'referral', 'other']),
  contentType: z.enum(documentTypes),
  sizeBytes: z.number().int().positive().max(MAX_DOCUMENT_BYTES),
}).strict().superRefine((data, context) => {
  const extensions = { 'application/pdf': /\.pdf$/i, 'image/png': /\.png$/i, 'image/jpeg': /\.jpe?g$/i };
  if (!extensions[data.contentType].test(data.name)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Filename does not match the selected file type.' });
  }
});
export type UploadInput = z.infer<typeof uploadSchema>;

export function parseUpload(value: unknown): UploadInput {
  const result = uploadSchema.safeParse(value);
  if (!result.success) throw new HttpError(400, 'Choose a patient, category, and a PDF, PNG, or JPEG file up to 10 MB with a matching filename extension.');
  return result.data;
}

// MIME strings and extensions are claims, so also check common file signatures.
// This is a basic format check, not malware detection or a full PDF/image parser.
export function isDocumentHeader(type: string, bytes: Uint8Array): boolean {
  if (type === 'application/pdf') return Buffer.from(bytes.subarray(0, 5)).toString('ascii') === '%PDF-';
  if (type === 'image/png') return Buffer.from(bytes.subarray(0, 8)).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (type === 'image/jpeg') return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  return false;
}
