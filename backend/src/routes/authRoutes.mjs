/* 
regisztráció és a bejelentkezés
*/

import express from 'express';
import {
    registerUser,
    loginUser,
    requestTeacherCode,
    verifyTeacherCode,
    getMe,
} from '../controllers/authController.mjs';
import { authenticate } from '../middleware/authMiddleware.mjs';

const router = express.Router();

router.post('/register', registerUser);
router.post('/login', loginUser);
router.post('/teacher/request-code', requestTeacherCode);
router.post('/teacher/verify-code', verifyTeacherCode);
router.get('/me', authenticate, getMe);

export default router;