/* 
Regisztráció, diák/admin belépés és jelszó nélküli (e-mail + kód) tanári belépés
*/
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { eq } from 'drizzle-orm';
import { db } from '../db_drizzle/index.js';
import { users } from '../db_drizzle/users.js';

// Egyszer használatos tanári belépési kódok (email -> { code, expiresAt, attempts })
const teacherLoginCodes = new Map();
const CODE_TTL_MS = 15 * 60 * 1000; // 15 perc
const MAX_CODE_ATTEMPTS = 5;

function signAuthToken(user) {
    return jwt.sign(
        { id: user.id, role: user.role },
        process.env.JWT_SECRET || 'nagyon_titkos_kulcs_ide',
        { expiresIn: '1d' },
    );
}

// --- REGISZTRÁCIÓ (KIZÁRÓLAG DIÁK) ---
export const registerUser = async (req, res) => {
    try {
        const { name, email, password } = req.body || {};
        if (typeof name !== 'string' || !name.trim() || typeof email !== 'string' || !email.trim() || typeof password !== 'string' || password.length < 6) {
            return res.status(400).json({ success: false, message: 'A név, érvényes email cím és legalább 6 karakteres jelszó kötelező.' });
        }
        const normalizedEmail = email.toLowerCase().trim();
        const normalizedName = name.trim();

        const existing = await db.select().from(users).where(eq(users.email, normalizedEmail)).limit(1);
        if (existing.length > 0) {
            return res.status(400).json({ success: false, message: 'Ez az email cím már foglalt.' });
        }

        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        const newUser = await db.insert(users).values({
            name: normalizedName,
            email: normalizedEmail,
            passwordHash: hashedPassword,
            role: 'STUDENT',
        }).returning();

        return res.status(201).json({
            success: true,
            message: 'Sikeres diák regisztráció!',
            user: { id: newUser[0].id, name: newUser[0].name }
        });
    } catch (error) {
        console.error('Regisztrációs hiba:', error);
        return res.status(500).json({ success: false, message: 'Szerverhiba történt.' });
    }
};

// --- DIÁK / ADMIN BEJELENTKEZÉS (JELSZÓVAL) ---
export const loginUser = async (req, res) => {
    try {
        const { email, password, portal } = req.body || {};
        if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password) {
            return res.status(400).json({ success: false, message: 'Az email cím és a jelszó megadása kötelező.' });
        }
        const normalizedEmail = email.toLowerCase().trim();

        const foundUsers = await db.select().from(users).where(eq(users.email, normalizedEmail)).limit(1);
        const user = foundUsers[0];

        if (!user) {
            return res.status(401).json({ success: false, message: 'Helytelen email vagy jelszó.' });
        }

        // A tanárok kizárólag a külön e-mail + egyszeri kódos felületen léphetnek be
        if (user.role === 'TEACHER') {
            return res.status(403).json({
                success: false,
                message: 'Tanári fiókkal az "Egyéb bejelentkezés" gombra kattintva, e-mailes belépési kóddal tudsz bejelentkezni.',
            });
        }

        if (portal === 'ADMIN' && user.role !== 'ADMIN') {
            return res.status(403).json({
                success: false,
                message: 'Ez a fiók nem rendelkezik adminisztrátori jogosultsággal.',
            });
        }
        if (portal === 'STUDENT' && user.role !== 'STUDENT') {
            return res.status(403).json({
                success: false,
                message: 'Ez a fiók nem diák fiók. Használd a megfelelő belépési fület.',
            });
        }

        const isMatch = await bcrypt.compare(password, user.passwordHash);
        if (!isMatch) {
            return res.status(401).json({ success: false, message: 'Helytelen email vagy jelszó.' });
        }

        const token = signAuthToken(user);

        return res.status(200).json({
            success: true,
            message: 'Sikeres bejelentkezés!',
            token,
            user: { id: user.id, name: user.name, role: user.role }
        });
    } catch (error) {
        console.error('Belépési hiba:', error);
        return res.status(500).json({ success: false, message: 'Szerverhiba történt.' });
    }
};

// --- TANÁR BELÉPÉSI KÓD KÉRÉSE (JELSZÓ NÉLKÜLI, RANG ELLENŐRZÉSSEL) ---
export const requestTeacherCode = async (req, res) => {
    try {
        const rawEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
            return res.status(400).json({ success: false, message: 'Adj meg egy érvényes e-mail-címet.' });
        }

        const foundUsers = await db.select().from(users).where(eq(users.email, rawEmail)).limit(1);
        const user = foundUsers[0];

        if (!user || user.role !== 'TEACHER') {
            return res.status(403).json({
                success: false,
                message: 'Ez az e-mail-cím nem rendelkezik tanári jogosultsággal. Az adminisztrátor tud tanárként felvenni.',
            });
        }

        const code = String(crypto.randomInt(100000, 1000000));
        teacherLoginCodes.set(rawEmail, {
            code,
            expiresAt: Date.now() + CODE_TTL_MS,
            attempts: 0,
        });

        // Fejlesztői / helyi környezetben kiírjuk a konzolra és visszaküldjük devCode-ként,
        // élesben SMTP-vel küldhető ki.
        console.log(`[PASSMED TANÁRI BELÉPÉSI KÓD] ${rawEmail} -> ${code} (15 percig érvényes)`);

        return res.status(200).json({
            success: true,
            message: 'A 6 jegyű belépési kódot elküldtük a tanári e-mail-címedre (15 percig érvényes).',
            devCode: process.env.NODE_ENV === 'production' ? undefined : code,
        });
    } catch (error) {
        console.error('Tanári kód kérési hiba:', error);
        return res.status(500).json({ success: false, message: 'A belépési kód generálása nem sikerült.' });
    }
};

// --- TANÁR BELÉPÉSI KÓD ELLENŐRZÉSE ÉS BEJELENTKEZTETÉS ---
export const verifyTeacherCode = async (req, res) => {
    try {
        const rawEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
        const rawCode = typeof req.body?.code === 'string' ? req.body.code.trim() : String(req.body?.code || '').trim();

        if (!rawEmail || !/^\d{6}$/.test(rawCode)) {
            return res.status(400).json({ success: false, message: 'Add meg az e-mail-címet és a 6 jegyű belépési kódot.' });
        }

        const foundUsers = await db.select().from(users).where(eq(users.email, rawEmail)).limit(1);
        const user = foundUsers[0];
        if (!user || user.role !== 'TEACHER') {
            return res.status(403).json({ success: false, message: 'Ez az e-mail-cím nem rendelkezik tanári jogosultsággal.' });
        }

        const entry = teacherLoginCodes.get(rawEmail);
        if (!entry) {
            return res.status(400).json({ success: false, message: 'Nincs aktív belépési kód ehhez az e-mail-címhez. Kérj új kódot!' });
        }
        if (Date.now() > entry.expiresAt) {
            teacherLoginCodes.delete(rawEmail);
            return res.status(400).json({ success: false, message: 'A belépési kód lejárt. Kérj új kódot!' });
        }

        entry.attempts += 1;
        if (entry.attempts > MAX_CODE_ATTEMPTS) {
            teacherLoginCodes.delete(rawEmail);
            return res.status(429).json({ success: false, message: 'Túl sok hibás próbálkozás. Kérj új belépési kódot!' });
        }

        if (entry.code !== rawCode) {
            return res.status(401).json({ success: false, message: 'Hibás belépési kód.' });
        }

        teacherLoginCodes.delete(rawEmail);
        const token = signAuthToken(user);

        return res.status(200).json({
            success: true,
            message: 'Sikeres tanári bejelentkezés!',
            token,
            user: { id: user.id, name: user.name, role: user.role },
        });
    } catch (error) {
        console.error('Tanári kód ellenőrzési hiba:', error);
        return res.status(500).json({ success: false, message: 'A bejelentkezés nem sikerült.' });
    }
};

// --- AKTUÁLIS FELHASZNÁLÓ LEKÉRÉSE ---
export const getMe = async (req, res) => {
    try {
        const foundUsers = await db.select({
            id: users.id,
            name: users.name,
            email: users.email,
            role: users.role,
            groupId: users.groupId,
        }).from(users).where(eq(users.id, req.user.id)).limit(1);

        const user = foundUsers[0];
        if (!user) {
            return res.status(404).json({ success: false, message: 'Felhasználó nem található.' });
        }

        return res.status(200).json({ success: true, user });
    } catch (error) {
        console.error('Felhasználó lekérési hiba:', error);
        return res.status(500).json({ success: false, message: 'Szerverhiba történt.' });
    }
};
