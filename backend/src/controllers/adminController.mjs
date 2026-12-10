/*
Adminisztrátori műveletek: tanárok felvétele, listázása, törlése
*/
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import { desc, eq } from 'drizzle-orm';
import { db } from '../db_drizzle/index.js';
import { users } from '../db_drizzle/users.js';

export const listTeachers = async (req, res) => {
    try {
        const result = await db.select({
            id: users.id,
            name: users.name,
            email: users.email,
            role: users.role,
            createdAt: users.createdAt,
        }).from(users)
            .where(eq(users.role, 'TEACHER'))
            .orderBy(desc(users.createdAt));

        return res.status(200).json({ success: true, teachers: result });
    } catch (error) {
        console.error('Tanárlista lekérési hiba:', error);
        return res.status(500).json({ success: false, message: 'A tanárok betöltése nem sikerült.' });
    }
};

export const addTeacher = async (req, res) => {
    try {
        const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
        const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';

        if (name.length < 2 || name.length > 120) {
            return res.status(400).json({ success: false, message: 'A tanár neve 2 és 120 karakter közötti legyen.' });
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return res.status(400).json({ success: false, message: 'Adj meg egy érvényes e-mail-címet.' });
        }

        const existing = await db.select().from(users).where(eq(users.email, email)).limit(1);
        if (existing.length > 0) {
            if (existing[0].role === 'TEACHER') {
                return res.status(409).json({ success: false, message: 'Ez az e-mail-cím már tanárként szerepel az adatbázisban.' });
            }
            if (existing[0].role === 'ADMIN') {
                return res.status(409).json({ success: false, message: 'Ez az e-mail-cím admin fiókhoz tartozik.' });
            }
            // Ha diák volt, előléptetjük tanárrá
            const updated = await db.update(users).set({
                name,
                role: 'TEACHER',
                updatedAt: new Date(),
            }).where(eq(users.id, existing[0].id)).returning({
                id: users.id,
                name: users.name,
                email: users.email,
                role: users.role,
                createdAt: users.createdAt,
            });
            return res.status(200).json({
                success: true,
                message: 'A felhasználó tanári jogosultságot kapott! Mostantól e-mail-címmel és belépési kóddal tud belépni.',
                teacher: updated[0],
            });
        }

        // Jelszó nélküli tanári fiók: véletlen, nem kitalálható hash kerül a kötelező mezőbe
        const unusablePassword = crypto.randomBytes(32).toString('hex');
        const passwordHash = await bcrypt.hash(unusablePassword, 10);

        const created = await db.insert(users).values({
            name,
            email,
            passwordHash,
            role: 'TEACHER',
        }).returning({
            id: users.id,
            name: users.name,
            email: users.email,
            role: users.role,
            createdAt: users.createdAt,
        });

        return res.status(201).json({
            success: true,
            message: 'Tanár sikeresen hozzáadva! E-mail-címmel és egyszeri kóddal tud bejelentkezni.',
            teacher: created[0],
        });
    } catch (error) {
        console.error('Tanár hozzáadási hiba:', error);
        return res.status(500).json({ success: false, message: 'A tanár hozzáadása nem sikerült.' });
    }
};

export const removeTeacher = async (req, res) => {
    try {
        const teacherId = Number(req.params.id);
        if (!Number.isInteger(teacherId) || teacherId < 1) {
            return res.status(400).json({ success: false, message: 'Érvénytelen tanárazonosító.' });
        }

        const existing = await db.select().from(users).where(eq(users.id, teacherId)).limit(1);
        if (existing.length === 0 || existing[0].role !== 'TEACHER') {
            return res.status(404).json({ success: false, message: 'A megadott tanár nem található.' });
        }

        await db.delete(users).where(eq(users.id, teacherId));
        return res.status(200).json({ success: true, message: 'Tanár törölve az adatbázisból.' });
    } catch (error) {
        console.error('Tanár törlési hiba:', error);
        return res.status(500).json({ success: false, message: 'A tanár törlése nem sikerült (lehet, hogy még van hozzárendelt csoportja).' });
    }
};
