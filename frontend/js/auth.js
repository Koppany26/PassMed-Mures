// PassMed - Bejelentkezés / Regisztráció / Jelszó nélküli tanári belépés / Rejtett admin belépés
import {
    login,
    register,
    requestTeacherLoginCode,
    verifyTeacherLoginCode,
    setToken,
    getToken,
} from './api.js';

// Ha már van token, átirányítunk a dashboardra
if (getToken()) {
    window.location.href = '/dashboard.html';
}

const alertBox = document.getElementById('alert');
const adminAlertBox = document.getElementById('adminAlert');
const studentPane = document.getElementById('studentAuthPane');
const teacherPane = document.getElementById('teacherAuthPane');
const showOtherAuthBtn = document.getElementById('showOtherAuthBtn');
const backToStudentBtn = document.getElementById('backToStudentBtn');

const adminTriggerBtn = document.getElementById('adminTriggerBtn');
const adminAuthModal = document.getElementById('adminAuthModal');
const closeAdminModalBtn = document.getElementById('closeAdminModalBtn');

const loginForm = document.getElementById('loginForm');
const registerForm = document.getElementById('registerForm');
const showRegisterBtn = document.getElementById('showRegister');
const showLoginBtn = document.getElementById('showLogin');

const teacherRequestCodeForm = document.getElementById('teacherRequestCodeForm');
const teacherVerifyCodeForm = document.getElementById('teacherVerifyCodeForm');
const teacherDevCodeBox = document.getElementById('teacherDevCodeBox');
const adminLoginForm = document.getElementById('adminLoginForm');

let activeTeacherEmail = '';

function showAlert(message, type = 'error', targetBox = alertBox) {
    targetBox.textContent = message;
    targetBox.className = `alert show alert-${type}`;
    setTimeout(() => {
        targetBox.className = 'alert';
    }, 6000);
}

function setAuthMode(mode) {
    const isTeacher = mode === 'teacher';
    studentPane.classList.toggle('hidden', isTeacher);
    teacherPane.classList.toggle('hidden', !isTeacher);
    // A jobb alsó sarokban lévő apró admin ikon csak az „Egyéb bejelentkezés” (tanári) nézetben jelenik meg
    adminTriggerBtn.classList.toggle('hidden', !isTeacher);
    alertBox.className = 'alert';
}

function openAdminModal() {
    adminAlertBox.className = 'alert';
    adminAuthModal.classList.remove('hidden');
    setTimeout(() => document.getElementById('adminEmail')?.focus(), 50);
}

function closeAdminModal() {
    adminAuthModal.classList.add('hidden');
    adminAlertBox.className = 'alert';
}

showOtherAuthBtn.addEventListener('click', () => {
    setAuthMode('teacher');
    document.getElementById('teacherEmail')?.focus();
});

backToStudentBtn.addEventListener('click', () => {
    setAuthMode('student');
});

adminTriggerBtn.addEventListener('click', openAdminModal);
closeAdminModalBtn.addEventListener('click', closeAdminModal);

adminAuthModal.addEventListener('click', (e) => {
    if (e.target === adminAuthModal) closeAdminModal();
});

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !adminAuthModal.classList.contains('hidden')) {
        closeAdminModal();
    }
});

// Kényelmi extra: /#admin közvetlen URL esetén is megnyitja az admin modált
if (window.location.hash === '#admin') {
    setAuthMode('teacher');
    openAdminModal();
}

// Diák űrlapok váltása
showRegisterBtn.addEventListener('click', () => {
    loginForm.classList.add('hidden');
    showRegisterBtn.classList.add('hidden');
    registerForm.classList.remove('hidden');
    showLoginBtn.classList.remove('hidden');
});

showLoginBtn.addEventListener('click', () => {
    registerForm.classList.add('hidden');
    showLoginBtn.classList.add('hidden');
    loginForm.classList.remove('hidden');
    showRegisterBtn.classList.remove('hidden');
});

// 1. Diák bejelentkezés
loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('loginEmail').value;
    const password = document.getElementById('loginJelszo').value;

    try {
        const data = await login(email, password, 'STUDENT');
        setToken(data.token);
        showAlert('Sikeres bejelentkezés!', 'success');
        setTimeout(() => { window.location.href = '/dashboard.html'; }, 400);
    } catch (error) {
        showAlert(error.message);
    }
});

// Diák regisztráció
registerForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('regNev').value;
    const email = document.getElementById('regEmail').value;
    const password = document.getElementById('regJelszo').value;

    try {
        await register(name, email, password);
        showAlert('Sikeres regisztráció! Most jelentkezz be.', 'success');
        registerForm.classList.add('hidden');
        showLoginBtn.classList.add('hidden');
        loginForm.classList.remove('hidden');
        showRegisterBtn.classList.remove('hidden');
        registerForm.reset();
    } catch (error) {
        showAlert(error.message);
    }
});

// 2. Tanár belépési kód kérése (jelszó nélkül)
teacherRequestCodeForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('teacherEmail').value.trim();
    const btn = document.getElementById('sendTeacherCodeBtn');
    btn.disabled = true;
    try {
        const data = await requestTeacherLoginCode(email);
        activeTeacherEmail = email;
        showAlert(data.message, 'success');
        teacherVerifyCodeForm.classList.remove('hidden');
        document.getElementById('teacherCode').focus();

        if (data.devCode) {
            teacherDevCodeBox.textContent = `Fejlesztői mód (helyi tesztkód): ${data.devCode}`;
            teacherDevCodeBox.classList.remove('hidden');
        } else {
            teacherDevCodeBox.classList.add('hidden');
        }
    } catch (error) {
        teacherVerifyCodeForm.classList.add('hidden');
        teacherDevCodeBox.classList.add('hidden');
        showAlert(error.message);
    } finally {
        btn.disabled = false;
    }
});

// Tanár belépés 6 jegyű kóddal
teacherVerifyCodeForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = activeTeacherEmail || document.getElementById('teacherEmail').value.trim();
    const code = document.getElementById('teacherCode').value.trim();
    try {
        const data = await verifyTeacherLoginCode(email, code);
        setToken(data.token);
        showAlert('Sikeres tanári bejelentkezés!', 'success');
        setTimeout(() => { window.location.href = '/dashboard.html'; }, 400);
    } catch (error) {
        showAlert(error.message);
    }
});

// 3. Admin bejelentkezés (modálból)
adminLoginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('adminEmail').value;
    const password = document.getElementById('adminPassword').value;

    try {
        const data = await login(email, password, 'ADMIN');
        setToken(data.token);
        showAlert('Sikeres admin bejelentkezés!', 'success', adminAlertBox);
        setTimeout(() => { window.location.href = '/dashboard.html'; }, 400);
    } catch (error) {
        showAlert(error.message, 'error', adminAlertBox);
    }
});
