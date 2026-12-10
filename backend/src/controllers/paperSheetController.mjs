/*
Papíralapú válaszlap generálás, képes beolvasás (OMR) és javítás
*/
import crypto from 'crypto';
import path from 'path';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../db_drizzle/index.js';
import {
    tests,
    testQuestions,
    testAssignments,
    attempts,
    paperAnswerSheets,
    paperAnswers,
    paperAnswerOptions,
    studentAnswers,
    studentAnswerOptions,
} from '../db_drizzle/tests.js';
import { questions, options } from '../db_drizzle/questions.js';
import { users, groups, groupMembers } from '../db_drizzle/users.js';
import { canStudentAccessTest } from './testsController.mjs';

async function loadTestQuestionsWithOptions(testId, hideCorrect = false) {
    const tqList = await db.select().from(testQuestions)
        .where(eq(testQuestions.testId, testId))
        .orderBy(asc(testQuestions.order));

    const result = [];
    for (const tq of tqList) {
        const qRows = await db.select().from(questions).where(eq(questions.id, tq.questionId)).limit(1);
        if (qRows.length === 0) continue;
        const q = qRows[0];
        const opts = await db.select().from(options)
            .where(eq(options.questionId, q.id))
            .orderBy(asc(options.order));
        result.push({
            id: q.id,
            questionText: q.questionText,
            answerType: q.answerType,
            points: tq.points || 1,
            explanation: hideCorrect ? undefined : q.explanation,
            options: hideCorrect
                ? opts.map(({ isCorrect, ...rest }) => rest)
                : opts,
        });
    }
    return result;
}

async function authorizeSheetAccess(sheetId, user) {
    const rows = await db.select({
        sheet: paperAnswerSheets,
        attempt: attempts,
        test: tests,
        studentName: users.name,
    }).from(paperAnswerSheets)
        .innerJoin(attempts, eq(paperAnswerSheets.attemptId, attempts.id))
        .innerJoin(tests, eq(attempts.testId, tests.id))
        .innerJoin(users, eq(attempts.studentId, users.id))
        .where(eq(paperAnswerSheets.id, sheetId))
        .limit(1);

    if (rows.length === 0) return { error: 'Válaszlap nem található.', status: 404 };
    const record = rows[0];

    if (user.role === 'STUDENT' && record.attempt.studentId !== user.id) {
        return { error: 'Ez a válaszlap nem hozzád tartozik.', status: 403 };
    }
    if (user.role === 'TEACHER') {
        if (record.attempt.isPrivate) {
            return { error: 'Ez a diák privát gyakorlása.', status: 403 };
        }
        if (record.test.teacherId !== user.id) {
            return { error: 'Csak saját teszted válaszlapjait kezelheted.', status: 403 };
        }
    }
    return { record };
}

// --- 1. PAPÍRALAPÚ VÁLASZLAP GENERÁLÁSA ---
export const generatePaperSheet = async (req, res) => {
    try {
        const testId = Number(req.body?.testId);
        const requestedStudentId = req.body?.studentId ? Number(req.body.studentId) : null;

        if (!Number.isInteger(testId) || testId < 1) {
            return res.status(400).json({ success: false, message: 'Érvénytelen tesztazonosító.' });
        }

        const foundTests = await db.select().from(tests).where(eq(tests.id, testId)).limit(1);
        if (foundTests.length === 0) {
            return res.status(404).json({ success: false, message: 'Teszt nem található.' });
        }
        const test = foundTests[0];

        const qList = await loadTestQuestionsWithOptions(testId, req.user.role === 'STUDENT');
        if (qList.length === 0) {
            return res.status(400).json({ success: false, message: 'A teszt még nem tartalmaz kérdéseket.' });
        }

        // Ha a tanár diák megadása nélkül kér nyomtatási sablont
        if ((req.user.role === 'TEACHER' || req.user.role === 'ADMIN') && !requestedStudentId) {
            if (req.user.role === 'TEACHER' && test.teacherId !== req.user.id) {
                return res.status(403).json({ success: false, message: 'Csak saját tesztedhez generálhatsz válaszlapot.' });
            }
            return res.status(200).json({
                success: true,
                templateOnly: true,
                sheet: {
                    sheetCode: `TPL-${test.id}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
                    templateVersion: 1,
                },
                test: { id: test.id, title: test.title, description: test.description, testType: test.testType },
                questions: qList,
            });
        }

        let targetStudentId = req.user.id;
        let isPrivate = false;

        if (req.user.role === 'STUDENT') {
            const access = await canStudentAccessTest(test, req.user.id);
            if (!access.allowed) {
                return res.status(403).json({ success: false, message: 'Ezt a tesztet a tanár nem osztotta meg a csoportoddal.' });
            }
            isPrivate = !access.isGroupShared;
        } else {
            // TEACHER / ADMIN adott diák nevére generál lapot
            if (req.user.role === 'TEACHER' && test.teacherId !== req.user.id) {
                return res.status(403).json({ success: false, message: 'Csak saját tesztedhez generálhatsz válaszlapot.' });
            }
            if (!Number.isInteger(requestedStudentId) || requestedStudentId < 1) {
                return res.status(400).json({ success: false, message: 'Érvénytelen diákazonosító.' });
            }
            const studentRow = await db.select({ id: users.id }).from(users)
                .where(eq(users.id, requestedStudentId)).limit(1);
            if (studentRow.length === 0) {
                return res.status(404).json({ success: false, message: 'A megadott diák nem található.' });
            }
            targetStudentId = requestedStudentId;
            isPrivate = false;
        }

        const sheetCode = `PM-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

        const created = await db.transaction(async (tx) => {
            const insertedAttempt = await tx.insert(attempts).values({
                studentId: targetStudentId,
                testId,
                mode: 'PAPER',
                status: 'IN_PROGRESS',
                isPrivate,
            }).returning();
            const attempt = insertedAttempt[0];

            const insertedSheet = await tx.insert(paperAnswerSheets).values({
                attemptId: attempt.id,
                sheetCode,
                templateVersion: 1,
                status: 'GENERATED',
            }).returning();

            return { attempt, sheet: insertedSheet[0] };
        });

        return res.status(201).json({
            success: true,
            message: 'Papíralapú válaszlap létrehozva! Kinyomtathatod, majd a kitöltött lapról készült fotót feltöltve kijavíthatod.',
            sheet: created.sheet,
            attempt: created.attempt,
            test: { id: test.id, title: test.title, description: test.description, testType: test.testType },
            questions: qList,
        });
    } catch (error) {
        console.error('Válaszlap generálási hiba:', error);
        return res.status(500).json({ success: false, message: 'A válaszlap generálása nem sikerült.' });
    }
};

// --- 2. VÁLASZLAPOK LISTÁZÁSA ---
export const listPaperSheets = async (req, res) => {
    try {
        let rows;
        if (req.user.role === 'STUDENT') {
            rows = await db.select({
                id: paperAnswerSheets.id,
                attemptId: paperAnswerSheets.attemptId,
                sheetCode: paperAnswerSheets.sheetCode,
                status: paperAnswerSheets.status,
                scanFileUrl: paperAnswerSheets.scanFileUrl,
                createdAt: paperAnswerSheets.createdAt,
                scannedAt: paperAnswerSheets.scannedAt,
                reviewedAt: paperAnswerSheets.reviewedAt,
                testId: tests.id,
                testTitle: tests.title,
                testType: tests.testType,
                totalScore: attempts.totalScore,
                attemptStatus: attempts.status,
                isPrivate: attempts.isPrivate,
            }).from(paperAnswerSheets)
                .innerJoin(attempts, eq(paperAnswerSheets.attemptId, attempts.id))
                .innerJoin(tests, eq(attempts.testId, tests.id))
                .where(eq(attempts.studentId, req.user.id))
                .orderBy(desc(paperAnswerSheets.createdAt));
        } else {
            const filters = [];
            if (req.user.role === 'TEACHER') {
                filters.push(eq(tests.teacherId, req.user.id));
                filters.push(eq(attempts.isPrivate, false));
            }
            let query = db.select({
                id: paperAnswerSheets.id,
                attemptId: paperAnswerSheets.attemptId,
                sheetCode: paperAnswerSheets.sheetCode,
                status: paperAnswerSheets.status,
                scanFileUrl: paperAnswerSheets.scanFileUrl,
                createdAt: paperAnswerSheets.createdAt,
                scannedAt: paperAnswerSheets.scannedAt,
                reviewedAt: paperAnswerSheets.reviewedAt,
                testId: tests.id,
                testTitle: tests.title,
                testType: tests.testType,
                studentId: users.id,
                studentName: users.name,
                totalScore: attempts.totalScore,
                attemptStatus: attempts.status,
            }).from(paperAnswerSheets)
                .innerJoin(attempts, eq(paperAnswerSheets.attemptId, attempts.id))
                .innerJoin(tests, eq(attempts.testId, tests.id))
                .innerJoin(users, eq(attempts.studentId, users.id));
            if (filters.length > 0) query = query.where(and(...filters));
            rows = await query.orderBy(desc(paperAnswerSheets.createdAt));
        }

        return res.status(200).json({ success: true, sheets: rows });
    } catch (error) {
        console.error('Válaszlap lista hiba:', error);
        return res.status(500).json({ success: false, message: 'A válaszlapok betöltése nem sikerült.' });
    }
};

// --- 3. VÁLASZLAP RÉSZLETEI (felismert jelölésekkel) ---
export const getPaperSheetById = async (req, res) => {
    try {
        const sheetId = Number(req.params.id);
        if (!Number.isInteger(sheetId) || sheetId < 1) {
            return res.status(400).json({ success: false, message: 'Érvénytelen válaszlap-azonosító.' });
        }
        const access = await authorizeSheetAccess(sheetId, req.user);
        if (access.error) {
            return res.status(access.status).json({ success: false, message: access.error });
        }
        const { sheet, attempt, test, studentName } = access.record;
        const hideCorrect = req.user.role === 'STUDENT'
            && !(sheet.status === 'GRADED' && test.testType === 'PRACTICE');

        const qList = await loadTestQuestionsWithOptions(test.id, hideCorrect);
        const existingAnswers = await db.select().from(paperAnswers)
            .where(eq(paperAnswers.sheetId, sheet.id));

        const answerByQuestion = new Map();
        for (const ans of existingAnswers) {
            const opts = await db.select({ optionId: paperAnswerOptions.optionId })
                .from(paperAnswerOptions)
                .where(eq(paperAnswerOptions.paperAnswerId, ans.id));
            answerByQuestion.set(ans.questionId, {
                confidence: ans.confidence,
                needsReview: ans.needsReview,
                selectedOptionIds: opts.map(o => o.optionId),
            });
        }

        const questionsWithDetected = qList.map(q => ({
            ...q,
            detected: answerByQuestion.get(q.id) || {
                confidence: null,
                needsReview: false,
                selectedOptionIds: [],
            },
        }));

        return res.status(200).json({
            success: true,
            sheet,
            attempt,
            studentName,
            test: { id: test.id, title: test.title, description: test.description, testType: test.testType },
            questions: questionsWithDetected,
        });
    } catch (error) {
        console.error('Válaszlap részlet hiba:', error);
        return res.status(500).json({ success: false, message: 'A válaszlap betöltése nem sikerült.' });
    }
};

// --- 4. KITÖLTÖTT VÁLASZLAP FOTÓ FELTÖLTÉSE + OMR EREDMÉNYEK MENTÉSE ---
export const uploadPaperSheetScan = async (req, res) => {
    try {
        const sheetId = Number(req.params.id);
        if (!Number.isInteger(sheetId) || sheetId < 1) {
            return res.status(400).json({ success: false, message: 'Érvénytelen válaszlap-azonosító.' });
        }
        const access = await authorizeSheetAccess(sheetId, req.user);
        if (access.error) {
            return res.status(access.status).json({ success: false, message: access.error });
        }
        const { sheet, test } = access.record;
        if (sheet.status === 'GRADED') {
            return res.status(400).json({ success: false, message: 'Ez a válaszlap már ki van javítva.' });
        }
        if (!req.file) {
            return res.status(400).json({ success: false, message: 'Tölts fel egy fotót (JPG, PNG vagy WEBP) a kitöltött válaszlapról.' });
        }
        const ext = path.extname(req.file.originalname || '').toLowerCase();
        if (!['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) {
            return res.status(400).json({ success: false, message: 'Csak JPG, PNG vagy WEBP kép tölthető fel.' });
        }

        let detectedAnswers = [];
        if (req.body?.detectedAnswers) {
            try {
                const parsed = typeof req.body.detectedAnswers === 'string'
                    ? JSON.parse(req.body.detectedAnswers)
                    : req.body.detectedAnswers;
                if (Array.isArray(parsed)) detectedAnswers = parsed;
            } catch (e) {
                return res.status(400).json({ success: false, message: 'Érvénytelen felismert válaszformátum.' });
            }
        }

        const qList = await loadTestQuestionsWithOptions(test.id, false);
        const validOptionsByQuestion = new Map(
            qList.map(q => [q.id, new Set(q.options.map(o => o.id))])
        );

        const detectedByQuestion = new Map();
        for (const item of detectedAnswers) {
            const qid = Number(item?.questionId);
            if (!validOptionsByQuestion.has(qid)) continue;
            const validOpts = validOptionsByQuestion.get(qid);
            const optIds = Array.isArray(item.optionIds)
                ? [...new Set(item.optionIds.map(Number))].filter(id => validOpts.has(id))
                : [];
            const rawConf = typeof item.confidence === 'number' && !Number.isNaN(item.confidence)
                ? Math.min(1, Math.max(0, item.confidence))
                : 0.5;
            detectedByQuestion.set(qid, {
                optionIds: optIds,
                confidence: rawConf,
                needsReview: item.needsReview === true || rawConf < 0.75,
            });
        }

        const scanFileUrl = `/uploads/${path.basename(req.file.path)}`;
        const anyNeedsReview = qList.some(q => {
            const d = detectedByQuestion.get(q.id);
            return !d || d.needsReview;
        });

        const updatedSheet = await db.transaction(async (tx) => {
            await tx.delete(paperAnswers).where(eq(paperAnswers.sheetId, sheet.id));

            for (const q of qList) {
                const det = detectedByQuestion.get(q.id) || {
                    optionIds: [],
                    confidence: 0,
                    needsReview: true,
                };
                const insertedAns = await tx.insert(paperAnswers).values({
                    sheetId: sheet.id,
                    questionId: q.id,
                    confidence: det.confidence,
                    needsReview: det.needsReview,
                }).returning();

                if (det.optionIds.length > 0) {
                    await tx.insert(paperAnswerOptions).values(det.optionIds.map(optionId => ({
                        paperAnswerId: insertedAns[0].id,
                        optionId,
                    })));
                }
            }

            const updated = await tx.update(paperAnswerSheets).set({
                scanFileUrl,
                scannedAt: new Date(),
                status: anyNeedsReview ? 'REVIEW_REQUIRED' : 'SCANNED',
            }).where(eq(paperAnswerSheets.id, sheet.id)).returning();

            return updated[0];
        });

        return res.status(200).json({
            success: true,
            message: 'Kép sikeresen beolvasva! Ellenőrizd a felismert jelöléseket, majd indítsd a javítást.',
            sheet: updatedSheet,
        });
    } catch (error) {
        console.error('Válaszlap szkennelési hiba:', error);
        return res.status(500).json({ success: false, message: 'A válaszlap képének feldolgozása nem sikerült.' });
    }
};

// --- 5. VÁLASZLAP JÓVÁHAGYÁSA ÉS AUTOMATIKUS JAVÍTÁSA ---
export const gradePaperSheet = async (req, res) => {
    try {
        const sheetId = Number(req.params.id);
        if (!Number.isInteger(sheetId) || sheetId < 1) {
            return res.status(400).json({ success: false, message: 'Érvénytelen válaszlap-azonosító.' });
        }
        const access = await authorizeSheetAccess(sheetId, req.user);
        if (access.error) {
            return res.status(access.status).json({ success: false, message: access.error });
        }
        const { sheet, attempt, test } = access.record;

        // Ha vizsgáról van szó, amelyet a tanár osztott meg, csak tanár/admin véglegesítheti a javítást
        if (req.user.role === 'STUDENT' && test.testType === 'EXAM' && !attempt.isPrivate) {
            return res.status(403).json({
                success: false,
                message: 'Éles vizsga papíralapú válaszlapját a tanár ellenőrzi és javítja ki.',
            });
        }
        if (sheet.status === 'GRADED') {
            return res.status(400).json({ success: false, message: 'Ez a válaszlap már ki lett javítva.' });
        }

        const qList = await loadTestQuestionsWithOptions(test.id, false);
        const submittedAnswers = Array.isArray(req.body?.answers) ? req.body.answers : null;

        const chosenByQuestion = new Map();
        if (submittedAnswers) {
            for (const item of submittedAnswers) {
                const qid = Number(item?.questionId);
                if (!Number.isInteger(qid)) continue;
                const optIds = Array.isArray(item.optionIds)
                    ? [...new Set(item.optionIds.map(Number))]
                    : [];
                chosenByQuestion.set(qid, optIds);
            }
        } else {
            const existing = await db.select().from(paperAnswers)
                .where(eq(paperAnswers.sheetId, sheet.id));
            for (const ans of existing) {
                const opts = await db.select({ optionId: paperAnswerOptions.optionId })
                    .from(paperAnswerOptions)
                    .where(eq(paperAnswerOptions.paperAnswerId, ans.id));
                chosenByQuestion.set(ans.questionId, opts.map(o => o.optionId));
            }
        }

        let totalScore = 0;
        const maxScore = qList.reduce((sum, q) => sum + (q.points || 1), 0);
        const feedback = [];
        const gradedRows = [];

        for (const q of qList) {
            const validOptIds = new Set(q.options.map(o => o.id));
            const rawChosen = chosenByQuestion.get(q.id) || [];
            const selectedIds = [...new Set(rawChosen)]
                .filter(id => validOptIds.has(id))
                .sort((a, b) => a - b);

            const correctOpts = q.options.filter(o => o.isCorrect);
            const correctIds = correctOpts.map(o => o.id).sort((a, b) => a - b);
            const isCorrect = correctIds.length > 0
                && correctIds.length === selectedIds.length
                && correctIds.every((val, idx) => val === selectedIds[idx]);

            if (isCorrect) totalScore += q.points || 1;

            gradedRows.push({
                questionId: q.id,
                selectedIds,
                isCorrect,
            });

            feedback.push({
                questionId: q.id,
                questionText: q.questionText,
                isCorrect,
                explanation: q.explanation,
                selectedOptions: q.options.filter(o => selectedIds.includes(o.id)).map(o => o.optionText),
                correctOptions: correctOpts.map(o => o.optionText),
            });
        }

        const now = new Date();
        const result = await db.transaction(async (tx) => {
            // Frissítjük a paper_answers + paper_answer_options táblákat is a jóváhagyott válaszokkal
            await tx.delete(paperAnswers).where(eq(paperAnswers.sheetId, sheet.id));
            for (const row of gradedRows) {
                const pa = await tx.insert(paperAnswers).values({
                    sheetId: sheet.id,
                    questionId: row.questionId,
                    confidence: 1,
                    needsReview: false,
                    reviewedAt: now,
                }).returning();
                if (row.selectedIds.length > 0) {
                    await tx.insert(paperAnswerOptions).values(row.selectedIds.map(optionId => ({
                        paperAnswerId: pa[0].id,
                        optionId,
                    })));
                }
            }

            // Rögzítjük a hivatalos student_answers + student_answer_options sorokat (testtérkép + statisztika miatt)
            await tx.delete(studentAnswers).where(eq(studentAnswers.attemptId, attempt.id));
            for (const row of gradedRows) {
                const sa = await tx.insert(studentAnswers).values({
                    attemptId: attempt.id,
                    questionId: row.questionId,
                    isCorrect: row.isCorrect,
                }).returning();
                if (row.selectedIds.length > 0) {
                    await tx.insert(studentAnswerOptions).values(row.selectedIds.map(optionId => ({
                        studentAnswerId: sa[0].id,
                        optionId,
                    })));
                }
            }

            const updatedAttempt = await tx.update(attempts).set({
                status: 'COMPLETED',
                completedAt: now,
                submittedAt: now,
                totalScore,
            }).where(eq(attempts.id, attempt.id)).returning();

            const updatedSheet = await tx.update(paperAnswerSheets).set({
                status: 'GRADED',
                reviewedAt: now,
            }).where(eq(paperAnswerSheets.id, sheet.id)).returning();

            return { attempt: updatedAttempt[0], sheet: updatedSheet[0] };
        });

        const showFeedback = req.user.role !== 'STUDENT' || test.testType === 'PRACTICE';
        return res.status(200).json({
            success: true,
            message: `Válaszlap kijavítva! Eredmény: ${totalScore}/${maxScore} pont.`,
            totalScore,
            maxScore,
            attempt: result.attempt,
            sheet: result.sheet,
            feedback: showFeedback ? feedback : undefined,
        });
    } catch (error) {
        console.error('Válaszlap javítási hiba:', error);
        return res.status(500).json({ success: false, message: 'A válaszlap javítása nem sikerült.' });
    }
};
