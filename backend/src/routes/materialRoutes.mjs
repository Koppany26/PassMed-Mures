import express from 'express';
import { getTopicMaterials, uploadTopicMaterial, deleteTopicMaterial } from '../controllers/materialController.mjs';
import { fileUpload } from '../controllers/importController.mjs';
import { authenticate, authorize } from '../middleware/authMiddleware.mjs';

const router = express.Router();

router.get('/topics/:topicId', authenticate, getTopicMaterials);
router.post(
    '/topics/:topicId',
    authenticate,
    authorize('TEACHER', 'ADMIN'),
    fileUpload.single('file'),
    uploadTopicMaterial,
);
router.delete('/:id', authenticate, authorize('TEACHER', 'ADMIN'), deleteTopicMaterial);

export default router;
