/* 
Teszt kitöltések útvonalai
*/

import express from 'express';
import {
    submitAttempt,
    abandonAttempt,
    logProctorEvent,
    getAttemptById,
    getMyAttempts,
} from '../controllers/attemptController.mjs';
import { authenticate } from '../middleware/authMiddleware.mjs';

const router = express.Router();

// Saját kitöltések listája
router.get('/my', authenticate, getMyAttempts);

// Kitöltés beadása / megszakítása / felügyeleti esemény
router.post('/:id/submit', authenticate, submitAttempt);
router.post('/:id/abandon', authenticate, abandonAttempt);
router.post('/:id/events', authenticate, logProctorEvent);

// Kitöltés részletei
router.get('/:id', authenticate, getAttemptById);

export default router;
