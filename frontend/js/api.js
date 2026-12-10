// PassMed - API segédfüggvények
const API_BASE = (typeof window !== 'undefined' && window.location.origin && window.location.origin.startsWith('http'))
    ? `${window.location.origin}/api`
    : 'http://localhost:3000/api';

// Token kezelés localStorage-ban
export const getToken = () => localStorage.getItem('passmed_token');
export const setToken = (token) => localStorage.setItem('passmed_token', token);
export const clearToken = () => localStorage.removeItem('passmed_token');

// Általános fetch wrapper JWT-vel
export async function apiFetch(path, options = {}) {
    const token = getToken();
    const headers = {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
    };

    if (token) {
        headers['Authorization'] = `Bearer ${token}`;
    }

    const response = await fetch(`${API_BASE}${path}`, {
        ...options,
        headers,
    });

    // Biztonságos JSON parse: ha üres a válasz, ne dobjon hibát
    let data = {};
    const text = await response.text();
    if (text) {
        try {
            data = JSON.parse(text);
        } catch (e) {
            data = { message: text };
        }
    }

    if (!response.ok) {
        throw new Error(data.message || `Hiba történt a kérés során (${response.status}).`);
    }
    return data;
}

// --- AUTH ---
export const register = (name, email, password) =>
    apiFetch('/auth/register', {
        method: 'POST',
        body: JSON.stringify({ name, email, password }),
    });

export const login = (email, password, portal = 'STUDENT') =>
    apiFetch('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password, portal }),
    });

export const requestTeacherLoginCode = (email) =>
    apiFetch('/auth/teacher/request-code', {
        method: 'POST',
        body: JSON.stringify({ email }),
    });

export const verifyTeacherLoginCode = (email, code) =>
    apiFetch('/auth/teacher/verify-code', {
        method: 'POST',
        body: JSON.stringify({ email, code }),
    });

export const getMe = () => apiFetch('/auth/me');

// --- ADMIN (TANÁROK KEZELÉSE) ---
export const getAdminTeachers = () => apiFetch('/admin/teachers');
export const addAdminTeacher = (name, email) =>
    apiFetch('/admin/teachers', {
        method: 'POST',
        body: JSON.stringify({ name, email }),
    });
export const deleteAdminTeacher = (id) =>
    apiFetch(`/admin/teachers/${id}`, { method: 'DELETE' });

// --- KATEGÓRIÁK, TÉMAKÖRÖK, TESTTÉRKÉP ÉS KÉRDÉSEK ---
export const getCategories = () => apiFetch('/categories');
export const getTopics = (categoryId) =>
    apiFetch(categoryId ? `/topics?categoryId=${categoryId}` : '/topics');
export const createTopic = (data) =>
    apiFetch('/topics', {
        method: 'POST',
        body: JSON.stringify(data),
    });
export const getTopicMaterials = (topicId) => apiFetch(`/materials/topics/${topicId}`);
export const uploadTopicMaterial = (topicId, formData) =>
    apiUpload(`/materials/topics/${topicId}`, formData);
export const deleteTopicMaterial = (materialId) =>
    apiFetch(`/materials/${materialId}`, { method: 'DELETE' });
export const getUploadUrl = (fileUrl) => {
    const url = new URL(fileUrl, new URL(API_BASE).origin);
    if (url.origin !== new URL(API_BASE).origin || !url.pathname.startsWith('/uploads/')) {
        throw new Error('Érvénytelen fájl-hivatkozás.');
    }
    return url.toString();
};
export const createCategory = (name) =>
    apiFetch('/categories', {
        method: 'POST',
        body: JSON.stringify({ name }),
    });

export const getQuestions = (categoryId, topicId) => {
    const params = new URLSearchParams();
    if (categoryId) params.set('categoryId', categoryId);
    if (topicId) params.set('topicId', topicId);
    return apiFetch(`/questions${params.size ? `?${params}` : ''}`);
};
export const answerTopicPractice = (questionId, topicId, optionIds) =>
    apiFetch(`/questions/${questionId}/practice-answer`, {
        method: 'POST',
        body: JSON.stringify({ topicId, optionIds }),
    });

export const createQuestion = (data) =>
    apiFetch('/questions', {
        method: 'POST',
        body: JSON.stringify(data),
    });

// --- TESZTEK ---
export const getTests = () => apiFetch('/tests');
export const createStudentPracticeTest = (payload) =>
    apiFetch('/tests/practice', {
        method: 'POST',
        body: JSON.stringify(Array.isArray(payload) ? { topicIds: payload } : payload),
    });
export const getTestById = (id) => apiFetch(`/tests/${id}`);
export const createTest = (data) =>
    apiFetch('/tests', {
        method: 'POST',
        body: JSON.stringify(data),
    });
export const updateTest = (id, data) =>
    apiFetch(`/tests/${id}`, {
        method: 'PUT',
        body: JSON.stringify(data),
    });
export const deleteTest = (id) =>
    apiFetch(`/tests/${id}`, { method: 'DELETE' });
export const updateTestQuestion = (testId, questionId, data) =>
    apiFetch(`/tests/${testId}/questions/${questionId}`, {
        method: 'PUT',
        body: JSON.stringify(data),
    });

export const addQuestionToTest = (testId, questionId, points = 1) =>
    apiFetch(`/tests/${testId}/questions`, {
        method: 'POST',
        body: JSON.stringify({ questionId, points }),
    });
export const removeQuestionFromTest = (testId, questionId) =>
    apiFetch(`/tests/${testId}/questions/${questionId}`, { method: 'DELETE' });
export const reportTestIssue = (testId, data) =>
    apiFetch(`/tests/${testId}/reports`, {
        method: 'POST',
        body: JSON.stringify(data),
    });
export const getOpenTestReports = () => apiFetch('/tests/reports/inbox');
export const resolveTestReport = (reportId) =>
    apiFetch(`/tests/reports/${reportId}/resolve`, { method: 'PATCH' });

// --- CSOPORTOK ---
export const getMyGroups = () => apiFetch('/groups');
export const createGroup = (name) =>
    apiFetch('/groups', { method: 'POST', body: JSON.stringify({ name }) });
export const deleteGroup = (groupId) =>
    apiFetch(`/groups/${groupId}`, { method: 'DELETE' });
export const removeGroupMember = (groupId, studentId) =>
    apiFetch(`/groups/${groupId}/members/${studentId}`, { method: 'DELETE' });
export const inviteToGroup = (groupId, email) =>
    apiFetch(`/groups/${groupId}/invitations`, {
        method: 'POST',
        body: JSON.stringify({ email }),
    });
export const assignTestToGroup = (groupId, testId) =>
    apiFetch(`/groups/${groupId}/tests`, {
        method: 'POST',
        body: JSON.stringify({ testId }),
    });
export const unassignTestFromGroup = (groupId, testId) =>
    apiFetch(`/groups/${groupId}/tests/${testId}`, { method: 'DELETE' });
export const getGroupAttempts = (groupId) => apiFetch(`/groups/${groupId}/attempts`);
export const getMyGroupInvitations = () => apiFetch('/groups/invitations');
export const acceptGroupInvitation = (invitationId) =>
    apiFetch(`/groups/invitations/${invitationId}/accept`, { method: 'POST' });
export const joinGroupByCode = (joinCode) =>
    apiFetch('/groups/join', {
        method: 'POST',
        body: JSON.stringify({ joinCode }),
    });

// --- KITÖLTÉSEK ---
export const startAttempt = (testId) =>
    apiFetch(`/tests/${testId}/attempts`, {
        method: 'POST',
    });

export const submitAttempt = (attemptId, answers) =>
    apiFetch(`/attempts/${attemptId}/submit`, {
        method: 'POST',
        body: JSON.stringify({ answers }),
    });
export const abandonAttempt = (attemptId) =>
    apiFetch(`/attempts/${attemptId}/abandon`, {
        method: 'POST',
    });
export const logProctorEvent = (attemptId, eventType, metadata = null) =>
    apiFetch(`/attempts/${attemptId}/events`, {
        method: 'POST',
        body: JSON.stringify({ eventType, metadata }),
    });

export const getMyAttempts = () => apiFetch('/attempts/my');
export const getAttemptById = (id) => apiFetch(`/attempts/${id}`);

// --- TANULÓKÁRTYÁK (FLASHCARDS) ---
export const getFlashcards = ({ dueOnly = false, topicId = '' } = {}) => {
    const params = new URLSearchParams();
    if (dueOnly) params.set('dueOnly', 'true');
    if (topicId) params.set('topicId', topicId);
    return apiFetch(`/flashcards${params.size ? `?${params}` : ''}`);
};
export const createFlashcard = (questionId) =>
    apiFetch('/flashcards', {
        method: 'POST',
        body: JSON.stringify({ questionId }),
    });
export const generateFlashcardsFromTopic = (topicId) =>
    apiFetch('/flashcards/from-topic', {
        method: 'POST',
        body: JSON.stringify({ topicId }),
    });
export const generateFlashcardsFromAttempt = (attemptId) =>
    apiFetch(`/flashcards/from-attempt/${attemptId}`, {
        method: 'POST',
    });
export const reviewFlashcard = (cardId, rating) =>
    apiFetch(`/flashcards/${cardId}/review`, {
        method: 'POST',
        body: JSON.stringify({ rating }),
    });
export const deleteFlashcard = (cardId) =>
    apiFetch(`/flashcards/${cardId}`, { method: 'DELETE' });

// --- PAPÍRALAPÚ VÁLASZLAPOK ÉS KÉPES JAVÍTÁS ---
export const generatePaperSheet = (testId, studentId = null) =>
    apiFetch('/paper-sheets/generate', {
        method: 'POST',
        body: JSON.stringify(studentId ? { testId, studentId } : { testId }),
    });
export const getPaperSheets = () => apiFetch('/paper-sheets');
export const getPaperSheetById = (id) => apiFetch(`/paper-sheets/${id}`);
export const uploadPaperSheetScan = (id, formData) =>
    apiUpload(`/paper-sheets/${id}/scan`, formData);
export const gradePaperSheet = (id, answers) =>
    apiFetch(`/paper-sheets/${id}/grade`, {
        method: 'POST',
        body: JSON.stringify({ answers }),
    });

// --- TESZT IMPORT (fájlfeltöltés + képes szkennelés) ---
export async function apiUpload(path, formData) {
    const token = getToken();
    const headers = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const response = await fetch(`${API_BASE}${path}`, {
        method: 'POST',
        headers,
        body: formData,
    });

    let data = {};
    const text = await response.text();
    if (text) {
        try {
            data = JSON.parse(text);
        } catch (e) {
            data = { message: text };
        }
    }
    if (!response.ok) {
        throw new Error(data.message || `Hiba a feltöltés során (${response.status}).`);
    }
    return data;
}

export const uploadTestFile = (formData) => apiUpload('/tests/import', formData);
export const uploadScanTestFile = (formData) => apiUpload('/tests/import/scan', formData);
export const getImportPreview = (token) => apiFetch(`/tests/import/${token}`);
export const uploadAnswerKey = (token, formData) => apiUpload(`/tests/import/${token}/answer-key`, formData);
export const approveImport = (token, data) =>
    apiFetch(`/tests/import/${token}/approve`, {
        method: 'POST',
        body: JSON.stringify(data),
    });
