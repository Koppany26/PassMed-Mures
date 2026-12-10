import express from 'express';
import {
    generatePaperSheet,
    listPaperSheets,
    getPaperSheetById,
    uploadPaperSheetScan,
    gradePaperSheet,
} from '../controllers/paperSheetController.mjs';
import { fileUpload } from '../controllers/importController.mjs';
import { authenticate } from '../middleware/authMiddleware.mjs';

const router = express.Router();

router.use(authenticate);

router.get('/', listPaperSheets);
router.post('/generate', generatePaperSheet);
router.get('/:id', getPaperSheetById);
router.post('/:id/scan', fileUpload.single('file'), uploadPaperSheetScan);
router.post('/:id/grade', gradePaperSheet);

export default router;
