/* 
Kategóriák, témakörök, testtérkép és kérdések kezelése
*/
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db_drizzle/index.js';
import { categories, questions, options, topics, questionTopics, bodyRegions } from '../db_drizzle/questions.js';
import { attempts, studentAnswers } from '../db_drizzle/tests.js';

function normalizeQuestionText(value) {
    return String(value || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function getQuestionSignature(questionText, optionList) {
    const optionsSignature = optionList
        .map(option => [normalizeQuestionText(option.optionText ?? option.text), option.isCorrect === true])
        .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    return JSON.stringify([normalizeQuestionText(questionText), optionsSignature]);
}

async function findDuplicateQuestion(categoryId, questionText, optionList, excludeId = null) {
    const normalizedText = normalizeQuestionText(questionText);
    const candidates = await db.select({
        id: questions.id,
        questionText: questions.questionText,
    }).from(questions).where(sql`
        ${questions.categoryId} = ${categoryId}
        AND lower(regexp_replace(btrim(${questions.questionText}), '\\s+', ' ', 'g')) = ${normalizedText}
    `);

    const filteredCandidates = excludeId
        ? candidates.filter(c => c.id !== excludeId)
        : candidates;
    if (filteredCandidates.length === 0) return null;

    const candidateOptions = await db.select().from(options)
        .where(inArray(options.questionId, filteredCandidates.map(c => c.id)))
        .orderBy(asc(options.order));
    const optionsByQuestion = new Map();
    for (const opt of candidateOptions) {
        const list = optionsByQuestion.get(opt.questionId) || [];
        list.push(opt);
        optionsByQuestion.set(opt.questionId, list);
    }

    const signature = getQuestionSignature(questionText, optionList);
    return filteredCandidates.find(c =>
        getQuestionSignature(c.questionText, optionsByQuestion.get(c.id) || []) === signature
    ) || null;
}

const DEFAULT_BIOLOGY_TOPICS = [
    'Bevezető',
    'Biokémiai vegyületek',
    'Sejtek és sejtélettan',
    'A szövetek',
    'A köztakaró',
    'Csontok és ízületek',
    'A csontrendszer',
    'Izomszövet',
    'Az izmok',
    'Az idegszövet',
    'Az idegrendszer felépítése',
    'Az érzékszervek',
    'Endokrin rendszer',
    'Vér',
    'Szív- és érrendszer',
    'A nyirok- és immunrendszer',
    'Légzőrendszer',
    'Emésztőrendszer',
    'Anyagcsere és táplálkozás',
    'Kiválasztó rendszer',
    'Víz-, elektrolit- és sav-bázis egyensúly',
    'Férfi szaporító rendszer',
    'Női szaporító rendszer',
];

let catalogEnsured = false;
async function ensureDefaultCatalogIfEmpty() {
    if (catalogEnsured) return;
    const existingCats = await db.select({ id: categories.id }).from(categories).limit(1);
    if (existingCats.length > 0) {
        catalogEnsured = true;
        return;
    }
    const [bio] = await db.insert(categories).values({ name: 'Biológia' }).returning({ id: categories.id });
    await db.insert(categories).values({ name: 'Kémia' });
    await db.insert(topics).values(
        DEFAULT_BIOLOGY_TOPICS.map(name => ({ name, categoryId: bio.id })),
    );
    catalogEnsured = true;
}

// --- KATEGÓRIÁK LISTÁZÁSA ---
export const getCategories = async (req, res) => {
    try {
        await ensureDefaultCatalogIfEmpty();
        const result = await db.select().from(categories).orderBy(categories.name);
        return res.status(200).json({ success: true, categories: result });
    } catch (error) {
        console.error('Kategória lista hiba:', error);
        return res.status(500).json({ success: false, message: 'Szerverhiba történt.' });
    }
};

export const getTopics = async (req, res) => {
    try {
        await ensureDefaultCatalogIfEmpty();
        const categoryId = req.query.categoryId ? Number(req.query.categoryId) : null;
        if (categoryId !== null && (!Number.isInteger(categoryId) || categoryId < 1)) {
            return res.status(400).json({ success: false, message: 'Érvénytelen vizsgatárgy.' });
        }
        let query = db.select().from(topics);
        if (categoryId !== null) query = query.where(eq(topics.categoryId, categoryId));
        const result = await query.orderBy(asc(topics.name));

        const counts = await db.select({
            topicId: questionTopics.topicId,
            count: sql`count(distinct ${questionTopics.questionId})`,
        }).from(questionTopics).groupBy(questionTopics.topicId);
        const countMap = new Map(counts.map(row => [row.topicId, Number(row.count) || 0]));

        const enriched = result.map(topic => ({
            ...topic,
            questionCount: countMap.get(topic.id) || 0,
        }));
        return res.status(200).json({ success: true, topics: enriched });
    } catch (error) {
        console.error('Témakörlista hiba:', error);
        return res.status(500).json({ success: false, message: 'A témakörök betöltése nem sikerült.' });
    }
};

// --- ÚJ TÉMAKÖR LÉTREHOZÁSA (TANAR/ADMIN) ---
export const createTopic = async (req, res) => {
    try {
        const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
        const categoryId = Number(req.body?.categoryId);
        const rawRegionId = req.body?.bodyRegionId;
        const bodyRegionId = rawRegionId === null || rawRegionId === '' || rawRegionId === undefined
            ? null
            : Number(rawRegionId);

        if (!name || name.length > 150) {
            return res.status(400).json({ success: false, message: 'A témakör neve kötelező (legfeljebb 150 karakter).' });
        }
        if (!Number.isInteger(categoryId) || categoryId < 1) {
            return res.status(400).json({ success: false, message: 'Válassz érvényes vizsgatárgyat.' });
        }
        const category = await db.select({ id: categories.id }).from(categories)
            .where(eq(categories.id, categoryId)).limit(1);
        if (category.length === 0) {
            return res.status(400).json({ success: false, message: 'A kiválasztott vizsgatárgy nem létezik.' });
        }
        if (bodyRegionId !== null) {
            if (!Number.isInteger(bodyRegionId) || bodyRegionId < 1) {
                return res.status(400).json({ success: false, message: 'Érvénytelen testrész-azonosító.' });
            }
            const region = await db.select({ id: bodyRegions.id }).from(bodyRegions)
                .where(eq(bodyRegions.id, bodyRegionId)).limit(1);
            if (region.length === 0) {
                return res.status(400).json({ success: false, message: 'A kiválasztott testrész nem található.' });
            }
        }

        const existing = await db.select({ id: topics.id }).from(topics).where(and(
            eq(topics.categoryId, categoryId),
            sql`lower(btrim(${topics.name})) = ${name.toLowerCase()}`,
        )).limit(1);
        if (existing.length > 0) {
            return res.status(409).json({ success: false, message: 'Ilyen nevű témakör már létezik ennél a vizsgatárgynál.' });
        }

        const created = await db.insert(topics).values({
            name,
            categoryId,
            bodyRegionId,
        }).returning();
        return res.status(201).json({ success: true, message: 'Témakör létrehozva!', topic: created[0] });
    } catch (error) {
        console.error('Témakör létrehozási hiba:', error);
        return res.status(500).json({ success: false, message: 'A témakör létrehozása nem sikerült.' });
    }
};

export const getBodyRegions = async (req, res) => {
    try {
        const result = await db.select().from(bodyRegions).orderBy(asc(bodyRegions.name));
        return res.status(200).json({ success: true, regions: result });
    } catch (error) {
        console.error('Testrészlista hiba:', error);
        return res.status(500).json({ success: false, message: 'A testrészek betöltése nem sikerült.' });
    }
};

// --- DIÁK TESTTÉRKÉP HALADÁS (testrészenkénti teljesítmény) ---
export const getBodyProgress = async (req, res) => {
    try {
        const studentId = req.user.id;
        const allRegions = await db.select().from(bodyRegions).orderBy(asc(bodyRegions.name));
        const allTopics = await db.select({
            id: topics.id,
            name: topics.name,
            bodyRegionId: topics.bodyRegionId,
        }).from(topics);

        // Diák befejezett kitöltéseinek válaszai összekapcsolva témakörökkel és testrészekkel
        const rows = await db.select({
            bodyRegionId: topics.bodyRegionId,
            questionId: studentAnswers.questionId,
            isCorrect: studentAnswers.isCorrect,
        }).from(studentAnswers)
            .innerJoin(attempts, eq(studentAnswers.attemptId, attempts.id))
            .innerJoin(questionTopics, eq(studentAnswers.questionId, questionTopics.questionId))
            .innerJoin(topics, eq(questionTopics.topicId, topics.id))
            .where(and(
                eq(attempts.studentId, studentId),
                eq(attempts.status, 'COMPLETED'),
            ));

        const statsByRegion = new Map();
        for (const row of rows) {
            if (!row.bodyRegionId) continue;
            const entry = statsByRegion.get(row.bodyRegionId) || { answeredCount: 0, correctCount: 0 };
            entry.answeredCount += 1;
            if (row.isCorrect) entry.correctCount += 1;
            statsByRegion.set(row.bodyRegionId, entry);
        }

        const topicCountByRegion = new Map();
        for (const topic of allTopics) {
            if (!topic.bodyRegionId) continue;
            topicCountByRegion.set(topic.bodyRegionId, (topicCountByRegion.get(topic.bodyRegionId) || 0) + 1);
        }

        const progress = allRegions.map(region => {
            const stats = statsByRegion.get(region.id) || { answeredCount: 0, correctCount: 0 };
            const accuracy = stats.answeredCount > 0
                ? Math.round((stats.correctCount / stats.answeredCount) * 100)
                : 0;
            return {
                ...region,
                topicCount: topicCountByRegion.get(region.id) || 0,
                answeredCount: stats.answeredCount,
                correctCount: stats.correctCount,
                accuracy,
            };
        });

        const totalAnswered = progress.reduce((sum, item) => sum + item.answeredCount, 0);
        const totalCorrect = progress.reduce((sum, item) => sum + item.correctCount, 0);
        const overallAccuracy = totalAnswered > 0 ? Math.round((totalCorrect / totalAnswered) * 100) : 0;

        return res.status(200).json({
            success: true,
            overallAccuracy,
            totalAnswered,
            totalCorrect,
            regions: progress,
        });
    } catch (error) {
        console.error('Testtérkép haladás lekérési hiba:', error);
        return res.status(500).json({ success: false, message: 'A testtérkép adatainak betöltése nem sikerült.' });
    }
};

export const updateTopicBodyRegion = async (req, res) => {
    try {
        const topicId = Number(req.params.id);
        const rawRegionId = req.body?.bodyRegionId;
        const bodyRegionId = rawRegionId === null || rawRegionId === ''
            ? null
            : Number(rawRegionId);
        if (!Number.isInteger(topicId) || topicId < 1
            || (bodyRegionId !== null && (!Number.isInteger(bodyRegionId) || bodyRegionId < 1))) {
            return res.status(400).json({ success: false, message: 'Érvénytelen témakör- vagy testrészazonosító.' });
        }

        const topic = await db.select({ id: topics.id }).from(topics)
            .where(eq(topics.id, topicId)).limit(1);
        if (topic.length === 0) {
            return res.status(404).json({ success: false, message: 'A témakör nem található.' });
        }
        if (bodyRegionId !== null) {
            const region = await db.select({ id: bodyRegions.id }).from(bodyRegions)
                .where(eq(bodyRegions.id, bodyRegionId)).limit(1);
            if (region.length === 0) {
                return res.status(400).json({ success: false, message: 'A kiválasztott testrész nem található.' });
            }
        }

        const updated = await db.update(topics).set({ bodyRegionId })
            .where(eq(topics.id, topicId)).returning();
        return res.status(200).json({ success: true, topic: updated[0] });
    } catch (error) {
        console.error('Témakör testrészének módosítási hiba:', error);
        return res.status(500).json({ success: false, message: 'A testrész hozzárendelése nem sikerült.' });
    }
};

async function validateTopicIds(topicIds, categoryId) {
    if (!Array.isArray(topicIds) || topicIds.some(id => !Number.isInteger(Number(id)) || Number(id) < 1)) {
        return { error: 'Érvénytelen témakörlista.' };
    }
    const normalizedTopicIds = [...new Set(topicIds.map(Number))];
    if (normalizedTopicIds.length === 0) return { topicIds: normalizedTopicIds };
    const foundTopics = await db.select({ id: topics.id }).from(topics).where(and(
        inArray(topics.id, normalizedTopicIds),
        eq(topics.categoryId, categoryId),
    ));
    if (foundTopics.length !== normalizedTopicIds.length) {
        return { error: 'Minden témakörnek a kiválasztott vizsgatárgyhoz kell tartoznia.' };
    }
    return { topicIds: normalizedTopicIds };
}

// --- KATEGÓRIA LÉTREHOZÁSA (TANAR/ADMIN) ---
export const createCategory = async (req, res) => {
    try {
        const { name } = req.body || {};
        if (typeof name !== 'string' || !name.trim()) {
            return res.status(400).json({ success: false, message: 'A vizsgatárgy neve kötelező.' });
        }
        const trimmed = name.trim();
        const existing = await db.select({ id: categories.id }).from(categories)
            .where(sql`lower(btrim(${categories.name})) = ${trimmed.toLowerCase()}`)
            .limit(1);
        if (existing.length > 0) {
            return res.status(409).json({ success: false, message: 'Ilyen nevű vizsgatárgy már létezik.' });
        }

        const newCategory = await db.insert(categories).values({ name: trimmed }).returning();
        return res.status(201).json({ success: true, message: 'Vizsgatárgy létrehozva!', category: newCategory[0] });
    } catch (error) {
        console.error('Kategória létrehozási hiba:', error);
        return res.status(500).json({ success: false, message: 'Szerverhiba történt.' });
    }
};

// --- KÉRDÉSEK LISTÁZÁSA (opciókkal együtt) ---
export const getQuestions = async (req, res) => {
    try {
        const { categoryId, topicId } = req.query;

        const filters = [];
        if (categoryId) {
            const parsedCategoryId = Number(categoryId);
            if (!Number.isInteger(parsedCategoryId) || parsedCategoryId < 1) {
                return res.status(400).json({ success: false, message: 'Érvénytelen vizsgatárgy.' });
            }
            filters.push(eq(questions.categoryId, parsedCategoryId));
        }
        if (topicId) {
            const parsedTopicId = Number(topicId);
            if (!Number.isInteger(parsedTopicId) || parsedTopicId < 1) {
                return res.status(400).json({ success: false, message: 'Érvénytelen témakör.' });
            }
            const links = await db.select({ questionId: questionTopics.questionId })
                .from(questionTopics).where(eq(questionTopics.topicId, parsedTopicId));
            const questionIds = links.map(link => link.questionId);
            if (questionIds.length === 0) {
                return res.status(200).json({ success: true, questions: [] });
            }
            filters.push(inArray(questions.id, questionIds));
        }
        let query = db.select().from(questions);
        if (filters.length > 0) query = query.where(and(...filters));
        const questionList = await query.orderBy(desc(questions.createdAt));

        // Opciók betöltése kérdésenként
        const result = [];
        for (const q of questionList) {
            const opts = await db.select().from(options).where(eq(options.questionId, q.id)).orderBy(asc(options.order));
            const questionTopicRows = await db.select({
                id: topics.id,
                name: topics.name,
                categoryId: topics.categoryId,
            }).from(questionTopics)
                .innerJoin(topics, eq(questionTopics.topicId, topics.id))
                .where(eq(questionTopics.questionId, q.id))
                .orderBy(asc(topics.name));
            result.push({
                ...(req.user?.role === 'STUDENT'
                    ? (({ explanation, ...safeQuestion }) => safeQuestion)(q)
                    : q),
                options: req.user?.role === 'STUDENT'
                    ? opts.map(({ isCorrect, ...option }) => option)
                    : opts,
                topics: questionTopicRows,
            });
        }

        return res.status(200).json({ success: true, questions: result });
    } catch (error) {
        console.error('Kérdés lista hiba:', error);
        return res.status(500).json({ success: false, message: 'Szerverhiba történt.' });
    }
};

// --- KÉRDÉS LÉTREHOZÁSA (TANAR/ADMIN) ---
export const createQuestion = async (req, res) => {
    try {
        const { categoryId, questionText, imageUrl, explanation, answerType, options: optionList, topicIds = [] } = req.body || {};

        if (!categoryId || typeof questionText !== 'string' || !questionText.trim()
            || !Array.isArray(optionList) || optionList.length < 2) {
            return res.status(400).json({ success: false, message: 'Vizsgatárgy, kérdésszöveg és legalább 2 válaszlehetőség szükséges.' });
        }

        const cleanedOptions = optionList
            .filter(opt => opt && typeof opt.optionText === 'string' && opt.optionText.trim())
            .map(opt => ({ optionText: opt.optionText.trim(), isCorrect: opt.isCorrect === true }));
        if (cleanedOptions.length < 2) {
            return res.status(400).json({ success: false, message: 'Legalább 2 kitöltött válaszlehetőség szükséges.' });
        }

        const normalizedAnswerType = answerType || 'SINGLE';
        if (!['SINGLE', 'MULTIPLE'].includes(normalizedAnswerType)) {
            return res.status(400).json({ success: false, message: 'Érvénytelen válaszadási típus.' });
        }

        const correctCount = cleanedOptions.filter(opt => opt.isCorrect).length;
        if (correctCount === 0) {
            return res.status(400).json({ success: false, message: 'Jelölj meg legalább egy helyes válaszlehetőséget.' });
        }
        if (normalizedAnswerType === 'SINGLE' && correctCount > 1) {
            return res.status(400).json({ success: false, message: 'Egyszeres választásnál legfeljebb egy helyes válasz jelölhető.' });
        }

        const cat = await db.select().from(categories).where(eq(categories.id, Number(categoryId))).limit(1);
        if (cat.length === 0) {
            return res.status(400).json({ success: false, message: 'A megadott vizsgatárgy nem létezik.' });
        }
        const validatedTopics = await validateTopicIds(topicIds, Number(categoryId));
        if (validatedTopics.error) {
            return res.status(400).json({ success: false, message: validatedTopics.error });
        }

        // Duplikált kérdés megelőzése ("Ne ismétlődjenek a kérdések")
        const duplicate = await findDuplicateQuestion(Number(categoryId), questionText.trim(), cleanedOptions);
        if (duplicate) {
            return res.status(409).json({
                success: false,
                message: 'Ez a kérdés már szerepel a kérdésbankban ezzel a válaszlistával (nem hoztunk létre ismétlődést).',
                existingQuestionId: duplicate.id,
            });
        }

        const normalizedExplanation = typeof explanation === 'string' && explanation.trim() ? explanation.trim() : null;

        const created = await db.transaction(async (tx) => {
            const inserted = await tx.insert(questions).values({
                categoryId: Number(categoryId),
                questionText: questionText.trim(),
                imageUrl: imageUrl || null,
                explanation: normalizedExplanation,
                answerType: normalizedAnswerType,
                answerCount: correctCount,
            }).returning();
            const question = inserted[0];
            const insertedOptions = await tx.insert(options).values(cleanedOptions.map((option, order) => ({
                questionId: question.id,
                optionText: option.optionText,
                isCorrect: option.isCorrect,
                order,
            }))).returning();
            if (validatedTopics.topicIds.length > 0) {
                await tx.insert(questionTopics).values(validatedTopics.topicIds.map(topicId => ({
                    questionId: question.id,
                    topicId,
                })));
            }
            return { question, options: insertedOptions };
        });

        return res.status(201).json({
            success: true,
            message: 'Kérdés létrehozva!',
            question: { ...created.question, options: created.options, topicIds: validatedTopics.topicIds }
        });
    } catch (error) {
        console.error('Kérdés létrehozási hiba:', error);
        return res.status(500).json({ success: false, message: 'Szerverhiba történt.' });
    }
};

// --- KÉRDÉS MÓDOSÍTÁSA (TANAR/ADMIN) ---
export const updateQuestion = async (req, res) => {
    try {
        const questionId = Number(req.params.id);
        const { categoryId, questionText, imageUrl, explanation, answerType, topicIds, options: optionList } = req.body || {};

        const existing = await db.select().from(questions).where(eq(questions.id, questionId)).limit(1);
        if (existing.length === 0) {
            return res.status(404).json({ success: false, message: 'Kérdés nem található.' });
        }
        const normalizedCategoryId = categoryId !== undefined ? Number(categoryId) : existing[0].categoryId;
        const category = await db.select({ id: categories.id }).from(categories)
            .where(eq(categories.id, normalizedCategoryId)).limit(1);
        if (category.length === 0) {
            return res.status(400).json({ success: false, message: 'A megadott vizsgatárgy nem létezik.' });
        }
        const validatedTopics = topicIds === undefined
            ? normalizedCategoryId === existing[0].categoryId ? null : { topicIds: [] }
            : await validateTopicIds(topicIds, normalizedCategoryId);
        if (validatedTopics && validatedTopics.error) {
            return res.status(400).json({ success: false, message: validatedTopics.error });
        }

        const nextAnswerType = answerType !== undefined ? answerType : existing[0].answerType;
        if (!['SINGLE', 'MULTIPLE'].includes(nextAnswerType)) {
            return res.status(400).json({ success: false, message: 'Érvénytelen válaszadási típus.' });
        }

        let cleanedOptions = null;
        let nextAnswerCount = existing[0].answerCount;
        if (optionList !== undefined) {
            if (!Array.isArray(optionList)) {
                return res.status(400).json({ success: false, message: 'Érvénytelen válaszlista.' });
            }
            cleanedOptions = optionList
                .filter(opt => opt && typeof opt.optionText === 'string' && opt.optionText.trim())
                .map(opt => ({ optionText: opt.optionText.trim(), isCorrect: opt.isCorrect === true }));
            if (cleanedOptions.length < 2) {
                return res.status(400).json({ success: false, message: 'Legalább 2 válaszlehetőség szükséges.' });
            }
            const correctCount = cleanedOptions.filter(opt => opt.isCorrect).length;
            if (correctCount === 0) {
                return res.status(400).json({ success: false, message: 'Jelölj meg legalább egy helyes választ.' });
            }
            if (nextAnswerType === 'SINGLE' && correctCount > 1) {
                return res.status(400).json({ success: false, message: 'Egyszeres választásnál legfeljebb egy helyes válasz jelölhető.' });
            }
            nextAnswerCount = correctCount;
        }

        const updated = await db.transaction(async (tx) => {
            const rows = await tx.update(questions)
                .set({
                    categoryId: normalizedCategoryId,
                    questionText: questionText !== undefined ? questionText.trim() : existing[0].questionText,
                    imageUrl: imageUrl !== undefined ? imageUrl : existing[0].imageUrl,
                    explanation: explanation !== undefined
                        ? (typeof explanation === 'string' && explanation.trim() ? explanation.trim() : null)
                        : existing[0].explanation,
                    answerType: nextAnswerType,
                    answerCount: nextAnswerCount,
                })
                .where(eq(questions.id, questionId))
                .returning();
            if (cleanedOptions) {
                await tx.delete(options).where(eq(options.questionId, questionId));
                await tx.insert(options).values(cleanedOptions.map((option, order) => ({
                    questionId,
                    optionText: option.optionText,
                    isCorrect: option.isCorrect,
                    order,
                })));
            }
            if (validatedTopics) {
                await tx.delete(questionTopics).where(eq(questionTopics.questionId, questionId));
                if (validatedTopics.topicIds.length > 0) {
                    await tx.insert(questionTopics).values(validatedTopics.topicIds.map(topicId => ({
                        questionId,
                        topicId,
                    })));
                }
            }
            return rows;
        });

        return res.status(200).json({ success: true, message: 'Kérdés frissítve!', question: updated[0] });
    } catch (error) {
        console.error('Kérdés frissítési hiba:', error);
        return res.status(500).json({ success: false, message: 'Szerverhiba történt.' });
    }
};

export const answerTopicPractice = async (req, res) => {
    try {
        if (req.user.role !== 'STUDENT') {
            return res.status(403).json({ success: false, message: 'A témakörös gyakorlás diákoknak érhető el.' });
        }
        const questionId = Number(req.params.id);
        const { topicId: rawTopicId, optionIds } = req.body || {};
        const topicId = Number(rawTopicId);
        if (!Number.isInteger(questionId) || questionId < 1
            || !Number.isInteger(topicId) || topicId < 1
            || !Array.isArray(optionIds)) {
            return res.status(400).json({ success: false, message: 'Érvénytelen kérdés, témakör vagy válasz.' });
        }

        const link = await db.select({ questionId: questionTopics.questionId })
            .from(questionTopics).where(and(
                eq(questionTopics.questionId, questionId),
                eq(questionTopics.topicId, topicId),
            )).limit(1);
        if (link.length === 0) {
            return res.status(404).json({ success: false, message: 'A kérdés nem található ebben a témakörben.' });
        }

        const questionRows = await db.select({
            questionText: questions.questionText,
            explanation: questions.explanation,
        }).from(questions).where(eq(questions.id, questionId)).limit(1);
        const questionOptions = await db.select().from(options)
            .where(eq(options.questionId, questionId));
        const submittedIds = [...new Set(optionIds.map(Number))].sort((a, b) => a - b);
        if (submittedIds.some(id => !Number.isInteger(id)
            || !questionOptions.some(option => option.id === id))) {
            return res.status(400).json({ success: false, message: 'A válasz nem ehhez a kérdéshez tartozik.' });
        }

        const correctIds = questionOptions.filter(option => option.isCorrect)
            .map(option => option.id).sort((a, b) => a - b);
        const isCorrect = correctIds.length > 0
            && correctIds.length === submittedIds.length
            && correctIds.every((id, index) => id === submittedIds[index]);
        return res.status(200).json({
            success: true,
            isCorrect,
            explanation: questionRows[0]?.explanation || null,
            correctOptions: questionOptions.filter(option => option.isCorrect).map(option => option.optionText),
        });
    } catch (error) {
        console.error('Témakörös válasz ellenőrzési hiba:', error);
        return res.status(500).json({ success: false, message: 'A válasz ellenőrzése nem sikerült.' });
    }
};

// --- KÉRDÉS TÖRLÉSE (TANAR/ADMIN) ---
export const deleteQuestion = async (req, res) => {
    try {
        const { id } = req.params;

        const existing = await db.select().from(questions).where(eq(questions.id, Number(id))).limit(1);
        if (existing.length === 0) {
            return res.status(404).json({ success: false, message: 'Kérdés nem található.' });
        }

        await db.delete(questions).where(eq(questions.id, Number(id)));
        return res.status(200).json({ success: true, message: 'Kérdés törölve!' });
    } catch (error) {
        console.error('Kérdés törlési hiba:', error);
        return res.status(500).json({ success: false, message: 'Szerverhiba történt.' });
    }
};
