import type { Response } from 'express';
import type { AuthenticatedRequest } from '../../middleware/require-auth.js';
import { HttpError } from '../../middleware/error-handler.js';
import type { DocumentService } from './document.service.js';

// Controllers handle HTTP inputs/status codes; services enforce chart access and
// perform storage/database work. asyncHandler in the router forwards failures to
// the shared error handler, so controllers do not need repeated try/catch blocks.
export function createDocumentController(service: DocumentService) {
  return {
    async list(req: AuthenticatedRequest, res: Response) {
      // Query parameters can be arrays/objects as well as strings in Express.
      // Validate their shape before passing the optional chart filter to the service.
      const patientId = req.query.patientId;
      if (patientId !== undefined && (typeof patientId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(patientId))) {
        throw new HttpError(400, 'Invalid patient selection.');
      }
      res.json(await service.list(req.user!, patientId));
    },
    async beginUpload(req: AuthenticatedRequest, res: Response) {
      // 201 means the pending document record was created, not that S3 has the file.
      res.status(201).json(await service.beginUpload(req.user!, req.body));
    },
    async completeUpload(req: AuthenticatedRequest, res: Response) {
      res.json(await service.completeUpload(req.user!, String(req.params.id)));
    },
    async download(req: AuthenticatedRequest, res: Response) {
      res.json(await service.download(req.user!, String(req.params.id)));
    },
  };
}
