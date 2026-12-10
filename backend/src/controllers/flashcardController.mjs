/*
Tanulókártyák (Flashcards) — Spaced Repetition kezelése diákoknak
*/
import { and, asc, eq, inArray } from 'drizzle-orm';
import { db } from '../db_drizzle/index.js';
import { flashcards } from '../db_drizzle/flashcards.js';
import { questions, options, topics, questionTopics } from '../db_drizzle/questions.js';
import { attempts, studentAnswers } from '../db_drizzle/tests.js';

function computeNextReview(rating, currentReviewCount) {
    const now = Date.now();
    const hour = 60 * 60 * 1000;
    const day = 24 * hour;
    const multiplier = Math.min(4, Math.max(1, currentReviewCount + 1));

    // rating: 1 = Nem tudtam (legnehezebb), 5 = Könnyű (legkönnyebb)
    // DB constraint: difficulty BETWEEN 1 AND 5 (5 = legnehezebb, 1 = legkönnyebb)
    switch (rating) {
        case 1:
            return { difficulty: 5, nextReviewAt: new Date(now + 10 * 60 * 1000) };
        case 2:
            return { difficulty: 4, nextReviewAt: new Date(now + 1 * day) };
        case 3:
            return { difficulty: 3, nextReviewAt: new Date(now + 3 * day * multiplier) };
        case 4:
            return { difficulty: 2, nextReviewAt: new Date(now + 7 * day * multiplier) };
        case 5:
        default:
            return { difficulty: 1, nextReviewAt: new Date(now + 14 * day * multiplier) };
    }
}

export const getMyFlashcards = async (req, res) => {
    try {
        const studentId = req.user.id;
        const dueOnly = req.query.dueOnly === 'true';
        const topicId = req.query.topicId ? Number(req.query.topicId) : null;

        if (topicId !== null && (!Number.isInteger(topicId) || topicId < 1)) {
            return res.status(400).json({ success: false, message: 'Érvénytelen témakörazonosító.' });
        }

        let allowedQuestionIds = null;
        if (topicId !== null) {
            const topicLinks = await db.select({ questionId: questionTopics.questionId })
                .from(questionTopics)
                .where(eq(questionTopics.topicId, topicId));
            allowedQuestionIds = topicLinks.map(l => l.questionId);
            if (allowedQuestionIds.length === 0) {
                return res.status(200).json({ success: true, flashcards: [], dueCount: 0, totalCount: 0 });
            }
        }

        const filters = [eq(flashcards.studentId, studentId)];
        if (allowedQuestionIds) {
            filters.push(inArray(flashcards.questionId, allowedQuestionIds));
        }

        const rows = await db.select({
            id: flashcards.id,
            questionId: flashcards.questionId,
            difficulty: flashcards.difficulty,
            lastReviewedAt: flashcards.lastReviewedAt,
            nextReviewAt: flashcards.nextReviewAt,
            reviewCount: flashcards.reviewCount,
            createdAt: flashcards.createdAt,
            questionText: questions.questionText,
            explanation: questions.explanation,
            answerType: questions.answerType,
        }).from(flashcards)
            .innerJoin(questions, eq(flashcards.questionId, questions.id))
            .where(and(...filters))
            .orderBy(asc(flashcards.nextReviewAt), asc(flashcards.id));

        const now = new Date();
        const detailed = [];
        let dueCount = 0;

        for (const row of rows) {
            const isDue = !row.nextReviewAt || new Date(row.nextReviewAt) <= now;
            if (isDue) dueCount++;
            if (dueOnly && !isDue) continue;

            const [opts, qTopics] = await Promise.all([
                db.select().from(options)
                    .where(eq(options.questionId, row.questionId))
                    .orderBy(asc(options.order)),
                db.select({ id: topics.id, name: topics.name })
                    .from(questionTopics)
                    .innerJoin(topics, eq(questionTopics.topicId, topics.id))
                    .where(eq(questionTopics.questionId, row.questionId))
                    .orderBy(asc(topics.name)),
            ]);

            detailed.push({
                ...row,
                isDue,
                options: opts,
                correctOptions: opts.filter(o => o.isCorrect).map(o => o.optionText),
                topics: qTopics,
            });
        }

        return res.status(200).json({
            success: true,
            flashcards: detailed,
            dueCount,
            totalCount: rows.length,
        });
    } catch (error) {
        console.error('Tanulókártyák lekérési hiba:', error);
        return res.status(500).json({ success: false, message: 'A tanulókártyák betöltése nem sikerült.' });
    }
};

export const createFlashcard = async (req, res) => {
    try {
        const questionId = Number(req.body?.questionId);
        if (!Number.isInteger(questionId) || questionId < 1) {
            return res.status(400).json({ success: false, message: 'Érvénytelen kérdésazonosító.' });
        }

        const q = await db.select({ id: questions.id }).from(questions)
            .where(eq(questions.id, questionId)).limit(1);
        if (q.length === 0) {
            return res.status(404).json({ success: false, message: 'A kérdés nem található.' });
        }

        const existing = await db.select().from(flashcards).where(and(
            eq(flashcards.studentId, req.user.id),
            eq(flashcards.questionId, questionId),
        )).limit(1);

        if (existing.length > 0) {
            return res.status(200).json({
                success: true,
                alreadyExists: true,
                message: 'Ez a kérdés már szerepel a tanulókártyáid között.',
                flashcard: existing[0],
            });
        }

        const inserted = await db.insert(flashcards).values({
            studentId: req.user.id,
            questionId,
            difficulty: 3,
            nextReviewAt: new Date(),
        }).returning();

        return res.status(201).json({
            success: true,
            alreadyExists: false,
            message: 'Kérdés hozzáadva a tanulókártyákhoz!',
            flashcard: inserted[0],
        });
    } catch (error) {
        console.error('Tanulókártya létrehozási hiba:', error);
        return res.status(500).json({ success: false, message: 'A tanulókártya létrehozása nem sikerült.' });
    }
};

export const generateFlashcardsFromTopic = async (req, res) => {
    try {
        const topicId = Number(req.body?.topicId);
        if (!Number.isInteger(topicId) || topicId < 1) {
            return res.status(400).json({ success: false, message: 'Válassz érvényes témakört.' });
        }

        const topicQuestions = await db.select({ questionId: questionTopics.questionId })
            .from(questionTopics)
            .where(eq(questionTopics.topicId, topicId));

        if (topicQuestions.length === 0) {
            return res.status(400).json({ success: false, message: 'Ehhez a témakörhöz még nem tartozik kérdés.' });
        }

        const qIds = [...new Set(topicQuestions.map(q => q.questionId))];
        const existing = await db.select({ questionId: flashcards.questionId })
            .from(flashcards)
            .where(and(
                eq(flashcards.studentId, req.user.id),
                inArray(flashcards.questionId, qIds),
            ));
        const existingSet = new Set(existing.map(e => e.questionId));
        const toInsert = qIds.filter(id => !existingSet.has(id));

        if (toInsert.length > 0) {
            const now = new Date();
            await db.insert(flashcards).values(toInsert.map(questionId => ({
                studentId: req.user.id,
                questionId,
                difficulty: 3,
                nextReviewAt: now,
            }))).onConflictDoNothing();
        }

        return res.status(201).json({
            success: true,
            addedCount: toInsert.length,
            totalTopicQuestions: qIds.length,
            message: toInsert.length > 0
                ? `${toInsert.length} új tanulókártya hozzáadva a témakörből.`
                : 'A témakör minden kérdése már a tanulókártyáid között van.',
        });
    } catch (error) {
        console.error('Témaköri tanulókártya generálási hiba:', error);
        return res.status(500).json({ success: false, message: 'A tanulókártyák generálása nem sikerült.' });
    }
};

export const generateFlashcardsFromAttempt = async (req, res) => {
    try {
        const attemptId = Number(req.params.attemptId);
        if (!Number.isInteger(attemptId) || attemptId < 1) {
            return res.status(400).json({ success: false, message: 'Érvénytelen kitöltés-azonosító.' });
        }

        const attempt = await db.select().from(attempts).where(eq(attempts.id, attemptId)).limit(1);
        if (attempt.length === 0 || attempt[0].studentId !== req.user.id) {
            return res.status(404).json({ success: false, message: 'Kitöltés nem található.' });
        }
        if (attempt[0].status !== 'COMPLETED') {
            return res.status(400).json({ success: false, message: 'Csak befejezett kitöltésből készíthetők tanulókártyák.' });
        }

        const wrongAnswers = await db.select({ questionId: studentAnswers.questionId })
            .from(studentAnswers)
            .where(and(
                eq(studentAnswers.attemptId, attemptId),
                eq(studentAnswers.isCorrect, false),
            ));

        if (wrongAnswers.length === 0) {
            return res.status(200).json({
                success: true,
                addedCount: 0,
                message: 'Nem volt hibás válasz ebben a kitöltésben!',
            });
        }

        const qIds = [...new Set(wrongAnswers.map(a => a.questionId))];
        const existing = await db.select({ questionId: flashcards.questionId })
            .from(flashcards)
            .where(and(
                eq(flashcards.studentId, req.user.id),
                inArray(flashcards.questionId, qIds),
            ));
        const existingSet = new Set(existing.map(e => e.questionId));
        const toInsert = qIds.filter(id => !existingSet.has(id));

        if (toInsert.length > 0) {
            const now = new Date();
            await db.insert(flashcards).values(toInsert.map(questionId => ({
                studentId: req.user.id,
                questionId,
                difficulty: 4,
                nextReviewAt: now,
            }))).onConflictDoNothing();
        }

        return res.status(201).json({
            success: true,
            addedCount: toInsert.length,
            message: toInsert.length > 0
                ? `${toInsert.length} hibás kérdés hozzáadva a tanulókártyákhoz!`
                : 'A hibás kérdések már szerepelnek a tanulókártyáid között.',
        });
    } catch (error) {
        console.error('Kitöltésből tanulókártya generálási hiba:', error);
        return res.status(500).json({ success: false, message: 'A tanulókártyák létrehozása nem sikerült.' });
    }
};

export const reviewFlashcard = async (req, res) => {
    try {
        const cardId = Number(req.params.id);
        const rating = Number(req.body?.rating);
        if (!Number.isInteger(cardId) || cardId < 1 || !Number.isInteger(rating) || rating < 1 || rating > 5) {
            return res.status(400).json({ success: false, message: 'Érvénytelen kártyaazonosító vagy értékelés (1–5).' });
        }

        const existing = await db.select().from(flashcards).where(and(
            eq(flashcards.id, cardId),
            eq(flashcards.studentId, req.user.id),
        )).limit(1);
        if (existing.length === 0) {
            return res.status(404).json({ success: false, message: 'A tanulókártya nem található.' });
        }

        const { difficulty, nextReviewAt } = computeNextReview(rating, existing[0].reviewCount);
        const now = new Date();
        const updated = await db.update(flashcards).set({
            difficulty,
            reviewCount: existing[0].reviewCount + 1,
            lastReviewedAt: now,
            nextReviewAt,
            updatedAt: now,
        }).where(eq(flashcards.id, cardId)).returning();

        return res.status(200).json({
            success: true,
            message: 'Értékelés mentve.',
            flashcard: updated[0],
        });
    } catch (error) {
        console.error('Tanulókártya értékelési hiba:', error);
        return res.status(500).json({ success: false, message: 'Az értékelés mentése nem sikerült.' });
    }
};

export const deleteFlashcard = async (req, res) => {
    try {
        const cardId = Number(req.params.id);
        if (!Number.isInteger(cardId) || cardId < 1) {
            return res.status(400).json({ success: false, message: 'Érvénytelen kártyaazonosító.' });
        }
        const existing = await db.select({ id: flashcards.id }).from(flashcards).where(and(
            eq(flashcards.id, cardId),
            eq(flashcards.studentId, req.user.id),
        )).limit(1);
        if (existing.length === 0) {
            return res.status(404).json({ success: false, message: 'A tanulókártya nem található.' });
        }
        await db.delete(flashcards).where(eq(flashcards.id, cardId));
        return res.status(200).json({ success: true, message: 'Tanulókártya törölve.' });
    } catch (error) {
        console.error('Tanulókártya törlési hiba:', error);
        return res.status(500).json({ success: false, message: 'A tanulókártya törlése nem sikerült.' });
    }
};
