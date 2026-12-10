/* 
Teszt kezelése
*/
import { eq, desc, asc, and, inArray, isNull, or, ne, notInArray } from 'drizzle-orm';
import { db } from '../db_drizzle/index.js';
import { tests, testQuestions, testAssignments, studentAnswers, paperAnswers } from '../db_drizzle/tests.js';
import { categories, questions, options, topics, questionTopics } from '../db_drizzle/questions.js';
import { groupMembers, users } from '../db_drizzle/users.js';

async function getStudentGroupIds(studentId) {
    const [memberships, userRow] = await Promise.all([
        db.select({ groupId: groupMembers.groupId }).from(groupMembers).where(eq(groupMembers.studentId, studentId)),
        db.select({ groupId: users.groupId }).from(users).where(eq(users.id, studentId)).limit(1),
    ]);
    const ids = new Set(memberships.map(m => m.groupId));
    if (userRow[0]?.groupId) ids.add(userRow[0].groupId);
    return [...ids];
}

export async function canStudentAccessTest(test, studentId) {
    if (test.studentOwnerId !== null) {
        return { allowed: test.studentOwnerId === studentId, isGroupShared: false };
    }
    const allAssignments = await db.select({ groupId: testAssignments.groupId })
        .from(testAssignments)
        .where(eq(testAssignments.testId, test.id));
    if (allAssignments.length === 0) {
        // Csoporthoz nem korlátozott teszt -> minden diák számára elérhető privát gyakorlásra
        return { allowed: true, isGroupShared: false };
    }
    const studentGroupIds = await getStudentGroupIds(studentId);
    const inAssignedGroup = allAssignments.some(a => studentGroupIds.includes(a.groupId));
    return { allowed: inAssignedGroup, isGroupShared: inAssignedGroup };
}

const findAccessibleTest = async (testId, user) => {
    const found = await db.select().from(tests).where(eq(tests.id, testId)).limit(1);
    if (found.length === 0) return { error: 'Teszt nem található.', status: 404 };
    if (user.role !== 'ADMIN' && found[0].teacherId !== user.id) {
        return { error: 'Csak a saját tesztedet módosíthatod.', status: 403 };
    }
    return { test: found[0] };
};

// --- TESZTEK LISTÁZÁSA ---
export const getTests = async (req, res) => {
    try {
        let query = db.select().from(tests);
        if (req.user.role === 'STUDENT') {
            const studentGroupIds = await getStudentGroupIds(req.user.id);
            const allAssignedRows = await db.selectDistinct({ testId: testAssignments.testId }).from(testAssignments);
            const allAssignedTestIds = allAssignedRows.map(r => r.testId);

            const studentAssignedTestIds = studentGroupIds.length > 0
                ? (await db.selectDistinct({ testId: testAssignments.testId })
                    .from(testAssignments)
                    .where(inArray(testAssignments.groupId, studentGroupIds))).map(r => r.testId)
                : [];

            // Diák látja:
            // 1. saját privát gyakorló tesztjeit (studentOwnerId = req.user.id)
            // 2. a csoportjaival megosztott teszteket
            // 3. minden olyan nem-privát tesztet, amely nincs másik csoporthoz korlátozva
            const conditions = [eq(tests.studentOwnerId, req.user.id)];
            if (studentAssignedTestIds.length > 0) {
                conditions.push(inArray(tests.id, studentAssignedTestIds));
            }
            if (allAssignedTestIds.length > 0) {
                conditions.push(and(isNull(tests.studentOwnerId), notInArray(tests.id, allAssignedTestIds)));
            } else {
                conditions.push(isNull(tests.studentOwnerId));
            }
            query = query.where(or(...conditions));
        } else if (req.user.role === 'TEACHER') {
            // A tanár látja az összes feltöltött (nem privát diák) tesztet;
            // a diákok privát gyakorló tesztjeit soha ne lássa.
            query = query.where(isNull(tests.studentOwnerId));
        }
        const result = await query.orderBy(desc(tests.createdAt));
        return res.status(200).json({ success: true, tests: result });
    } catch (error) {
        console.error('Teszt lista hiba:', error);
        return res.status(500).json({ success: false, message: 'Szerverhiba történt.' });
    }
};

function shuffleArray(items) {
    const arr = [...items];
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}

function allocateCountsByPercentage(allocations, totalQuestions) {
    const exact = allocations.map(a => {
        const raw = (a.percentage / 100) * totalQuestions;
        return {
            topicId: a.topicId,
            percentage: a.percentage,
            base: Math.floor(raw),
            remainder: raw - Math.floor(raw),
        };
    });
    let assigned = exact.reduce((sum, item) => sum + item.base, 0);
    const byRemainder = [...exact].sort((a, b) => b.remainder - a.remainder);
    for (let i = 0; assigned < totalQuestions && i < byRemainder.length; i++) {
        byRemainder[i].base += 1;
        assigned += 1;
    }
    return exact.map(item => ({ topicId: item.topicId, percentage: item.percentage, targetCount: item.base }));
}

export const createStudentPracticeTest = async (req, res) => {
    try {
        const rawAllocations = req.body?.topicAllocations;
        const rawTopicIds = req.body?.topicIds;
        const rawTotal = req.body?.totalQuestions;

        let allocations = [];
        if (Array.isArray(rawAllocations) && rawAllocations.length > 0) {
            if (rawAllocations.length > 30) {
                return res.status(400).json({ success: false, message: 'Legfeljebb 30 témakör választható.' });
            }
            const seen = new Set();
            for (const item of rawAllocations) {
                const tid = Number(item?.topicId);
                const pct = Number(item?.percentage);
                if (!Number.isInteger(tid) || tid < 1 || seen.has(tid)) {
                    return res.status(400).json({ success: false, message: 'Érvénytelen vagy ismételt témakör az elosztásban.' });
                }
                if (!Number.isFinite(pct) || pct <= 0 || pct > 100) {
                    return res.status(400).json({ success: false, message: 'Minden témakör százaléka 1 és 100 között legyen.' });
                }
                seen.add(tid);
                allocations.push({ topicId: tid, percentage: pct });
            }
            const sumPct = allocations.reduce((sum, a) => sum + a.percentage, 0);
            if (Math.abs(sumPct - 100) > 0.5) {
                return res.status(400).json({
                    success: false,
                    message: `A témakörök százalékainak összege 100% kell legyen (jelenleg ${Math.round(sumPct)}%).`,
                });
            }
        } else if (Array.isArray(rawTopicIds) && rawTopicIds.length > 0) {
            if (rawTopicIds.length > 30 || rawTopicIds.some(id => !Number.isInteger(Number(id)) || Number(id) < 1)) {
                return res.status(400).json({ success: false, message: 'Válassz 1–30 érvényes témakört.' });
            }
            const uniqueIds = [...new Set(rawTopicIds.map(Number))];
            const evenPct = 100 / uniqueIds.length;
            allocations = uniqueIds.map(topicId => ({ topicId, percentage: evenPct }));
        } else {
            return res.status(400).json({ success: false, message: 'Válassz legalább egy témakört.' });
        }

        const topicIds = allocations.map(a => a.topicId);
        const selectedTopics = await db.select({ id: topics.id, name: topics.name })
            .from(topics).where(inArray(topics.id, topicIds));
        if (selectedTopics.length !== topicIds.length) {
            return res.status(400).json({ success: false, message: 'A kiválasztott témakörök egy része nem található.' });
        }

        const links = await db.select({
            topicId: questionTopics.topicId,
            questionId: questionTopics.questionId,
        }).from(questionTopics).where(inArray(questionTopics.topicId, topicIds));

        const uniqueAvailableIds = [...new Set(links.map(l => l.questionId))];
        if (uniqueAvailableIds.length === 0) {
            return res.status(400).json({ success: false, message: 'A kiválasztott témakörökhöz még nem tartozik kérdés.' });
        }

        let requestedTotal = rawTotal === undefined || rawTotal === null || rawTotal === ''
            ? uniqueAvailableIds.length
            : Number(rawTotal);
        if (!Number.isInteger(requestedTotal) || requestedTotal < 1 || requestedTotal > 200) {
            return res.status(400).json({ success: false, message: 'A kérdések száma 1 és 200 közötti egész szám legyen.' });
        }
        const targetTotal = Math.min(requestedTotal, uniqueAvailableIds.length);

        const poolByTopic = new Map(topicIds.map(id => [id, []]));
        for (const link of links) {
            if (poolByTopic.has(link.topicId)) {
                poolByTopic.get(link.topicId).push(link.questionId);
            }
        }
        for (const [tid, qIds] of poolByTopic.entries()) {
            poolByTopic.set(tid, shuffleArray([...new Set(qIds)]));
        }

        const plan = allocateCountsByPercentage(allocations, targetTotal);
        const chosenQuestionIds = [];
        const chosenSet = new Set();

        // 1. kör: minden témából a százalékos cél szerint válogatunk
        for (const item of plan) {
            const candidates = poolByTopic.get(item.topicId) || [];
            let picked = 0;
            for (const qid of candidates) {
                if (picked >= item.targetCount) break;
                if (!chosenSet.has(qid)) {
                    chosenSet.add(qid);
                    chosenQuestionIds.push(qid);
                    picked++;
                }
            }
        }

        // 2. kör: ha valamelyik témában kevesebb kérdés volt a célhoz képest, feltöltjük a többi kijelölt témából
        if (chosenQuestionIds.length < targetTotal) {
            const remainingPool = shuffleArray(uniqueAvailableIds.filter(qid => !chosenSet.has(qid)));
            for (const qid of remainingPool) {
                if (chosenQuestionIds.length >= targetTotal) break;
                chosenSet.add(qid);
                chosenQuestionIds.push(qid);
            }
        }

        const topicNameById = new Map(selectedTopics.map(t => [t.id, t.name]));
        const titleTopics = allocations.map(a => topicNameById.get(a.topicId)).filter(Boolean);
        const title = titleTopics.length <= 2
            ? `Gyakorló teszt: ${titleTopics.join(', ')}`
            : `Gyakorló teszt: ${titleTopics.slice(0, 2).join(', ')} (+${titleTopics.length - 2})`;
        const breakdown = allocations
            .map(a => `${topicNameById.get(a.topicId)} (${Math.round(a.percentage)}%)`)
            .join(', ');

        const createdTest = await db.transaction(async (tx) => {
            const inserted = await tx.insert(tests).values({
                title,
                description: `Saját gyakorló teszt (${chosenQuestionIds.length} kérdés) · ${breakdown}`,
                testType: 'PRACTICE',
                allowBreak: false,
                allowTabSwitch: true,
                teacherId: null,
                studentOwnerId: req.user.id,
            }).returning();
            const test = inserted[0];
            await tx.insert(testQuestions).values(chosenQuestionIds.map((questionId, order) => ({
                testId: test.id,
                questionId,
                order,
                points: 1,
            })));
            return test;
        });

        return res.status(201).json({
            success: true,
            message: 'A saját gyakorló teszted elkészült.',
            test: createdTest,
            questionCount: chosenQuestionIds.length,
        });
    } catch (error) {
        console.error('Saját gyakorló teszt létrehozási hiba:', error);
        return res.status(500).json({ success: false, message: 'A gyakorló teszt létrehozása nem sikerült.' });
    }
};

// --- TESZT LÉTREHOZÁSA (TANAR/ADMIN) ---
export const createTest = async (req, res) => {
    try {
        const { title, description, timeLimitMinutes, testType, allowBreak } = req.body || {};

        if (typeof title !== 'string' || !title.trim()) {
            return res.status(400).json({ success: false, message: 'A teszt címe kötelező.' });
        }
        const limit = timeLimitMinutes === null || timeLimitMinutes === '' || timeLimitMinutes === undefined
            ? null
            : Number(timeLimitMinutes);
        if (limit !== null && (!Number.isInteger(limit) || limit < 1)) {
            return res.status(400).json({ success: false, message: 'Az időkorlát legalább 1 perc legyen.' });
        }
        if (testType !== undefined && !['PRACTICE', 'EXAM'].includes(testType)) {
            return res.status(400).json({ success: false, message: 'Érvénytelen teszttípus.' });
        }
        if (allowBreak !== undefined && typeof allowBreak !== 'boolean') {
            return res.status(400).json({ success: false, message: 'Érvénytelen szünetbeállítás.' });
        }

        const newTest = await db.insert(tests).values({
            title: title.trim(),
            description: description || null,
            timeLimitMinutes: limit,
            testType: testType || 'PRACTICE',
            allowTabSwitch: (testType || 'PRACTICE') !== 'EXAM',
            allowBreak: allowBreak === true,
            teacherId: req.user ? req.user.id : null,
        }).returning();

        return res.status(201).json({ success: true, message: 'Teszt létrehozva!', test: newTest[0] });
    } catch (error) {
        console.error('Teszt létrehozási hiba:', error);
        return res.status(500).json({ success: false, message: 'Szerverhiba történt.' });
    }
};

// --- TESZT ADATAINAK MÓDOSÍTÁSA (TULAJDONOS TANÁR/ADMIN) ---
export const updateTest = async (req, res) => {
    try {
        const testId = Number(req.params.id);
        const access = await findAccessibleTest(testId, req.user);
        if (access.error) {
            return res.status(access.status).json({ success: false, message: access.error });
        }

        const { title, description, timeLimitMinutes, testType, allowBreak } = req.body || {};
        if (typeof title !== 'string' || !title.trim()) {
            return res.status(400).json({ success: false, message: 'A teszt címe kötelező.' });
        }
        const limit = timeLimitMinutes === null || timeLimitMinutes === '' || timeLimitMinutes === undefined
            ? null
            : Number(timeLimitMinutes);
        if (limit !== null && (!Number.isInteger(limit) || limit < 1)) {
            return res.status(400).json({ success: false, message: 'Az időkorlát legalább 1 perc legyen.' });
        }
        if (testType !== undefined && !['PRACTICE', 'EXAM'].includes(testType)) {
            return res.status(400).json({ success: false, message: 'Érvénytelen teszttípus.' });
        }
        if (allowBreak !== undefined && typeof allowBreak !== 'boolean') {
            return res.status(400).json({ success: false, message: 'Érvénytelen szünetbeállítás.' });
        }

        const updated = await db.update(tests).set({
            title: title.trim(),
            description: typeof description === 'string' && description.trim() ? description.trim() : null,
            timeLimitMinutes: limit,
            testType: testType || access.test.testType,
            allowTabSwitch: (testType || access.test.testType) !== 'EXAM',
            allowBreak: allowBreak === undefined ? access.test.allowBreak : allowBreak,
        }).where(eq(tests.id, testId)).returning();

        return res.status(200).json({ success: true, message: 'Teszt adatai frissítve!', test: updated[0] });
    } catch (error) {
        console.error('Teszt módosítási hiba:', error);
        return res.status(500).json({ success: false, message: 'Szerverhiba történt.' });
    }
};

// --- TESZTBELI KÉRDÉS MÓDOSÍTÁSA (A KÉRDÉSBANK ÉS KORÁBBI KITÖLTÉSEK MEGŐRZÉSÉVEL) ---
export const updateTestQuestion = async (req, res) => {
    try {
        const testId = Number(req.params.id);
        const questionId = Number(req.params.questionId);
        const access = await findAccessibleTest(testId, req.user);
        if (access.error) {
            return res.status(access.status).json({ success: false, message: access.error });
        }

        const linked = await db.select().from(testQuestions).where(and(
            eq(testQuestions.testId, testId),
            eq(testQuestions.questionId, questionId),
        )).limit(1);
        if (linked.length === 0) {
            return res.status(404).json({ success: false, message: 'A kérdés nem található ebben a tesztben.' });
        }

        const { categoryId, questionText, explanation, answerType, options: optionList, points, topicIds } = req.body || {};
        const normalizedCategoryId = Number(categoryId);
        if (!Number.isInteger(normalizedCategoryId) || normalizedCategoryId < 1) {
            return res.status(400).json({ success: false, message: 'Válassz kategóriát a kérdéshez.' });
        }
        const category = await db.select().from(categories)
            .where(eq(categories.id, normalizedCategoryId)).limit(1);
        if (category.length === 0) {
            return res.status(400).json({ success: false, message: 'A kiválasztott vizsgatárgy nem létezik.' });
        }
        let normalizedTopicIds;
        if (topicIds === undefined) {
            const existingTopics = await db.select({ topicId: questionTopics.topicId })
                .from(questionTopics)
                .innerJoin(topics, eq(questionTopics.topicId, topics.id))
                .where(and(
                    eq(questionTopics.questionId, questionId),
                    eq(topics.categoryId, normalizedCategoryId),
                ));
            normalizedTopicIds = existingTopics.map(item => item.topicId);
        } else {
            if (!Array.isArray(topicIds) || topicIds.some(id => !Number.isInteger(Number(id)) || Number(id) < 1)) {
                return res.status(400).json({ success: false, message: 'Érvénytelen témakörlista.' });
            }
            normalizedTopicIds = [...new Set(topicIds.map(Number))];
            if (normalizedTopicIds.length > 0) {
                const foundTopics = await db.select({ id: topics.id }).from(topics).where(and(
                    inArray(topics.id, normalizedTopicIds),
                    eq(topics.categoryId, normalizedCategoryId),
                ));
                if (foundTopics.length !== normalizedTopicIds.length) {
                    return res.status(400).json({ success: false, message: 'Minden témakörnek a kiválasztott vizsgatárgyhoz kell tartoznia.' });
                }
            }
        }
        if (typeof questionText !== 'string' || !questionText.trim()) {
            return res.status(400).json({ success: false, message: 'A kérdés szövege kötelező.' });
        }
        if (!['SINGLE', 'MULTIPLE'].includes(answerType)) {
            return res.status(400).json({ success: false, message: 'Érvénytelen válaszadási típus.' });
        }
        if (!Array.isArray(optionList) || optionList.length < 2
            || optionList.some((option) => !option || typeof option !== 'object'
                || typeof option.optionText !== 'string' || !option.optionText.trim())) {
            return res.status(400).json({ success: false, message: 'Legalább 2 kitöltött válaszlehetőség szükséges.' });
        }
        const correctCount = optionList.filter((option) => option.isCorrect === true).length;
        if (answerType === 'SINGLE' && correctCount > 1) {
            return res.status(400).json({ success: false, message: 'Egyszeres választásnál legfeljebb egy helyes válasz jelölhető.' });
        }
        const normalizedPoints = points === undefined ? linked[0].points : Number(points);
        if (!Number.isInteger(normalizedPoints) || normalizedPoints < 1) {
            return res.status(400).json({ success: false, message: 'A pontszám legalább 1 legyen.' });
        }

        const original = await db.select().from(questions)
            .where(eq(questions.id, questionId)).limit(1);
        if (original.length === 0) {
            return res.status(404).json({ success: false, message: 'A kérdés nem található.' });
        }

        const normalizedExplanation = explanation === undefined
            ? original[0].explanation
            : (typeof explanation === 'string' && explanation.trim() ? explanation.trim() : null);

        // Ellenőrizzük, hogy más teszt vagy már beadott válasz hivatkozik-e erre a kérdésre.
        // Ha nem, helyben frissítjük, így nem keletkeznek duplikált kérdések a kérdésbankban.
        const [otherTests, existingStudentAns, existingPaperAns] = await Promise.all([
            db.select({ testId: testQuestions.testId }).from(testQuestions).where(and(
                eq(testQuestions.questionId, questionId),
                ne(testQuestions.testId, testId),
            )).limit(1),
            db.select({ id: studentAnswers.id }).from(studentAnswers)
                .where(eq(studentAnswers.questionId, questionId)).limit(1),
            db.select({ id: paperAnswers.id }).from(paperAnswers)
                .where(eq(paperAnswers.questionId, questionId)).limit(1),
        ]);
        const mustFork = otherTests.length > 0 || existingStudentAns.length > 0 || existingPaperAns.length > 0;

        const updatedQuestion = await db.transaction(async (tx) => {
            if (!mustFork) {
                const updatedRows = await tx.update(questions).set({
                    categoryId: normalizedCategoryId,
                    questionText: questionText.trim(),
                    explanation: normalizedExplanation,
                    answerType,
                    answerCount: correctCount || 1,
                }).where(eq(questions.id, questionId)).returning();

                await tx.delete(options).where(eq(options.questionId, questionId));
                await tx.insert(options).values(optionList.map((option, order) => ({
                    questionId,
                    optionText: option.optionText.trim(),
                    isCorrect: option.isCorrect === true,
                    order,
                })));

                await tx.update(testQuestions).set({ points: normalizedPoints }).where(and(
                    eq(testQuestions.testId, testId),
                    eq(testQuestions.questionId, questionId),
                ));

                await tx.delete(questionTopics).where(eq(questionTopics.questionId, questionId));
                if (normalizedTopicIds.length > 0) {
                    await tx.insert(questionTopics).values(normalizedTopicIds.map(topicId => ({
                        questionId,
                        topicId,
                    })));
                }
                return updatedRows[0];
            }

            // Ha más teszt vagy korábbi kitöltés is hivatkozik rá, elágaztatjuk, hogy ne sérüljön a történet.
            const inserted = await tx.insert(questions).values({
                categoryId: normalizedCategoryId,
                questionText: questionText.trim(),
                imageUrl: original[0].imageUrl,
                explanation: normalizedExplanation,
                answerType,
                difficulty: original[0].difficulty,
                answerCount: correctCount || 1,
            }).returning();
            const newQuestion = inserted[0];

            await tx.insert(options).values(optionList.map((option, order) => ({
                questionId: newQuestion.id,
                optionText: option.optionText.trim(),
                isCorrect: option.isCorrect === true,
                order,
            })));

            await tx.delete(testQuestions).where(and(
                eq(testQuestions.testId, testId),
                eq(testQuestions.questionId, questionId),
            ));
            await tx.insert(testQuestions).values({
                testId,
                questionId: newQuestion.id,
                order: linked[0].order,
                points: normalizedPoints,
            });
            if (normalizedTopicIds.length > 0) {
                await tx.insert(questionTopics).values(normalizedTopicIds.map(topicId => ({
                    questionId: newQuestion.id,
                    topicId,
                })));
            }
            return newQuestion;
        });

        return res.status(200).json({ success: true, message: 'Kérdés frissítve!', question: updatedQuestion });
    } catch (error) {
        console.error('Tesztkérdés módosítási hiba:', error);
        return res.status(500).json({ success: false, message: 'Szerverhiba történt.' });
    }
};

// --- TESZT RÉSZLETEI (kérdésekkel) ---
// STUDENT szerepkör esetén a helyes válaszok rejtve maradnak
export const getTestById = async (req, res) => {
    try {
        const { id } = req.params;
        const isStudent = req.user && req.user.role === 'STUDENT';

        const foundTests = await db.select().from(tests).where(eq(tests.id, Number(id))).limit(1);
        if (foundTests.length === 0) {
            return res.status(404).json({ success: false, message: 'Teszt nem található.' });
        }
        const test = foundTests[0];
        if (req.user.role === 'TEACHER' && test.studentOwnerId !== null) {
            return res.status(403).json({ success: false, message: 'A diákok privát gyakorló tesztjeit a tanár nem tekintheti meg.' });
        }
        if (req.user.role === 'STUDENT') {
            const access = await canStudentAccessTest(test, req.user.id);
            if (!access.allowed) {
                return res.status(403).json({ success: false, message: 'Ezt a tesztet a tanár nem osztotta meg a csoportoddal.' });
            }
        }

        // Teszt kérdései sorrend szerint
        const tqList = await db.select().from(testQuestions)
            .where(eq(testQuestions.testId, test.id))
            .orderBy(asc(testQuestions.order));

        // Kérdések és opciók betöltése
        const questionList = [];
        for (const tq of tqList) {
            const qList = await db.select().from(questions).where(eq(questions.id, tq.questionId)).limit(1);
            if (qList.length === 0) continue;
            const q = qList[0];

            const opts = await db.select().from(options).where(eq(options.questionId, q.id)).orderBy(asc(options.order));
            const questionTopicRows = await db.select({
                id: topics.id,
                name: topics.name,
                categoryId: topics.categoryId,
            }).from(questionTopics)
                .innerJoin(topics, eq(questionTopics.topicId, topics.id))
                .where(eq(questionTopics.questionId, q.id))
                .orderBy(asc(topics.name));

            // STUDENT-nek ne küldjük el a helyes válaszokat és a magyarázatot kitöltés előtt
            const safeOpts = isStudent
                ? opts.map(({ isCorrect, ...rest }) => rest)
                : opts;
            const safeQuestion = isStudent
                ? (({ explanation, ...rest }) => rest)(q)
                : q;

            questionList.push({
                ...safeQuestion,
                points: tq.points,
                options: safeOpts,
                topics: questionTopicRows,
            });
        }

        return res.status(200).json({ success: true, test: { ...test, questions: questionList } });
    } catch (error) {
        console.error('Teszt részlet hiba:', error);
        return res.status(500).json({ success: false, message: 'Szerverhiba történt.' });
    }
};

// --- KÉRDÉS HOZZÁADÁSA TESZTHEZ (TANAR/ADMIN) ---
export const addQuestionToTest = async (req, res) => {
    try {
        const { id } = req.params;
        const { questionId, order, points } = req.body;

        if (!questionId) {
            return res.status(400).json({ success: false, message: 'A kérdés ID kötelező.' });
        }

        const access = await findAccessibleTest(Number(id), req.user);
        if (access.error) {
            return res.status(access.status).json({ success: false, message: access.error });
        }

        // Kérdés létezik-e?
        const foundQuestions = await db.select().from(questions).where(eq(questions.id, Number(questionId))).limit(1);
        if (foundQuestions.length === 0) {
            return res.status(404).json({ success: false, message: 'Kérdés nem található.' });
        }

        // Duplikáció ellenőrzése
        const existing = await db.select().from(testQuestions)
            .where(and(
                eq(testQuestions.testId, Number(id)),
                eq(testQuestions.questionId, Number(questionId))
            ))
            .limit(1);
        if (existing.length > 0) {
            return res.status(400).json({ success: false, message: 'Ez a kérdés már hozzá van adva a teszthez.' });
        }

        // Sorrend automatikus, ha nincs megadva
        let finalOrder = order;
        if (finalOrder === undefined) {
            const countResult = await db.select().from(testQuestions).where(eq(testQuestions.testId, Number(id)));
            finalOrder = countResult.length;
        }

        const newTQ = await db.insert(testQuestions).values({
            testId: Number(id),
            questionId: Number(questionId),
            order: finalOrder,
            points: points || 1,
        }).returning();

        return res.status(201).json({ success: true, message: 'Kérdés hozzáadva a teszthez!', testQuestion: newTQ[0] });
    } catch (error) {
        console.error('Kérdés hozzáadási hiba:', error);
        return res.status(500).json({ success: false, message: 'Szerverhiba történt.' });
    }
};

// --- KÉRDÉS ELTÁVOLÍTÁSA TESZTBŐL (TANAR/ADMIN) ---
export const removeQuestionFromTest = async (req, res) => {
    try {
        const { id, questionId } = req.params;
        const access = await findAccessibleTest(Number(id), req.user);
        if (access.error) {
            return res.status(access.status).json({ success: false, message: access.error });
        }

        const existing = await db.select().from(testQuestions)
            .where(and(
                eq(testQuestions.testId, Number(id)),
                eq(testQuestions.questionId, Number(questionId))
            ))
            .limit(1);
        if (existing.length === 0) {
            return res.status(404).json({ success: false, message: 'A kérdés nem található ebben a tesztben.' });
        }

        await db.delete(testQuestions)
            .where(and(
                eq(testQuestions.testId, Number(id)),
                eq(testQuestions.questionId, Number(questionId))
            ));

        return res.status(200).json({ success: true, message: 'Kérdés eltávolítva a tesztből!' });
    } catch (error) {
        console.error('Kérdés eltávolítási hiba:', error);
        return res.status(500).json({ success: false, message: 'Szerverhiba történt.' });
    }
};

// --- TESZT TÖRLÉSE (TANAR/ADMIN) ---
export const deleteTest = async (req, res) => {
    try {
        const { id } = req.params;
        const access = await findAccessibleTest(Number(id), req.user);
        if (access.error) {
            return res.status(access.status).json({ success: false, message: access.error });
        }

        await db.delete(tests).where(eq(tests.id, Number(id)));
        return res.status(200).json({ success: true, message: 'Teszt törölve!' });
    } catch (error) {
        console.error('Teszt törlési hiba:', error);
        return res.status(500).json({ success: false, message: 'Szerverhiba történt.' });
    }
};