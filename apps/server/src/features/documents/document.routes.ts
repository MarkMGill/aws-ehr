import { Router } from 'express';
import { asyncHandler } from '../../middleware/async-handler.js';
import { createDocumentController } from './document.controller.js';
import { createDocumentService } from './document.service.js';
import { createS3DocumentStorage, type DocumentStorage } from './document.storage.js';

// app.ts mounts this router behind requireAuth and requireRole. The factory uses
// real S3 by default, while tests can inject storage without changing auth rules.
export function createDocumentRouter(storage: DocumentStorage = createS3DocumentStorage()) {
  const router = Router();
  const controller = createDocumentController(createDocumentService(storage));
  // Responses can contain patient metadata or signed capabilities, so avoid caching.
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.get('/', asyncHandler(controller.list));
  // Three separate steps: reserve/sign -> verify transfer -> authorize download.
  // These routes accept JSON metadata; file bytes travel from the browser to S3.
  router.post('/uploads', asyncHandler(controller.beginUpload));
  router.post('/:id/complete', asyncHandler(controller.completeUpload));
  router.post('/:id/download', asyncHandler(controller.download));
  return router;
}
