import express from 'express';
import { listTeachers, addTeacher, removeTeacher } from '../controllers/adminController.mjs';
import { authenticate, authorize } from '../middleware/authMiddleware.mjs';

const router = express.Router();

router.use(authenticate, authorize('ADMIN'));

router.get('/teachers', listTeachers);
router.post('/teachers', addTeacher);
router.delete('/teachers/:id', removeTeacher);

export default router;
