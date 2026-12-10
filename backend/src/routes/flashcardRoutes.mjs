import express from 'express';
import {
    getMyFlashcards,
    createFlashcard,
    generateFlashcardsFromTopic,
    generateFlashcardsFromAttempt,
    reviewFlashcard,
    deleteFlashcard,
} from '../controllers/flashcardController.mjs';
import { authenticate, authorize } from '../middleware/authMiddleware.mjs';

const router = express.Router();

router.use(authenticate, authorize('STUDENT'));

router.get('/', getMyFlashcards);
router.post('/', createFlashcard);
router.post('/from-topic', generateFlashcardsFromTopic);
router.post('/from-attempt/:attemptId', generateFlashcardsFromAttempt);
router.post('/:id/review', reviewFlashcard);
router.delete('/:id', deleteFlashcard);

export default router;
