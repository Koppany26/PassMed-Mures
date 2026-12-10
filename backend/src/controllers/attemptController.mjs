/* 
Teszt kitöltések és eredmények kezelése
*/
import { eq, and, desc, asc, lte } from 'drizzle-orm';
import { db } from '../db_drizzle/index.js';
import {
    tests,
    testQuestions,
    attempts,
    studentAnswers,
    studentAnswerOptions,
    testAssignments,
    proctorEvents,
} from '../db_drizzle/tests.js';
import { groups, groupMembers } from '../db_drizzle/users.js';
import { questions, options } from '../db_drizzle/questions.js';
import { canStudentAccessTest } from './testsController.mjs';

const VALID_PROCTOR_EVENTS = ['TAB_SWITCH', 'WINDOW_BLUR', 'FULLSCREEN_EXIT', 'COPY_PASTE', 'OTHER'];

// --- TESZT KITÖLTÉSÉNEK INDÍTÁSA VAGY FOLYTATÁSA (STUDENT) ---
export const startAttempt = async (req, res) => {
    try {
        const testId = Number(req.params.id);
        const studentId = req.user.id;
        if (!Number.isInteger(testId) || testId < 1) {
            return res.status(400).json({ success: false, message: 'Érvénytelen tesztazonosító.' });
        }

        // Teszt létezik-e és elérhető-e a diák számára?
        const foundTests = await db.select().from(tests).where(eq(tests.id, testId)).limit(1);
        if (foundTests.length === 0) {
            return res.status(404).json({ success: false, message: 'Teszt nem található.' });
        }
        const access = await canStudentAccessTest(foundTests[0], studentId);
        if (!access.allowed) {
            return res.status(403).json({ success: false, message: 'Ezt a tesztet a tanár nem osztotta meg a csoportoddal.' });
        }

        // Ha már van folyamatban lévő online kitöltése, visszaadjuk folytatásra (ne zárja ki a diákot)
        const existing = await db.select().from(attempts)
            .where(and(
                eq(attempts.studentId, studentId),
                eq(attempts.testId, testId),
                eq(attempts.status, 'IN_PROGRESS'),
                eq(attempts.mode, 'ONLINE'),
            ))
            .limit(1);

        if (existing.length > 0) {
            return res.status(200).json({
                success: true,
                resumed: true,
                message: 'Folyamatban lévő kitöltés folytatása.',
                attempt: existing[0],
            });
        }

        // Új kitöltés létrehozása
        // A tanár csak akkor láthatja, ha a teszt meg van osztva a diák egy csoportjával (isGroupShared === true)
        const newAttempt = await db.insert(attempts).values({
            studentId,
            testId,
            mode: 'ONLINE',
            isPrivate: !access.isGroupShared,
        }).returning();

        return res.status(201).json({
            success: true,
            resumed: false,
            message: 'Kitöltés elindítva!',
            attempt: newAttempt[0],
        });
    } catch (error) {
        console.error('Kitöltés indítási hiba:', error);
        return res.status(500).json({ success: false, message: 'Szerverhiba történt.' });
    }
};

// --- FOLYAMATBAN LÉVŐ KITÖLTÉS MEGSZAKÍTÁSA (STUDENT) ---
export const abandonAttempt = async (req, res) => {
    try {
        const attemptId = Number(req.params.id);
        if (!Number.isInteger(attemptId) || attemptId < 1) {
            return res.status(400).json({ success: false, message: 'Érvénytelen kitöltés-azonosító.' });
        }
        const found = await db.select().from(attempts).where(eq(attempts.id, attemptId)).limit(1);
        if (found.length === 0) {
            return res.status(404).json({ success: false, message: 'Kitöltés nem található.' });
        }
        if (found[0].studentId !== req.user.id) {
            return res.status(403).json({ success: false, message: 'Ez a kitöltés nem a te kitöltésed.' });
        }
        if (found[0].status !== 'IN_PROGRESS') {
            return res.status(400).json({ success: false, message: 'Csak folyamatban lévő kitöltés szakítható meg.' });
        }

        const updated = await db.update(attempts)
            .set({ status: 'ABANDONED', completedAt: new Date() })
            .where(eq(attempts.id, attemptId))
            .returning();

        return res.status(200).json({ success: true, message: 'Kitöltés megszakítva.', attempt: updated[0] });
    } catch (error) {
        console.error('Kitöltés megszakítási hiba:', error);
        return res.status(500).json({ success: false, message: 'A kitöltés megszakítása nem sikerült.' });
    }
};

// --- KITÖLTÉS BEADÁSA ÉS AUTOMATIKUS JAVÍTÁS (STUDENT) ---
export const submitAttempt = async (req, res) => {
    try {
        const attemptId = Number(req.params.id);
        const { answers: submittedAnswers } = req.body || {}; // [{ questionId, optionIds: [1,2] }]
        const studentId = req.user.id;

        if (!Number.isInteger(attemptId) || attemptId < 1) {
            return res.status(400).json({ success: false, message: 'Érvénytelen kitöltés-azonosító.' });
        }

        const foundAttempts = await db.select().from(attempts).where(eq(attempts.id, attemptId)).limit(1);
        if (foundAttempts.length === 0) {
            return res.status(404).json({ success: false, message: 'Kitöltés nem található.' });
        }
        const attempt = foundAttempts[0];
        const foundTests = await db.select().from(tests).where(eq(tests.id, attempt.testId)).limit(1);
        const test = foundTests[0];

        if (attempt.studentId !== studentId) {
            return res.status(403).json({ success: false, message: 'Ez a kitöltés nem a te kitöltésed.' });
        }

        if (attempt.status === 'COMPLETED') {
            return res.status(400).json({ success: false, message: 'Ez a kitöltés már be van fejezve.' });
        }
        if (attempt.status === 'ABANDONED') {
            return res.status(400).json({ success: false, message: 'Ez a kitöltés már meg lett szakítva.' });
        }

        if (!submittedAnswers || !Array.isArray(submittedAnswers)) {
            return res.status(400).json({ success: false, message: 'Az answers mező kötelező és tömbnek kell lennie.' });
        }

        // Teszt kérdéseinek betöltése pontszámokkal és sorrenddel
        const tqList = await db.select().from(testQuestions)
            .where(eq(testQuestions.testId, attempt.testId))
            .orderBy(asc(testQuestions.order));

        const maxScore = tqList.reduce((total, tq) => total + (tq.points || 1), 0);
        const pointsByQuestion = new Map(tqList.map(tq => [tq.questionId, tq.points || 1]));
        const submittedByQuestion = new Map();
        for (const answer of submittedAnswers) {
            const questionId = Number(answer?.questionId);
            if (!pointsByQuestion.has(questionId)) {
                return res.status(400).json({ success: false, message: 'A válasz olyan kérdéshez tartozik, amely nincs a tesztben.' });
            }
            if (submittedByQuestion.has(questionId) || !Array.isArray(answer.optionIds)) {
                return res.status(400).json({ success: false, message: 'Érvénytelen vagy ismételt válasz.' });
            }
            submittedByQuestion.set(questionId, [...new Set(answer.optionIds.map(Number))]);
        }

        // Előzetes validáció és pontozás mielőtt bármit kiírunk az adatbázisba
        let totalScore = 0;
        const preparedRecords = [];
        const feedback = [];

        for (const tq of tqList) {
            const questionId = tq.questionId;
            const optionIds = submittedByQuestion.get(questionId) || [];

            const qList = await db.select().from(questions).where(eq(questions.id, questionId)).limit(1);
            if (qList.length === 0) continue;
            const question = qList[0];

            const allOpts = await db.select().from(options)
                .where(eq(options.questionId, question.id))
                .orderBy(asc(options.order));
            const validOptionIds = new Set(allOpts.map(option => option.id));

            const submittedIds = [...new Set(optionIds)].sort((a, b) => a - b);
            if (submittedIds.some(optionId => !Number.isInteger(optionId) || !validOptionIds.has(optionId))) {
                return res.status(400).json({ success: false, message: 'A válaszlehetőség nem tartozik ehhez a kérdéshez.' });
            }

            const correctOpts = allOpts.filter(o => o.isCorrect);
            const correctIds = correctOpts.map(o => o.id).sort((a, b) => a - b);
            const questionPoints = pointsByQuestion.get(question.id) || 1;

            const isCorrect = correctIds.length > 0
                && correctIds.length === submittedIds.length
                && correctIds.every((val, idx) => val === submittedIds[idx]);

            if (isCorrect) {
                totalScore += questionPoints;
            }

            const selectedOpts = allOpts.filter(o => submittedIds.includes(o.id));
            feedback.push({
                questionId: question.id,
                questionText: question.questionText,
                isCorrect,
                explanation: question.explanation,
                selectedOptions: selectedOpts.map(option => option.optionText),
                correctOptions: correctOpts.map(option => option.optionText),
            });

            preparedRecords.push({
                questionId: question.id,
                isCorrect,
                optionIds: submittedIds,
            });
        }

        const now = new Date();
        const updatedAttempt = await db.transaction(async (tx) => {
            await tx.delete(studentAnswers).where(eq(studentAnswers.attemptId, attempt.id));

            for (const rec of preparedRecords) {
                const newAnswer = await tx.insert(studentAnswers).values({
                    attemptId: attempt.id,
                    questionId: rec.questionId,
                    isCorrect: rec.isCorrect,
                }).returning();

                if (rec.optionIds.length > 0) {
                    await tx.insert(studentAnswerOptions).values(rec.optionIds.map(optionId => ({
                        studentAnswerId: newAnswer[0].id,
                        optionId,
                    })));
                }
            }

            const updated = await tx.update(attempts)
                .set({
                    status: 'COMPLETED',
                    completedAt: now,
                    submittedAt: now,
                    totalScore,
                })
                .where(eq(attempts.id, attempt.id))
                .returning();
            return updated[0];
        });

        return res.status(200).json({
            success: true,
            message: 'Kitöltés beadva és kijavítva!',
            attempt: updatedAttempt,
            totalScore,
            maxScore,
            feedback: test?.testType === 'PRACTICE' ? feedback : undefined,
        });
    } catch (error) {
        console.error('Kitöltés beadási hiba:', error);
        return res.status(500).json({ success: false, message: 'Szerverhiba történt.' });
    }
};

export const logProctorEvent = async (req, res) => {
    try {
        const attemptId = Number(req.params.id);
        const eventType = req.body?.eventType;
        const metadata = req.body?.metadata;
        if (!Number.isInteger(attemptId) || attemptId < 1
            || !VALID_PROCTOR_EVENTS.includes(eventType)) {
            return res.status(400).json({ success: false, message: 'Érvénytelen felügyeleti esemény.' });
        }
        const attemptRows = await db.select().from(attempts)
            .where(eq(attempts.id, attemptId)).limit(1);
        if (attemptRows.length === 0) {
            return res.status(404).json({ success: false, message: 'Kitöltés nem található.' });
        }
        const attempt = attemptRows[0];
        if (attempt.studentId !== req.user.id) {
            return res.status(403).json({ success: false, message: 'Ez a kitöltés nem a te kitöltésed.' });
        }
        if (attempt.status !== 'IN_PROGRESS') {
            return res.status(400).json({ success: false, message: 'A kitöltés már nem aktív.' });
        }
        const test = await db.select({
            testType: tests.testType,
            allowTabSwitch: tests.allowTabSwitch,
        }).from(tests).where(eq(tests.id, attempt.testId)).limit(1);
        if (test.length === 0 || test[0].testType !== 'EXAM' || test[0].allowTabSwitch) {
            return res.status(400).json({ success: false, message: 'Ehhez a teszthez nem tartozik laphagyás-naplózás.' });
        }

        const serializedMetadata = metadata === undefined || metadata === null
            ? null
            : (typeof metadata === 'string' ? metadata.slice(0, 500) : JSON.stringify(metadata).slice(0, 500));

        await db.insert(proctorEvents).values({
            attemptId,
            eventType,
            metadata: serializedMetadata,
        });
        return res.status(201).json({ success: true });
    } catch (error) {
        console.error('Felügyeleti esemény mentési hiba:', error);
        return res.status(500).json({ success: false, message: 'Az esemény naplózása nem sikerült.' });
    }
};

// --- KITÖLTÉS RÉSZLETEI (eredménnyel) ---
export const getAttemptById = async (req, res) => {
    try {
        const attemptId = Number(req.params.id);
        const userId = req.user.id;
        const userRole = req.user.role;

        if (!Number.isInteger(attemptId) || attemptId < 1) {
            return res.status(400).json({ success: false, message: 'Érvénytelen kitöltés-azonosító.' });
        }

        const foundAttempts = await db.select().from(attempts).where(eq(attempts.id, attemptId)).limit(1);
        if (foundAttempts.length === 0) {
            return res.status(404).json({ success: false, message: 'Kitöltés nem található.' });
        }
        const attempt = foundAttempts[0];

        if (userRole === 'STUDENT' && attempt.studentId !== userId) {
            return res.status(403).json({ success: false, message: 'Ez a kitöltés nem a te kitöltésed.' });
        }
        if (userRole === 'TEACHER') {
            if (attempt.isPrivate) {
                return res.status(403).json({ success: false, message: 'Ez a diák privát gyakorlása.' });
            }
            const sharedAttempt = await db.select({ testId: testAssignments.testId })
                .from(testAssignments)
                .innerJoin(groups, eq(testAssignments.groupId, groups.id))
                .innerJoin(groupMembers, eq(groups.id, groupMembers.groupId))
                .where(and(
                    eq(testAssignments.testId, attempt.testId),
                    eq(groups.teacherId, userId),
                    eq(groupMembers.studentId, attempt.studentId),
                    lte(testAssignments.createdAt, attempt.startedAt),
                    lte(groupMembers.joinedAt, attempt.startedAt),
                )).limit(1);
            if (sharedAttempt.length === 0) {
                return res.status(403).json({ success: false, message: 'Csak saját csoportban megosztott teszt kitöltéseit nézheted meg.' });
            }
        }

        const foundTests = await db.select().from(tests).where(eq(tests.id, attempt.testId)).limit(1);
        const test = foundTests[0];
        const canSeeCorrectAnswers = userRole !== 'STUDENT'
            || (attempt.status === 'COMPLETED' && test?.testType === 'PRACTICE');

        const answers = await db.select().from(studentAnswers).where(eq(studentAnswers.attemptId, attempt.id));

        const detailedAnswers = [];
        for (const ans of answers) {
            const qList = await db.select().from(questions).where(eq(questions.id, ans.questionId)).limit(1);
            if (qList.length === 0) continue;
            const question = qList[0];

            const selectedOpts = await db.select({
                optionId: studentAnswerOptions.optionId,
                optionText: options.optionText,
            }).from(studentAnswerOptions)
                .innerJoin(options, eq(studentAnswerOptions.optionId, options.id))
                .where(eq(studentAnswerOptions.studentAnswerId, ans.id));

            const selectedOptionIds = selectedOpts.map(so => so.optionId).sort((a, b) => a - b);

            const correctOpts = await db.select().from(options)
                .where(and(eq(options.questionId, question.id), eq(options.isCorrect, true)));
            const correctOptionIds = correctOpts.map(o => o.id).sort((a, b) => a - b);

            const item = {
                questionId: question.id,
                questionText: question.questionText,
                selectedOptionIds,
                selectedOptions: selectedOpts.map(so => so.optionText),
                isCorrect: ans.isCorrect,
            };
            if (canSeeCorrectAnswers) {
                item.correctOptionIds = correctOptionIds;
                item.correctOptions = correctOpts.map(o => o.optionText);
                item.explanation = question.explanation;
            }
            detailedAnswers.push(item);
        }

        const events = userRole !== 'STUDENT'
            ? await db.select().from(proctorEvents)
                .where(eq(proctorEvents.attemptId, attempt.id))
                .orderBy(asc(proctorEvents.occurredAt))
            : undefined;

        return res.status(200).json({
            success: true,
            attempt: { ...attempt, test, answers: detailedAnswers, proctorEvents: events }
        });
    } catch (error) {
        console.error('Kitöltés részlet hiba:', error);
        return res.status(500).json({ success: false, message: 'Szerverhiba történt.' });
    }
};

// --- DIAK SAJÁT KITÖLTÉSEINEK LISTÁJA ---
export const getMyAttempts = async (req, res) => {
    try {
        const studentId = req.user.id;

        const result = await db.select().from(attempts)
            .where(eq(attempts.studentId, studentId))
            .orderBy(desc(attempts.startedAt));

        const detailed = [];
        for (const att of result) {
            const foundTests = await db.select().from(tests).where(eq(tests.id, att.testId)).limit(1);
            const tqRows = await db.select({ points: testQuestions.points })
                .from(testQuestions)
                .where(eq(testQuestions.testId, att.testId));
            const maxScore = tqRows.reduce((sum, row) => sum + (row.points || 1), 0);
            detailed.push({
                ...att,
                testTitle: foundTests.length > 0 ? foundTests[0].title : 'Ismeretlen teszt',
                testType: foundTests.length > 0 ? foundTests[0].testType : 'PRACTICE',
                maxScore,
            });
        }

        return res.status(200).json({ success: true, attempts: detailed });
    } catch (error) {
        console.error('Kitöltés lista hiba:', error);
        return res.status(500).json({ success: false, message: 'Szerverhiba történt.' });
    }
};
