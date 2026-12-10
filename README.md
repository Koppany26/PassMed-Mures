# PassMed-Mures

Orvosi felvételi és államvizsga felkészítő platform (diák, tanár és admin szerepkörrel).

---

## Szerepkörök és hitelesítés

A bejelentkező oldal alapértelmezetten a **Diák** belépést és regisztrációt mutatja, felesleges szerepkör-fülek nélkül:

- **Diák (`STUDENT`)**: E-mail + jelszó alapú regisztráció és belépés közvetlenül a kezdőlapon.
- **Tanár (`TEACHER`)**: Az **„Egyéb bejelentkezés”** gombbal érhető el; jelszó nélküli, kétlépéses **e-mail + 6 számjegyű egyszer használatos kód** alapú belépés (`/api/auth/teacher/request-code`, `/api/auth/teacher/verify-code`). A rendszer ellenőrzi, hogy az e-mail cím `TEACHER` jogosultsággal szerepel-e az adatbázisban, így diák nem tud tanárként belépni. *(Fejlesztői módban, SMTP-beállítás nélkül a generált kód a szerver konzolján és a fejlesztői válaszban is megjelenik.)*
- **Admin (`ADMIN`)**: A diák felületen egyáltalán nem látszik; csak az **„Egyéb bejelentkezés”** nézetben jelenik meg a képernyő jobb alsó sarkában egy apró, diszkrét pajzs ikon (vagy a `/#admin` címen), amely felugró modálban nyitja meg az admin belépést. Minden tanári funkció mellett hozzáfér a **Tanárok kezelése** felülethez (`/api/admin/teachers`).

---

## Főbb funkciók

### Diák felület
- **Tesztek és kitöltés**:
  - A csoporthoz nem rendelt tesztek szabadon gyakorolhatók, a csoporthoz rendelt teszteket pedig csak az adott csoport tagjai érik el.
  - Folyamatban lévő kitöltés folytatása vagy megszakítása, eredmények és statisztikák visszanézése.
  - **Próba- és éles vizsgamód**: Próba módban gyakorlás válasz-magyarázatokkal; éles vizsgamódban időkorlát, opcionális szünet és vizsgafelügyelet (lapváltás, ablakelhagyás, teljes képernyő elhagyása, másolás/beillesztés naplózása, 3 figyelmeztetés után automatikus beadás).
  - **Privát magánszféra**: A diák saját gyakorló tesztjei és csoporttól független kitöltései nem láthatók a tanárok számára.
- **Tanulás központ** (3 al-fül):
  1. **Saját teszt készítése**: Személyre szabott gyakorló teszt generálása a meglévő kérdésbankból vizsgatárgy, kérdésszám és **témakörönkénti százalékos (`%`) prioritás** beállításával, kereshető témakör-választóval.
  2. **Tanulókártyák (Flashcards — Spaced Repetition)**: 3D megfordítható kártyák létrehozása témakörökből, egyedi kérdésekből vagy tesztek hibás válaszaiból, 1–5 értékeléssel és időzített ismétléssel.
  3. **Témakörös gyakorlás & Tananyagok**: Kérdésenkénti témakörös gyakorlás, valamint a témakörökhöz feltöltött tananyagok (PDF/PPT/PPTX) megtekintése.
- **Papír válaszlapok & Képes (OMR) javítás**: Minden teszthez nyomtatható, sarokjelekkel ellátott buborékos válaszlap és kérdéssor generálható. A kitöltött válaszlap fotójának feltöltésekor a böngészőben futó Canvas-alapú OMR elemző felismeri a jelöléseket, és ellenőrzés után automatikusan kijavítja a tesztet.
- **Csoportjaim**: Csatlakozás tanári csoportokhoz meghívóval vagy csoportkóddal, csoporttesztek elérése.
- **Hibajelzés**: Hibás tesztek vagy kérdések bejelentése a tanároknak.

### Tanár és Admin felület
- **Teszt létrehozása és beolvasása (DOCX / PDF / Kép)**:
  - Manuális tesztkészítés, valamint dokumentum- és kép alapú (`test_scan_imports`) tesztimport.
  - A beolvasás előnézetében a **Megoldókulcs (barem)** feltöltése/beolvasása közvetlenül a kérdések felett található, a témakörök kereshető választóval állíthatók, a lap alján pedig egyetlen **Teszt mentése** gomb rögzíti a tesztet.
  - **Ismétlődésmentes kérdésbank**: Mind a manuális kérdésfelvitel, mind a tesztimport felismeri a már létező kérdéseket és duplikálás nélkül újrahasznosítja őket.
- **Tesztek szerkesztése**: Meglévő tesztek kérdéseinek, válaszlehetőségeinek és témaköreinek szerkesztése kereshető témakör-választóval.
- **Csoportok**: Csoportok létrehozása, diákok meghívása e-mailben vagy csoportkóddal, tagok és megosztott tesztek kezelése, valamint a csoportkitöltések és vizsgafelügyeleti naplók megtekintése.
- **Kérdésbank & Témák**: Vizsgatárgyak és témakörök létrehozása (üres katalógus esetén a rendszer automatikusan betölti a *Biológia* és *Kémia* tárgyakat, valamint a 23 alap biológiai témakört), kereshető kérdésbank kezelése.
- **Tananyagok**: PPT / PPTX / PDF tananyagok feltöltése és törlése témakörökhöz.
- **Hibajelzések**: A diákok által beküldött hibajelzések áttekintése, javítása és lezárása.
- **Tanárok kezelése (csak Admin)**: Új tanárok felvétele az adatbázisba és a tanári fiókok kezelése.

---

## Technológiai stack

- **Backend**: Node.js (ES Modules), Express 5, TypeScript/TSX (`tsx`), Drizzle ORM & `drizzle-kit`, PostgreSQL (`pg`), JWT (`jsonwebtoken`), `bcrypt`, `multer`, `mammoth` (DOCX), `pdf-parse` (PDF).
- **Frontend**: Natív HTML5, CSS3, moduláris ES6 JavaScript (`frontend/js/`), HTML5 Canvas OMR feldolgozó.

---

## Projekt struktúra

```text
PassMed-Mures/
├── backend/
│   ├── drizzle/                 # Generált SQL migrációk és metaadatok
│   ├── scripts/
│   │   └── test-barem.mjs       # Megoldókulcs (barem) parser teszt szkript
│   ├── src/
│   │   ├── app.mjs              # Express szerver belépési pont (API + statikus frontend)
│   │   ├── seed.mjs             # Kezdőadatok betöltése (fiókok, tárgyak, témakörök)
│   │   ├── controllers/         # Üzleti logika (auth, admin, tests, attempts, groups, flashcards, paperSheet, ...)
│   │   ├── db_drizzle/          # Drizzle ORM séma és adatbázis-kapcsolat
│   │   ├── middleware/          # JWT hitelesítés és szerepkör-ellenőrzés
│   │   └── routes/              # REST API útvonalak (/api/*)
│   ├── drizzle.config.ts
│   └── package.json
├── frontend/
│   ├── index.html               # Diák belépés + Egyéb bejelentkezés (Tanár & rejtett Admin modál)
│   ├── dashboard.html           # Szerepkör-alapú főalkalmazás
│   ├── css/style.css
│   └── js/
│       ├── api.js               # Backend API kliens
│       ├── auth.js              # Diák / Tanár (kódos) / Admin belépés
│       ├── dashboard.js         # Alkalmazáslogika és nézetek
│       └── omr.js               # Nyomtatható válaszlap + Canvas OMR elemző
└── Tetelek/                     # Minta felvételi tétel- és javítókulcs-fájlok
```

---

## Telepítés és futtatás

Minden Node.js / npm parancs a `backend` mappából futtatandó (vagy a projekt gyökeréből `npm --prefix backend run ...` formában).

### 1. Függőségek telepítése
```bash
cd backend
npm install
```

### 2. Környezeti változók (`backend/.env`)
Hozz létre egy `.env` fájlt a `backend/` mappában a saját PostgreSQL adatbázisod adataival:
```env
DATABASE_URL="postgresql://felhasznalo:jelszo@localhost:5432/passmed_mures"
JWT_SECRET="titkos-jwt-kulcs"
PORT=3000
```

### 3. Adatbázis migráció és kezdőadatok (seed)
```bash
cd backend
npm run db:migrate
npm run seed
```
*(Sémamódosítás után új migráció generálása: `npm run db:generate`.)*

### 4. Szerver indítása
```bash
cd backend
npm run dev
```
Ezután az alkalmazás a `http://localhost:3000` címen érhető el.

---

## Fejlesztői tesztfiókok (`npm run seed` után)

| Szerepkör | E-mail | Belépés módja |
|---|---|---|
| **Admin** | `admin@passmed.hu` | Jelszó: `jelszo123` (Egyéb bejelentkezés → jobb alsó sarok ikon, vagy `/#admin`) |
| **Tanár** | `tanar@passmed.hu` | Jelszó nélküli 6 számjegyű e-mail kód (Egyéb bejelentkezés) |
| **Diák** | `diak@passmed.hu` | Jelszó: `jelszo123` (kezdőlap) |
