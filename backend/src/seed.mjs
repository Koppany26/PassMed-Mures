/*
Alapadatok feltöltése
Futtatás: npm run seed (a backend mappából)
*/
import 'dotenv/config';
import bcrypt from 'bcrypt';
import { eq } from 'drizzle-orm';
import { db } from './db_drizzle/index.js';
import { users } from './db_drizzle/users.js';
import { categories, topics, bodyRegions } from './db_drizzle/questions.js';

const log = (msg) => console.log(`[SEED] ${msg}`);

const biologyTopics = [
    { name: 'Bevezető', regionKey: 'whole_body' },
    { name: 'Biokémiai vegyületek', regionKey: 'whole_body' },
    { name: 'Sejtek és sejtélettan', regionKey: 'whole_body' },
    { name: 'A szövetek', regionKey: 'whole_body' },
    { name: 'A köztakaró', regionKey: 'skin' },
    { name: 'Csontok és ízületek', regionKey: 'legs' },
    { name: 'A csontrendszer', regionKey: 'legs' },
    { name: 'Izomszövet', regionKey: 'arms' },
    { name: 'Az izmok', regionKey: 'arms' },
    { name: 'Az idegszövet', regionKey: 'head' },
    { name: 'Az idegrendszer felépítése', regionKey: 'head' },
    { name: 'Az érzékszervek', regionKey: 'head' },
    { name: 'Endokrin rendszer', regionKey: 'whole_body' },
    { name: 'Vér', regionKey: 'whole_body' },
    { name: 'Szív- és érrendszer', regionKey: 'chest' },
    { name: 'A nyirok- és immunrendszer', regionKey: 'whole_body' },
    { name: 'Légzőrendszer', regionKey: 'chest' },
    { name: 'Emésztőrendszer', regionKey: 'abdomen' },
    { name: 'Anyagcsere és táplálkozás', regionKey: 'abdomen' },
    { name: 'Kiválasztó rendszer', regionKey: 'abdomen' },
    { name: 'Víz-, elektrolit- és sav-bázis egyensúly', regionKey: 'whole_body' },
    { name: 'Férfi szaporító rendszer', regionKey: 'pelvis' },
    { name: 'Női szaporító rendszer', regionKey: 'pelvis' },
];

const bodyRegionData = [
    { regionKey: 'whole_body', name: 'Teljes test', svgRegionId: 'whole-body' },
    { regionKey: 'head', name: 'Fej', svgRegionId: 'head' },
    { regionKey: 'chest', name: 'Mellkas', svgRegionId: 'chest' },
    { regionKey: 'abdomen', name: 'Has', svgRegionId: 'abdomen' },
    { regionKey: 'pelvis', name: 'Medence', svgRegionId: 'pelvis' },
    { regionKey: 'arms', name: 'Karok', svgRegionId: 'arms' },
    { regionKey: 'legs', name: 'Lábak', svgRegionId: 'legs' },
    { regionKey: 'skin', name: 'Köztakaró', svgRegionId: 'skin' },
];

async function ensureUser({ name, email, role, passwordHash }) {
    const existing = await db.select({ id: users.id }).from(users)
        .where(eq(users.email, email)).limit(1);
    if (existing.length > 0) {
        log(`${role === 'TEACHER' ? 'Tanár' : 'Diák'} már létezik (id: ${existing[0].id})`);
        return;
    }

    const inserted = await db.insert(users).values({
        name,
        email,
        passwordHash,
        role,
    }).returning({ id: users.id });
    log(`${role === 'TEACHER' ? 'Tanár' : 'Diák'} létrehozva (id: ${inserted[0].id})`);
}

async function ensureCategory(name) {
    const existing = await db.select({ id: categories.id }).from(categories)
        .where(eq(categories.name, name)).limit(1);
    if (existing.length > 0) return existing[0].id;

    const inserted = await db.insert(categories).values({ name })
        .returning({ id: categories.id });
    return inserted[0].id;
}

async function seed() {
    log('Alapadatok feltöltése elkezdődött...');

    const passwordHash = await bcrypt.hash('jelszo123', 10);
    await ensureUser({
        name: 'Rendszer Admin',
        email: 'admin@passmed.hu',
        role: 'ADMIN',
        passwordHash,
    });
    await ensureUser({
        name: 'Dr. Kovács Anna',
        email: 'koppanykollo3@gmail.com',
        role: 'TEACHER',
        passwordHash,
    });
    await ensureUser({
        name: 'Nagy Péter',
        email: 'diak@passmed.hu',
        role: 'STUDENT',
        passwordHash,
    });

    const biologyCategoryId = await ensureCategory('Biológia');
    await ensureCategory('Kémia');

    const regionIdByKey = new Map();
    for (const region of bodyRegionData) {
        const existing = await db.select({ id: bodyRegions.id }).from(bodyRegions)
            .where(eq(bodyRegions.regionKey, region.regionKey)).limit(1);
        if (existing.length > 0) {
            regionIdByKey.set(region.regionKey, existing[0].id);
        } else {
            const inserted = await db.insert(bodyRegions).values(region).returning({ id: bodyRegions.id });
            regionIdByKey.set(region.regionKey, inserted[0].id);
        }
    }

    for (const { name, regionKey } of biologyTopics) {
        const defaultRegionId = regionIdByKey.get(regionKey) ?? null;
        const existing = await db.select({
            id: topics.id,
            categoryId: topics.categoryId,
            bodyRegionId: topics.bodyRegionId,
        }).from(topics).where(eq(topics.name, name)).limit(1);
        if (existing.length > 0) {
            const updates = {};
            if (existing[0].categoryId !== biologyCategoryId) updates.categoryId = biologyCategoryId;
            if (existing[0].bodyRegionId === null && defaultRegionId !== null) updates.bodyRegionId = defaultRegionId;
            if (Object.keys(updates).length > 0) {
                await db.update(topics).set(updates).where(eq(topics.id, existing[0].id));
            }
            continue;
        }
        await db.insert(topics).values({
            name,
            categoryId: biologyCategoryId,
            bodyRegionId: defaultRegionId,
        });
    }

    log('Alapadatok feltöltése kész.');
    log('Vizsgatárgyak: Biológia, Kémia');
    log(`Biológiai témakörök: ${biologyTopics.length}`);
    log(`Testtérkép-régiók: ${bodyRegionData.length}`);
    log('Tesztek és kérdések nincsenek seedelve; ezeket a tanár hozza létre.');
    log('Fejlesztői belépés: tanar@passmed.hu / diak@passmed.hu (jelszó: jelszo123)');
}

seed().catch((error) => {
    console.error('[SEED] Hiba történt:', error);
    process.exitCode = 1;
});
