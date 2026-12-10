// PassMed - Vezérlőpult logika
import {
    getToken, clearToken, getMe,
    getTests, getTestById, startAttempt, submitAttempt, abandonAttempt, getMyAttempts, logProctorEvent,
    getCategories, getTopics, createTopic,
    getTopicMaterials, uploadTopicMaterial, deleteTopicMaterial, getUploadUrl,
    getQuestions, answerTopicPractice, createCategory, createQuestion, createTest, deleteTest,
    createStudentPracticeTest,
    updateTest, updateTestQuestion, addQuestionToTest, removeQuestionFromTest,
    reportTestIssue, getOpenTestReports, resolveTestReport,
    getMyGroups, createGroup, deleteGroup, removeGroupMember, inviteToGroup,
    assignTestToGroup, unassignTestFromGroup, getGroupAttempts,
    getMyGroupInvitations, acceptGroupInvitation, joinGroupByCode,
    getFlashcards, createFlashcard, generateFlashcardsFromTopic,
    generateFlashcardsFromAttempt, reviewFlashcard, deleteFlashcard,
    generatePaperSheet, getPaperSheets, getPaperSheetById, uploadPaperSheetScan, gradePaperSheet,
    uploadTestFile, uploadScanTestFile, uploadAnswerKey, approveImport,
    getAdminTeachers, addAdminTeacher, deleteAdminTeacher,
} from './api.js';
import { openPrintableAnswerSheet, analyzeAnswerSheetImage } from './omr.js';

const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
const MAX_PROCTOR_VIOLATIONS = 3;

// --- ÁLLAPOT ---
let currentUser = null;
let currentTest = null;
let currentAttemptId = null;
let lastCompletedAttemptId = null;
let selectedAnswers = {};
let categoryList = [];
let topicList = [];
let availableTests = [];
let editingTest = null;
let attemptTimerInterval = null;
let attemptDeadline = null;
let remainingAttemptSeconds = null;
let attemptPaused = false;
let proctorViolations = 0;
let proctorAutoSubmitting = false;
let lastProctorEventAt = 0;
let reportRefreshInterval = null;

// Flashcards állapot
let flashcardDeck = [];
let flashcardIndex = 0;
let flashcardFlipped = false;

// Papír válaszlap & szűrő állapot
let activePaperSheetDetail = null;
let activeSection = 'tests';
let bankQuestionsCache = [];

function normalizeSearch(str) {
    return String(str || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
}

// --- ELEMEK ---
const alertBox = document.getElementById('alert');
const userNameEl = document.getElementById('userName');
const userRoleEl = document.getElementById('userRole');
const logoutBtn = document.getElementById('logoutBtn');
const testListEl = document.getElementById('testList');
const testView = document.getElementById('testView');
const testTitle = document.getElementById('testTitle');
const testDescription = document.getElementById('testDescription');
const questionsContainer = document.getElementById('questionsContainer');
const submitTestBtn = document.getElementById('submitTestBtn');
const abandonAttemptBtn = document.getElementById('abandonAttemptBtn');
const resultView = document.getElementById('resultView');
const resultScore = document.getElementById('resultScore');
const backToTestsBtn = document.getElementById('backToTestsBtn');
const attemptListEl = document.getElementById('attemptList');
const teacherPanel = document.getElementById('teacherPanel');

// --- SEGÉDFÜGGVÉNYEK ---
function showAlert(message, type = 'error') {
    alertBox.textContent = message;
    alertBox.className = `alert show alert-${type}`;
    setTimeout(() => { alertBox.className = 'alert'; }, 5000);
}

function hideAllViews() {
    testView.classList.add('hidden');
    resultView.classList.add('hidden');
    document.querySelectorAll('.app-section').forEach(section => {
        section.classList.add('hidden');
    });
}

function updateMenuBadge(id, count) {
    const el = document.getElementById(id);
    if (!el) return;
    if (count > 0) {
        el.textContent = String(count);
        el.classList.remove('hidden');
    } else {
        el.classList.add('hidden');
    }
}

function switchStudyTab(tabKey) {
    document.querySelectorAll('.study-subtab').forEach(btn => {
        btn.classList.toggle('is-active', btn.dataset.studyTab === tabKey);
    });
    document.querySelectorAll('.study-pane').forEach(pane => {
        pane.classList.toggle('hidden', pane.dataset.studyPane !== tabKey);
    });
}

function switchSection(sectionKey) {
    if (!currentUser) return;
    activeSection = sectionKey;

    const isTeacher = currentUser.role === 'TEACHER' || currentUser.role === 'ADMIN';
    const isAdmin = currentUser.role === 'ADMIN';
    const activeNav = document.getElementById(isTeacher ? 'teacherMenuNav' : 'studentMenuNav');
    if (activeNav) {
        activeNav.querySelectorAll('.menu-item').forEach(btn => {
            btn.classList.toggle('is-active', btn.dataset.section === sectionKey);
        });
    }

    testView.classList.add('hidden');
    resultView.classList.add('hidden');

    document.querySelectorAll('.app-section').forEach(section => {
        const matchesSection = section.dataset.section === sectionKey;
        const inTeacherPanel = Boolean(section.closest('#teacherPanel'));
        const isAdminOnly = section.id === 'adminTeachersPanel';
        const isStudentOnly = ['attemptsCard', 'studentStudyHub', 'paperSheetsPanel', 'studentGroupsPanel'].includes(section.id);

        let isAllowed = true;
        if (isAdminOnly) isAllowed = isAdmin;
        else if (inTeacherPanel) isAllowed = isTeacher;
        else if (isStudentOnly) isAllowed = !isTeacher;

        section.classList.toggle('hidden', !(matchesSection && isAllowed));
    });
}

function isStrictExamActive() {
    return Boolean(
        currentAttemptId
        && currentTest
        && currentTest.testType === 'EXAM'
        && currentTest.allowTabSwitch === false
        && !testView.classList.contains('hidden')
    );
}

function formatAttemptStatus(status) {
    switch (status) {
        case 'IN_PROGRESS': return 'Folyamatban';
        case 'COMPLETED': return 'Befejezve';
        case 'ABANDONED': return 'Megszakítva';
        default: return status;
    }
}

function formatPaperStatus(status) {
    switch (status) {
        case 'GENERATED': return 'Kinyomtatható';
        case 'SCANNED': return 'Beolvasva';
        case 'REVIEW_REQUIRED': return 'Ellenőrzés szükséges';
        case 'REVIEWED': return 'Ellenőrizve';
        case 'GRADED': return 'Kijavítva';
        default: return status;
    }
}

function formatProctorType(type) {
    switch (type) {
        case 'TAB_SWITCH': return 'Lapváltás';
        case 'WINDOW_BLUR': return 'Ablak elhagyása';
        case 'FULLSCREEN_EXIT': return 'Teljes képernyő elhagyása';
        case 'COPY_PASTE': return 'Másolás/beillesztés';
        default: return type;
    }
}

// --- BEJELENTKEZÉS ELLENŐRZÉS ---
if (!getToken()) {
    window.location.href = '/index.html';
}

// --- FELHASZNÁLÓ BETÖLTÉSE ---
async function loadUser() {
    try {
        const data = await getMe();
        currentUser = data.user;
        userNameEl.textContent = currentUser.name;
        userRoleEl.textContent = currentUser.role;

        const isTeacher = currentUser.role === 'TEACHER' || currentUser.role === 'ADMIN';
        const isAdmin = currentUser.role === 'ADMIN';
        document.getElementById('sidebarRoleTitle').textContent = isAdmin
            ? 'Admin vezérlőpult'
            : (isTeacher ? 'Tanári vezérlőpult' : 'Diák vezérlőpult');
        document.getElementById('teacherMenuNav').classList.toggle('hidden', !isTeacher);
        document.getElementById('studentMenuNav').classList.toggle('hidden', isTeacher);
        document.getElementById('quickCreateTestNavBtn').classList.toggle('hidden', !isTeacher);
        document.getElementById('adminTeachersNavBtn').classList.toggle('hidden', !isAdmin);

        if (isTeacher) {
            teacherPanel.classList.remove('hidden');
            switchSection(isAdmin ? 'admin-teachers' : 'tests');
            if (document.getElementById('optionsContainer').children.length === 0) {
                for (let i = 0; i < 4; i++) addOption();
            }
            await loadCategories();
            await loadTestReports();
            await loadTests();
            await loadGroups();
            if (isAdmin) await loadAdminTeachers();
            if (reportRefreshInterval === null) {
                reportRefreshInterval = setInterval(loadTestReports, 60000);
            }
        } else if (currentUser.role === 'STUDENT') {
            switchSection('tests');
            switchStudyTab('custom-test');
            await loadCategories();
            await Promise.all([
                loadTests(),
                loadAttempts(),
                loadStudentGroups(),
                loadGroupInvitations(),
                loadFlashcards(),
                loadPaperSheets(),
            ]);
        }
    } catch (error) {
        showAlert(error.message);
        clearToken();
        window.location.href = '/index.html';
    }
}

// --- CSOPORTOK (TANÁR) ---
async function loadGroups() {
    const container = document.getElementById('teacherGroupsList');
    container.replaceChildren();
    try {
        const data = await getMyGroups();
        updateMenuBadge('navGroupsBadge', data.groups.length);
        if (data.groups.length === 0) {
            container.textContent = 'Még nincs csoport.';
            return;
        }
        data.groups.forEach(group => {
            const card = document.createElement('article');
            card.className = 'question-block';
            const heading = document.createElement('h4');
            heading.textContent = `${group.name} (${(group.members || []).length} tag)`;

            const deleteButton = document.createElement('button');
            deleteButton.type = 'button';
            deleteButton.className = 'btn btn-sm btn-danger group-delete-button';
            deleteButton.textContent = 'Csoport törlése';
            deleteButton.addEventListener('click', async () => {
                const confirmed = window.confirm(
                    `Biztosan törlöd a(z) "${group.name}" csoportot? A csoporttagságok, meghívók és teszt-hozzárendelések is törlődnek.`,
                );
                if (!confirmed) return;

                deleteButton.disabled = true;
                try {
                    const result = await deleteGroup(group.id);
                    showAlert(result.message, 'success');
                    await loadGroups();
                } catch (error) {
                    showAlert(error.message);
                    deleteButton.disabled = false;
                }
            });

            const codeRow = document.createElement('div');
            codeRow.className = 'group-code-row';
            const codeLabel = document.createElement('span');
            codeLabel.textContent = 'Csoportkód:';
            const code = document.createElement('code');
            code.className = 'group-code';
            code.textContent = group.joinCode;
            const copyButton = document.createElement('button');
            copyButton.type = 'button';
            copyButton.className = 'btn btn-sm btn-secondary';
            copyButton.textContent = 'Kód másolása';
            copyButton.addEventListener('click', async () => {
                try {
                    await navigator.clipboard.writeText(group.joinCode);
                    showAlert('A csoportkód a vágólapra másolva.', 'success');
                } catch (error) {
                    showAlert('A csoportkód másolása nem sikerült. Kód: ' + group.joinCode);
                }
            });
            codeRow.append(codeLabel, code, copyButton);

            // Tagok listája
            const membersSection = document.createElement('div');
            const membersTitle = document.createElement('strong');
            membersTitle.textContent = 'Csoporttagok:';
            const memberChips = document.createElement('div');
            memberChips.className = 'group-chip-list';
            if ((group.members || []).length === 0) {
                const empty = document.createElement('span');
                empty.className = 'editor-hint';
                empty.textContent = 'Még nincs csatlakozott diák.';
                memberChips.appendChild(empty);
            } else {
                group.members.forEach(member => {
                    const chip = document.createElement('span');
                    chip.className = 'group-chip';
                    chip.textContent = `${member.name} (${member.email})`;
                    const removeBtn = document.createElement('button');
                    removeBtn.type = 'button';
                    removeBtn.title = 'Eltávolítás a csoportból';
                    removeBtn.textContent = '×';
                    removeBtn.addEventListener('click', async () => {
                        if (!window.confirm(`Eltávolítod ${member.name} diákot a csoportból?`)) return;
                        try {
                            await removeGroupMember(group.id, member.id);
                            showAlert('Diák eltávolítva.', 'success');
                            await loadGroups();
                        } catch (error) {
                            showAlert(error.message);
                        }
                    });
                    chip.appendChild(removeBtn);
                    memberChips.appendChild(chip);
                });
            }
            membersSection.append(membersTitle, memberChips);

            // Függő meghívók
            const pendingSection = document.createElement('div');
            if ((group.pendingInvitations || []).length > 0) {
                const pTitle = document.createElement('small');
                pTitle.className = 'editor-hint';
                pTitle.textContent = `Függő meghívók: ${group.pendingInvitations.map(i => i.email).join(', ')}`;
                pendingSection.appendChild(pTitle);
            }

            // Megosztott tesztek listája
            const sharedSection = document.createElement('div');
            const sharedTitle = document.createElement('strong');
            sharedTitle.textContent = 'Megosztott tesztek:';
            const sharedChips = document.createElement('div');
            sharedChips.className = 'group-chip-list';
            if ((group.assignedTests || []).length === 0) {
                const empty = document.createElement('span');
                empty.className = 'editor-hint';
                empty.textContent = 'Még nincs megosztott teszt.';
                sharedChips.appendChild(empty);
            } else {
                group.assignedTests.forEach(t => {
                    const chip = document.createElement('span');
                    chip.className = 'group-chip';
                    chip.textContent = `${t.title} (${t.testType === 'EXAM' ? 'Vizsga' : 'Próba'})`;
                    const removeBtn = document.createElement('button');
                    removeBtn.type = 'button';
                    removeBtn.title = 'Megosztás visszavonása';
                    removeBtn.textContent = '×';
                    removeBtn.addEventListener('click', async () => {
                        try {
                            await unassignTestFromGroup(group.id, t.testId);
                            showAlert('Megosztás visszavonva.', 'success');
                            await loadGroups();
                        } catch (error) {
                            showAlert(error.message);
                        }
                    });
                    chip.appendChild(removeBtn);
                    sharedChips.appendChild(chip);
                });
            }
            sharedSection.append(sharedTitle, sharedChips);

            const inviteRow = document.createElement('div');
            inviteRow.className = 'form-row';
            const email = document.createElement('input');
            email.type = 'email';
            email.placeholder = 'Diák e-mail-címe';
            email.setAttribute('aria-label', `Diák e-mail-címe a(z) ${group.name} csoport meghívásához`);
            const inviteButton = document.createElement('button');
            inviteButton.type = 'button';
            inviteButton.className = 'btn btn-sm btn-secondary';
            inviteButton.textContent = 'Meghívás';
            inviteButton.addEventListener('click', async () => {
                try {
                    const result = await inviteToGroup(group.id, email.value);
                    showAlert(result.message, 'success');
                    email.value = '';
                    await loadGroups();
                } catch (error) {
                    showAlert(error.message);
                }
            });
            inviteRow.append(email, inviteButton);

            const assignRow = document.createElement('div');
            assignRow.className = 'form-row';
            const testSelect = document.createElement('select');
            testSelect.add(new Option('Megosztandó teszt kiválasztása...', ''));
            availableTests.filter(test => currentUser.role === 'ADMIN' || test.teacherId === currentUser.id)
                .forEach(test => testSelect.add(new Option(test.title, String(test.id))));
            const assignButton = document.createElement('button');
            assignButton.type = 'button';
            assignButton.className = 'btn btn-sm btn-primary';
            assignButton.textContent = 'Teszt megosztása';
            assignButton.addEventListener('click', async () => {
                if (!testSelect.value) {
                    showAlert('Válassz tesztet a megosztáshoz.');
                    return;
                }
                try {
                    const result = await assignTestToGroup(group.id, Number(testSelect.value));
                    showAlert(result.message, 'success');
                    await loadGroups();
                } catch (error) {
                    showAlert(error.message);
                }
            });
            assignRow.append(testSelect, assignButton);

            const attemptsButton = document.createElement('button');
            attemptsButton.type = 'button';
            attemptsButton.className = 'btn btn-sm btn-secondary';
            attemptsButton.textContent = 'Csoportkitöltések megtekintése';
            const attemptsContainer = document.createElement('div');
            attemptsButton.addEventListener('click', async () => {
                attemptsContainer.textContent = 'Betöltés...';
                try {
                    const result = await getGroupAttempts(group.id);
                    renderGroupAttempts(attemptsContainer, result.attempts);
                } catch (error) {
                    attemptsContainer.textContent = error.message;
                }
            });
            card.append(
                heading,
                deleteButton,
                codeRow,
                membersSection,
                pendingSection,
                sharedSection,
                inviteRow,
                assignRow,
                attemptsButton,
                attemptsContainer,
            );
            container.appendChild(card);
        });
    } catch (error) {
        container.textContent = error.message;
        showAlert(error.message);
    }
}

async function loadStudentGroups() {
    const container = document.getElementById('studentGroupsList');
    container.replaceChildren();
    try {
        const data = await getMyGroups();
        updateMenuBadge('navGroupsBadge', data.groups.length);
        if (data.groups.length === 0) {
            container.textContent = 'Még nem csatlakoztál csoporthoz.';
            return;
        }
        data.groups.forEach(group => {
            const item = document.createElement('p');
            item.className = 'student-group-item';
            item.textContent = group.teacherName
                ? `${group.name} · Tanár: ${group.teacherName}`
                : group.name;
            container.appendChild(item);
        });
    } catch (error) {
        container.textContent = error.message;
    }
}

function renderGroupAttempts(container, attempts) {
    container.replaceChildren();
    if (attempts.length === 0) {
        container.textContent = 'Még nincs megosztott teszten végzett kitöltés.';
        return;
    }
    attempts.forEach(attempt => {
        const card = document.createElement('article');
        card.className = 'question-block';
        const heading = document.createElement('h4');
        heading.textContent = `${attempt.studentName} · ${attempt.testTitle}`;

        const events = attempt.proctorEvents || [];
        if (events.length > 0) {
            const alertBadge = document.createElement('span');
            alertBadge.className = 'proctor-alert-badge';
            alertBadge.textContent = `${events.length} felügyeleti riasztás`;
            heading.appendChild(alertBadge);
        }

        const score = document.createElement('p');
        const scoreText = attempt.totalScore != null ? `${attempt.totalScore}/${attempt.maxScore || '?'} pont` : '—';
        score.textContent = `${formatAttemptStatus(attempt.status)} · ${attempt.mode === 'PAPER' ? 'Papír' : 'Online'} · ${scoreText}`;
        card.append(heading, score);

        if (events.length > 0) {
            const proctorBox = document.createElement('p');
            proctorBox.className = 'alert-error';
            proctorBox.style.padding = '8px 10px';
            proctorBox.style.borderRadius = '8px';
            proctorBox.style.margin = '8px 0';
            proctorBox.textContent = 'Felügyeleti események: ' + events.map(e =>
                `${formatProctorType(e.eventType)} (${new Date(e.occurredAt).toLocaleTimeString('hu-HU')})`
            ).join(', ');
            card.appendChild(proctorBox);
        }

        (attempt.answers || []).forEach(answer => {
            const detail = document.createElement('p');
            detail.style.fontSize = '13px';
            detail.style.marginTop = '4px';
            const selected = answer.selectedOptions.map(option => option.optionText).join(', ') || 'Nem válaszolt';
            const correct = answer.correctOptions.map(option => option.optionText).join(', ');
            const mark = answer.isCorrect ? '✓' : '✗';
            detail.textContent = `${mark} ${answer.questionText} — diák válasza: ${selected}; helyes: ${correct}`;
            card.appendChild(detail);
        });
        container.appendChild(card);
    });
}

async function loadGroupInvitations() {
    const container = document.getElementById('studentInvitationsList');
    container.replaceChildren();
    try {
        const data = await getMyGroupInvitations();
        updateMenuBadge('navInvitesBadge', data.invitations.length);
        if (data.invitations.length === 0) {
            container.textContent = 'Nincs függő csoportmeghívód.';
            return;
        }
        data.invitations.forEach(invitation => {
            const row = document.createElement('div');
            row.className = 'form-row';
            const label = document.createElement('span');
            label.textContent = invitation.groupName;
            const acceptButton = document.createElement('button');
            acceptButton.type = 'button';
            acceptButton.className = 'btn btn-sm btn-primary';
            acceptButton.textContent = 'Meghívó elfogadása';
            acceptButton.addEventListener('click', async () => {
                try {
                    const result = await acceptGroupInvitation(invitation.id);
                    showAlert(result.message, 'success');
                    await Promise.all([loadGroupInvitations(), loadStudentGroups(), loadTests()]);
                } catch (error) {
                    showAlert(error.message);
                }
            });
            row.append(label, acceptButton);
            container.appendChild(row);
        });
    } catch (error) {
        container.textContent = error.message;
    }
}

async function loadTopicMaterials(topicId, targetContainerId = 'topicMaterialsList', allowDelete = false) {
    const container = document.getElementById(targetContainerId);
    if (!container) return;
    container.replaceChildren();
    if (!topicId) return;
    try {
        const data = await getTopicMaterials(topicId);
        if (data.materials.length === 0) {
            container.textContent = 'Ehhez a témakörhöz még nincs feltöltött tananyag.';
            return;
        }
        data.materials.forEach(material => {
            const row = document.createElement('div');
            row.className = 'form-row';
            row.style.alignItems = 'center';
            const link = document.createElement('a');
            link.href = getUploadUrl(material.fileUrl);
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.textContent = `${material.title} (${material.fileType})`;
            row.appendChild(link);
            if (material.teacherName) {
                const meta = document.createElement('span');
                meta.className = 'editor-hint';
                meta.style.margin = '0';
                meta.textContent = `· ${material.teacherName}`;
                row.appendChild(meta);
            }
            if (allowDelete) {
                const delBtn = document.createElement('button');
                delBtn.type = 'button';
                delBtn.className = 'btn btn-sm btn-danger';
                delBtn.textContent = 'Törlés';
                delBtn.addEventListener('click', async () => {
                    if (!window.confirm(`Törlöd a(z) "${material.title}" tananyagot?`)) return;
                    try {
                        await deleteTopicMaterial(material.id);
                        showAlert('Tananyag törölve.', 'success');
                        await loadTopicMaterials(topicId, targetContainerId, true);
                    } catch (error) {
                        showAlert(error.message);
                    }
                });
                row.appendChild(delBtn);
            }
            container.appendChild(row);
        });
    } catch (error) {
        container.textContent = error.message;
    }
}

// --- TESZTEK BETÖLTÉSE ---
async function loadTests() {
    try {
        const data = await getTests();
        availableTests = data.tests;
        testListEl.replaceChildren();

        if (data.tests.length === 0) {
            const empty = document.createElement('li');
            empty.textContent = 'Nincs elérhető teszt.';
            testListEl.appendChild(empty);
        }

        const isTeacherOrAdmin = currentUser && (currentUser.role === 'TEACHER' || currentUser.role === 'ADMIN');

        data.tests.forEach(test => {
            const li = document.createElement('li');
            li.className = 'test-item';

            const info = document.createElement('div');
            info.className = 'test-info';
            const title = document.createElement('h4');
            title.textContent = test.title;
            const description = document.createElement('p');
            const testDetails = [
                test.description || 'Nincs leírás',
                test.testType === 'EXAM' ? 'Éles vizsga' : 'Próba',
                test.timeLimitMinutes ? `${test.timeLimitMinutes} perc` : null,
                test.allowBreak ? 'Szünet engedélyezett' : null,
                test.studentOwnerId ? 'Privát gyakorlás' : null,
            ].filter(Boolean);
            description.textContent = testDetails.join(' · ');
            info.append(title, description);

            const actions = document.createElement('div');
            actions.className = 'test-actions';

            if (isTeacherOrAdmin) {
                if (currentUser.role === 'ADMIN' || test.teacherId === currentUser.id) {
                    const editBtn = document.createElement('button');
                    editBtn.type = 'button';
                    editBtn.className = 'btn btn-sm btn-primary';
                    editBtn.textContent = 'Szerkesztés';
                    editBtn.addEventListener('click', () => {
                        document.getElementById('editTestSelect').value = String(test.id);
                        switchSection('edit-test');
                        loadTestForEditing(test.id);
                    });

                    const delBtn = document.createElement('button');
                    delBtn.type = 'button';
                    delBtn.className = 'btn btn-sm btn-danger';
                    delBtn.textContent = 'Törlés';
                    delBtn.addEventListener('click', async () => {
                        if (!window.confirm(`Biztosan törlöd a(z) "${test.title}" tesztet?`)) return;
                        try {
                            await deleteTest(test.id);
                            showAlert('Teszt törölve!', 'success');
                            if (editingTest?.id === test.id) {
                                editingTest = null;
                                document.getElementById('testEditor').classList.add('hidden');
                            }
                            await loadTests();
                            await loadGroups();
                        } catch (error) {
                            showAlert(error.message);
                        }
                    });
                    actions.append(editBtn, delBtn);
                }
            } else {
                const startBtn = document.createElement('button');
                startBtn.type = 'button';
                startBtn.className = 'btn btn-sm btn-primary';
                startBtn.textContent = 'Online kitöltés';
                startBtn.addEventListener('click', () => openTest(test.id));

                const paperBtn = document.createElement('button');
                paperBtn.type = 'button';
                paperBtn.className = 'btn btn-sm btn-secondary';
                paperBtn.textContent = 'Kitöltés papíron';
                paperBtn.addEventListener('click', () => handleGeneratePaperSheet(test.id));

                actions.append(startBtn, paperBtn);
            }

            li.append(info, actions);
            testListEl.appendChild(li);
        });

        const editSelect = document.getElementById('editTestSelect');
        if (editSelect) {
            editSelect.replaceChildren();
            const editableTests = data.tests.filter(test =>
                currentUser && (currentUser.role === 'ADMIN' || test.teacherId === currentUser.id)
            );
            editSelect.add(new Option(
                editableTests.length === 0 ? 'Nincs saját szerkeszthető teszt' : 'Teszt kiválasztása...',
                '',
            ));
            editableTests.forEach(test => {
                editSelect.add(new Option(test.title, String(test.id)));
            });
            if (editingTest) editSelect.value = String(editingTest.id);
        }
    } catch (error) {
        showAlert(error.message);
    }
}

async function loadTestReports() {
    const list = document.getElementById('testReportsList');
    const count = document.getElementById('testReportCount');
    try {
        const data = await getOpenTestReports();
        count.textContent = `(${data.reports.length})`;
        updateMenuBadge('navReportsBadge', data.reports.length);
        list.replaceChildren();
        if (data.reports.length === 0) {
            const empty = document.createElement('p');
            empty.className = 'editor-hint';
            empty.textContent = 'Nincs új hibajelzés.';
            list.appendChild(empty);
            return;
        }

        data.reports.forEach(report => {
            const card = document.createElement('div');
            card.className = 'question-block';
            const heading = document.createElement('h4');
            heading.textContent = report.testTitle;
            const details = document.createElement('p');
            details.textContent = report.questionText
                ? `Érintett kérdés: ${report.questionText}`
                : 'A teljes tesztet érinti.';
            const message = document.createElement('p');
            message.textContent = report.message;
            const reporter = document.createElement('p');
            reporter.className = 'editor-hint';
            reporter.textContent = `${report.reporterName || 'Ismeretlen diák'} · ${new Date(report.createdAt).toLocaleString('hu-HU')}`;
            const actions = document.createElement('div');
            actions.className = 'test-actions';
            const editButton = document.createElement('button');
            editButton.type = 'button';
            editButton.className = 'btn btn-sm btn-secondary';
            editButton.textContent = 'Teszt javítása';
            editButton.addEventListener('click', async () => {
                document.getElementById('editTestSelect').value = String(report.testId);
                switchSection('edit-test');
                await loadTestForEditing(report.testId);
            });
            const resolveButton = document.createElement('button');
            resolveButton.type = 'button';
            resolveButton.className = 'btn btn-sm btn-primary';
            resolveButton.textContent = 'Lezárás';
            resolveButton.addEventListener('click', async () => {
                try {
                    await resolveTestReport(report.id);
                    await loadTestReports();
                } catch (error) {
                    showAlert(error.message);
                }
            });
            actions.append(editButton, resolveButton);
            card.append(heading, details, message, reporter, actions);
            list.appendChild(card);
        });
    } catch (error) {
        count.textContent = '';
        list.textContent = error.message;
        showAlert(error.message);
    }
}

// --- TESZT MEGNYITÁSA (STUDENT) ---
async function openTest(testId) {
    try {
        stopAttemptTimer();
        const data = await getTestById(testId);
        currentTest = data.test;

        const attemptData = await startAttempt(testId);
        currentAttemptId = attemptData.attempt.id;
        if (attemptData.resumed) {
            showAlert('A korábban megkezdett kitöltést folytatod.', 'success');
        }

        hideAllViews();
        testView.classList.remove('hidden');

        testTitle.textContent = currentTest.title;
        testDescription.textContent = [
            currentTest.description || '',
            currentTest.testType === 'EXAM' && currentTest.allowTabSwitch === false
                ? 'Éles vizsgamód: oldalváltás tiltva, minden elhagyást naplóz a rendszer.'
                : 'Gyakorló mód: beadás után részletes magyarázatot kapsz.',
        ].filter(Boolean).join(' · ');

        proctorViolations = 0;
        proctorAutoSubmitting = false;
        lastProctorEventAt = 0;
        const proctorBanner = document.getElementById('examProctorBanner');
        const isStrict = currentTest.testType === 'EXAM' && currentTest.allowTabSwitch === false;
        proctorBanner.classList.toggle('hidden', !isStrict);
        updateProctorBanner();

        // Saját privát gyakorló teszthez nem küldhető hibajelzés (nincs tanár)
        const reportForm = document.getElementById('testReportForm');
        const canReport = currentUser.role === 'STUDENT' && currentTest.studentOwnerId !== currentUser.id;
        reportForm.classList.toggle('hidden', !canReport);
        const reportQuestionSelect = document.getElementById('reportQuestionSelect');
        reportQuestionSelect.replaceChildren(new Option('A teljes teszt', ''));
        currentTest.questions.forEach((question, index) => {
            reportQuestionSelect.add(new Option(`Kérdés ${index + 1}`, String(question.id)));
        });
        document.getElementById('reportMessage').value = '';

        abandonAttemptBtn.classList.toggle('hidden', currentTest.testType === 'EXAM');
        initializeAttemptControls();

        questionsContainer.replaceChildren();
        selectedAnswers = {};

        currentTest.questions.forEach((q, qIndex) => {
            const block = document.createElement('div');
            block.className = 'question-block';

            const qTitle = document.createElement('h4');
            qTitle.textContent = `${qIndex + 1}. ${q.questionText}`;
            block.appendChild(qTitle);

            const list = document.createElement('ul');
            list.className = 'option-list';

            q.options.forEach(opt => {
                const li = document.createElement('li');
                const label = document.createElement('label');

                const input = document.createElement('input');
                input.type = q.answerType === 'MULTIPLE' ? 'checkbox' : 'radio';
                input.name = `question_${q.id}`;
                input.value = opt.id;

                input.addEventListener('change', () => {
                    if (q.answerType === 'MULTIPLE') {
                        if (!selectedAnswers[q.id]) selectedAnswers[q.id] = [];
                        if (input.checked) {
                            if (!selectedAnswers[q.id].includes(Number(opt.id))) {
                                selectedAnswers[q.id].push(Number(opt.id));
                            }
                        } else {
                            selectedAnswers[q.id] = selectedAnswers[q.id].filter(id => id !== Number(opt.id));
                        }
                    } else {
                        selectedAnswers[q.id] = [Number(opt.id)];
                    }
                });

                label.appendChild(input);
                label.appendChild(document.createTextNode(opt.optionText));
                li.appendChild(label);
                list.appendChild(li);
            });

            block.appendChild(list);
            questionsContainer.appendChild(block);
        });

        // Éles vizsgában megpróbáljuk aktiválni a teljes képernyőt
        if (isStrict && document.documentElement.requestFullscreen) {
            document.documentElement.requestFullscreen().catch(() => { /* felhasználói interakció hiányában gomb segít */ });
        }
        testView.scrollIntoView({ behavior: 'smooth' });
    } catch (error) {
        showAlert(error.message);
    }
}

function updateProctorBanner() {
    const el = document.getElementById('proctorViolationCount');
    if (el) {
        el.textContent = `Figyelmeztetések: ${proctorViolations}/${MAX_PROCTOR_VIOLATIONS}`;
    }
}

function recordProctorViolation(eventType, countTowardLimit = true) {
    if (!isStrictExamActive() || proctorAutoSubmitting) return;
    const now = Date.now();
    // 1.5s debounce hogy visibilitychange + blur ne duplázza ugyanazt az elhagyást
    if (now - lastProctorEventAt < 1500 && (eventType === 'WINDOW_BLUR' || eventType === 'TAB_SWITCH')) {
        return;
    }
    lastProctorEventAt = now;

    if (countTowardLimit) {
        proctorViolations++;
        updateProctorBanner();
    }

    logProctorEvent(currentAttemptId, eventType, {
        violationNumber: proctorViolations,
        timestamp: new Date().toISOString(),
    }).catch(() => {});

    if (countTowardLimit && proctorViolations >= MAX_PROCTOR_VIOLATIONS) {
        proctorAutoSubmitting = true;
        showAlert('Többszöri oldalelhagyás miatt a vizsga automatikusan beadásra kerül!', 'error');
        attemptPaused = false;
        submitTest();
    } else {
        showAlert(
            `Figyelem! Vizsga közben tiltott művelet (${formatProctorType(eventType)})! (${proctorViolations}/${MAX_PROCTOR_VIOLATIONS})`,
            'error',
        );
    }
}

document.addEventListener('visibilitychange', () => {
    if (document.hidden && isStrictExamActive()) {
        recordProctorViolation('TAB_SWITCH', true);
    }
});

window.addEventListener('blur', () => {
    if (isStrictExamActive()) {
        recordProctorViolation('WINDOW_BLUR', true);
    }
});

document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && isStrictExamActive()) {
        recordProctorViolation('FULLSCREEN_EXIT', false);
    }
});

['copy', 'cut', 'paste', 'contextmenu'].forEach(evtName => {
    document.addEventListener(evtName, event => {
        if (isStrictExamActive()) {
            event.preventDefault();
            if (evtName !== 'contextmenu') {
                recordProctorViolation('COPY_PASTE', false);
            }
        }
    });
});

function stopAttemptTimer() {
    if (attemptTimerInterval) {
        clearInterval(attemptTimerInterval);
        attemptTimerInterval = null;
    }
    attemptDeadline = null;
    remainingAttemptSeconds = null;
    attemptPaused = false;
}

function formatTime(seconds) {
    const minutes = Math.floor(seconds / 60);
    const remainder = seconds % 60;
    return `${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`;
}

function updateAttemptTimer() {
    if (attemptDeadline === null) return;
    remainingAttemptSeconds = Math.max(0, Math.ceil((attemptDeadline - Date.now()) / 1000));
    document.getElementById('attemptTimer').textContent = `Hátralévő idő: ${formatTime(remainingAttemptSeconds)}`;
    if (remainingAttemptSeconds === 0) {
        clearInterval(attemptTimerInterval);
        attemptTimerInterval = null;
        submitTest();
    }
}

function startAttemptTimer() {
    attemptDeadline = Date.now() + remainingAttemptSeconds * 1000;
    updateAttemptTimer();
    if (remainingAttemptSeconds > 0) {
        attemptTimerInterval = setInterval(updateAttemptTimer, 250);
    }
}

function initializeAttemptControls() {
    const controls = document.getElementById('attemptControls');
    const pauseButton = document.getElementById('pauseTestBtn');
    const timer = document.getElementById('attemptTimer');
    const hasTimer = Number.isInteger(currentTest.timeLimitMinutes) && currentTest.timeLimitMinutes > 0;
    const canPause = currentTest.allowBreak === true;

    controls.classList.toggle('hidden', !hasTimer && !canPause);
    pauseButton.classList.toggle('hidden', !canPause);
    pauseButton.textContent = 'Szünet';
    document.getElementById('submitTestBtn').disabled = false;
    document.querySelectorAll('#questionsContainer input').forEach(input => { input.disabled = false; });

    if (hasTimer) {
        remainingAttemptSeconds = currentTest.timeLimitMinutes * 60;
        timer.classList.remove('hidden');
        startAttemptTimer();
    } else {
        timer.textContent = '';
        timer.classList.add('hidden');
    }
}

function toggleAttemptPause() {
    if (!currentAttemptId || currentTest.allowBreak !== true) return;
    const pauseButton = document.getElementById('pauseTestBtn');
    const isPausedNow = !attemptPaused;

    if (isPausedNow && attemptDeadline !== null) {
        remainingAttemptSeconds = Math.max(0, Math.ceil((attemptDeadline - Date.now()) / 1000));
        clearInterval(attemptTimerInterval);
        attemptTimerInterval = null;
        attemptDeadline = null;
    } else if (!isPausedNow && remainingAttemptSeconds !== null) {
        startAttemptTimer();
    }

    attemptPaused = isPausedNow;
    pauseButton.textContent = attemptPaused ? 'Folytatás' : 'Szünet';
    document.querySelectorAll('#questionsContainer input').forEach(input => { input.disabled = attemptPaused; });
    document.getElementById('submitTestBtn').disabled = attemptPaused;
}

// --- TESZT BEADÁSA ---
async function submitTest() {
    if (!currentAttemptId || attemptPaused) return;

    const attemptIdToSubmit = currentAttemptId;
    const answers = Object.entries(selectedAnswers).map(([questionId, optionIds]) => ({
        questionId: Number(questionId),
        optionIds,
    }));

    try {
        const data = await submitAttempt(attemptIdToSubmit, answers);

        stopAttemptTimer();
        currentAttemptId = null;
        lastCompletedAttemptId = attemptIdToSubmit;
        if (document.fullscreenElement && document.exitFullscreen) {
            document.exitFullscreen().catch(() => {});
        }

        showResultScreen({
            totalScore: data.totalScore,
            maxScore: data.maxScore,
            feedback: data.feedback,
            attemptId: attemptIdToSubmit,
        });

        await loadAttempts();
    } catch (error) {
        if (remainingAttemptSeconds === 0) {
            document.getElementById('submitTestBtn').disabled = false;
        }
        showAlert(error.message);
    }
}

function showResultScreen({ totalScore, maxScore, feedback, attemptId }) {
    hideAllViews();
    resultView.classList.remove('hidden');
    resultScore.textContent = `${totalScore}/${maxScore}`;

    const fcBtn = document.getElementById('makeFlashcardsFromAttemptBtn');
    const hasWrong = Array.isArray(feedback) ? feedback.some(f => !f.isCorrect) : totalScore < maxScore;
    fcBtn.classList.toggle('hidden', !attemptId || !hasWrong || currentUser?.role !== 'STUDENT');
    lastCompletedAttemptId = attemptId || null;

    const feedbackContainer = document.getElementById('attemptFeedback');
    feedbackContainer.replaceChildren();
    if (Array.isArray(feedback)) {
        feedback.forEach(item => {
            const card = document.createElement('article');
            card.className = 'question-block';
            const heading = document.createElement('h4');
            heading.textContent = `${item.isCorrect ? '✓ Helyes' : '✗ Helytelen'}: ${item.questionText}`;
            heading.style.color = item.isCorrect ? '#1f6f54' : '#b83232';

            const answerSummary = document.createElement('p');
            const selectedText = (item.selectedOptions || []).join(', ') || 'Nem válaszoltál';
            const correctText = (item.correctOptions || []).join(', ');
            answerSummary.textContent = `Válaszod: ${selectedText} · Helyes válasz(ok): ${correctText}`;

            card.append(heading, answerSummary);

            if (item.explanation) {
                const exp = document.createElement('p');
                exp.style.marginTop = '8px';
                exp.style.padding = '8px 10px';
                exp.style.borderRadius = '8px';
                exp.style.background = '#f5f7ff';
                exp.textContent = `Magyarázat: ${item.explanation}`;
                card.appendChild(exp);
            }
            feedbackContainer.appendChild(card);
        });
    }
    resultView.scrollIntoView({ behavior: 'smooth' });
}

// --- KITÖLTÉSEK BETÖLTÉSE (STUDENT) ---
async function loadAttempts() {
    if (!currentUser || currentUser.role !== 'STUDENT') return;
    try {
        const data = await getMyAttempts();
        attemptListEl.replaceChildren();

        if (data.attempts.length === 0) {
            const empty = document.createElement('li');
            empty.textContent = 'Még nincs kitöltésed.';
            attemptListEl.appendChild(empty);
            return;
        }

        data.attempts.forEach(att => {
            const li = document.createElement('li');
            li.className = 'attempt-item';

            const info = document.createElement('div');
            info.className = 'attempt-info';
            const title = document.createElement('h4');
            title.textContent = att.testTitle;
            const meta = document.createElement('p');
            const modeLabel = att.mode === 'PAPER' ? 'Papíralapú' : 'Online';
            const privacyLabel = att.isPrivate ? 'Privát' : 'Csoportos';
            meta.textContent = `${new Date(att.startedAt).toLocaleString('hu-HU')} · ${modeLabel} · ${privacyLabel}`;
            info.append(title, meta);

            const rightBox = document.createElement('div');
            rightBox.className = 'test-actions';

            const badge = document.createElement('span');
            badge.className = `status-badge status-${att.status}`;
            if (att.status === 'COMPLETED') {
                const scoreText = att.maxScore ? `${att.totalScore ?? 0}/${att.maxScore} pont` : `${att.totalScore ?? 0} pont`;
                badge.textContent = `Befejezve (${scoreText})`;
            } else {
                badge.textContent = formatAttemptStatus(att.status);
            }
            rightBox.appendChild(badge);

            if (att.status === 'IN_PROGRESS' && att.mode === 'ONLINE') {
                const resumeBtn = document.createElement('button');
                resumeBtn.type = 'button';
                resumeBtn.className = 'btn btn-sm btn-primary';
                resumeBtn.textContent = 'Folytatás';
                resumeBtn.addEventListener('click', () => openTest(att.testId));
                rightBox.appendChild(resumeBtn);

                if (att.testType !== 'EXAM') {
                    const cancelBtn = document.createElement('button');
                    cancelBtn.type = 'button';
                    cancelBtn.className = 'btn btn-sm btn-danger';
                    cancelBtn.textContent = 'Megszakítás';
                    cancelBtn.addEventListener('click', async () => {
                        try {
                            await abandonAttempt(att.id);
                            showAlert('Kitöltés megszakítva.', 'success');
                            await loadAttempts();
                        } catch (error) {
                            showAlert(error.message);
                        }
                    });
                    rightBox.appendChild(cancelBtn);
                }
            }

            li.append(info, rightBox);
            attemptListEl.appendChild(li);
        });
    } catch (error) {
        showAlert(error.message);
    }
}

// --- TANULÓKÁRTYÁK (FLASHCARDS - STUDENT) ---
async function loadFlashcards() {
    if (!currentUser || currentUser.role !== 'STUDENT') return;
    const stage = document.getElementById('flashcardStage');
    const stats = document.getElementById('flashcardsStats');
    const dueOnly = document.getElementById('flashcardsDueOnly').checked;
    const topicId = document.getElementById('flashcardTopicSelect').value;

    try {
        const data = await getFlashcards({ dueOnly, topicId });
        flashcardDeck = data.flashcards;
        flashcardIndex = 0;
        flashcardFlipped = false;
        updateMenuBadge('navDueCardsBadge', data.dueCount);

        const masteredCount = Math.max(0, data.totalCount - data.dueCount);
        stats.replaceChildren();
        const pills = [
            { text: `Összesen: ${data.totalCount}`, cls: '' },
            { text: `Esedékes: ${data.dueCount}`, cls: data.dueCount > 0 ? 'is-due' : '' },
            { text: `Megtanult: ${masteredCount}`, cls: 'is-mastered' },
        ];
        pills.forEach(p => {
            const span = document.createElement('span');
            span.className = `fc-stat-pill${p.cls ? ` ${p.cls}` : ''}`;
            span.textContent = p.text;
            stats.appendChild(span);
        });

        renderCurrentFlashcard();
    } catch (error) {
        stage.textContent = error.message;
    }
}

function updateFlashcardProgress() {
    const wrap = document.getElementById('flashcardsProgressWrap');
    const fill = document.getElementById('flashcardsProgressFill');
    const label = document.getElementById('flashcardsProgressLabel');
    if (flashcardDeck.length === 0) {
        wrap.classList.add('hidden');
        return;
    }
    wrap.classList.remove('hidden');
    const pct = Math.round(((flashcardIndex + 1) / flashcardDeck.length) * 100);
    fill.style.width = `${pct}%`;
    label.textContent = `${flashcardIndex + 1} / ${flashcardDeck.length}`;
}

function renderCurrentFlashcard() {
    const stage = document.getElementById('flashcardStage');
    stage.replaceChildren();
    updateFlashcardProgress();

    if (flashcardDeck.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'flashcard-empty';
        const title = document.createElement('p');
        title.style.fontWeight = '700';
        title.style.marginBottom = '6px';
        title.textContent = 'Még nincs megjeleníthető tanulókártya';
        const desc = document.createElement('p');
        desc.textContent = 'Válassz egy témakört fent és kattints a "+ Kártyák témakörből" gombra, vagy készíts kártyákat a hibás tesztválaszaidból!';
        empty.append(title, desc);
        stage.appendChild(empty);
        return;
    }

    if (flashcardIndex >= flashcardDeck.length) flashcardIndex = 0;
    if (flashcardIndex < 0) flashcardIndex = flashcardDeck.length - 1;
    const card = flashcardDeck[flashcardIndex];

    const wrapper = document.createElement('div');
    wrapper.className = 'flashcard-container';

    const scene = document.createElement('div');
    scene.className = 'flashcard-scene';

    const card3d = document.createElement('div');
    card3d.className = `flashcard-3d${flashcardFlipped ? ' is-flipped' : ''}`;
    card3d.setAttribute('role', 'button');
    card3d.setAttribute('tabindex', '0');
    card3d.setAttribute('aria-label', 'Tanulókártya megfordítása');

    const toggleFlip = () => {
        flashcardFlipped = !flashcardFlipped;
        card3d.classList.toggle('is-flipped', flashcardFlipped);
        ratingsWrap.classList.toggle('hidden', !flashcardFlipped);
    };
    card3d.addEventListener('click', toggleFlip);
    card3d.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            toggleFlip();
        }
    });

    const topicNames = (card.topics || []).map(t => t.name).join(', ') || 'Általános';
    const dueLabel = card.isDue
        ? `Esedékes · Ismétlések: ${card.reviewCount}`
        : `Következő: ${new Date(card.nextReviewAt).toLocaleDateString('hu-HU')}`;

    const makeMeta = () => {
        const meta = document.createElement('div');
        meta.className = 'flashcard-meta';
        const topicBadge = document.createElement('span');
        topicBadge.className = 'fc-topic-badge';
        topicBadge.textContent = topicNames;

        const right = document.createElement('div');
        right.style.display = 'flex';
        right.style.alignItems = 'center';
        right.style.gap = '10px';

        const dots = document.createElement('span');
        dots.className = 'fc-difficulty-dots';
        dots.title = `Nehézség: ${card.difficulty}/5`;
        for (let i = 1; i <= 5; i++) {
            const dot = document.createElement('span');
            dot.className = `fc-dot${i <= card.difficulty ? ' is-active' : ''}`;
            dots.appendChild(dot);
        }

        const dueSpan = document.createElement('span');
        dueSpan.textContent = dueLabel;
        right.append(dots, dueSpan);
        meta.append(topicBadge, right);
        return meta;
    };

    // ELŐLAP
    const front = document.createElement('div');
    front.className = 'flashcard-face flashcard-face-front';
    const qText = document.createElement('div');
    qText.className = 'flashcard-question';
    qText.textContent = card.questionText;
    const frontHint = document.createElement('div');
    frontHint.className = 'flashcard-flip-hint';
    frontHint.innerHTML = '<span>Kattints a kártyára a válaszhoz</span><span>Billentyűk: Szóköz = fordítás · ←/→ = léptetés</span>';
    front.append(makeMeta(), qText, frontHint);

    // HÁTLAP
    const back = document.createElement('div');
    back.className = 'flashcard-face flashcard-face-back';

    const backContent = document.createElement('div');
    const ansLabel = document.createElement('div');
    ansLabel.className = 'flashcard-answer-label';
    ansLabel.textContent = 'Helyes válasz(ok)';

    const pillsWrap = document.createElement('div');
    pillsWrap.className = 'flashcard-correct-pills';
    const correctList = card.correctOptions && card.correctOptions.length > 0
        ? card.correctOptions
        : ['Nincs megadva'];
    correctList.forEach(optText => {
        const pill = document.createElement('span');
        pill.className = 'fc-correct-pill';
        pill.textContent = optText;
        pillsWrap.appendChild(pill);
    });
    backContent.append(ansLabel, pillsWrap);

    if (card.explanation) {
        const expBox = document.createElement('div');
        expBox.className = 'flashcard-explanation';
        const expStrong = document.createElement('strong');
        expStrong.textContent = 'Magyarázat: ';
        expBox.append(expStrong, document.createTextNode(card.explanation));
        backContent.appendChild(expBox);
    }

    const backHint = document.createElement('div');
    backHint.className = 'flashcard-flip-hint';
    backHint.textContent = 'Értékeld lent, mennyire ment (1–5), vagy kattints a visszafordításhoz';
    back.append(makeMeta(), backContent, backHint);

    card3d.append(front, back);
    scene.appendChild(card3d);
    wrapper.appendChild(scene);

    // ÉRTÉKELŐ GOMBOK (1-5)
    const ratingsWrap = document.createElement('div');
    ratingsWrap.className = `flashcard-ratings${flashcardFlipped ? '' : ' hidden'}`;
    const ratings = [
        { value: 1, label: '1 · Újra (10p)' },
        { value: 2, label: '2 · Nehéz (1n)' },
        { value: 3, label: '3 · Közepes' },
        { value: 4, label: '4 · Jó' },
        { value: 5, label: '5 · Könnyű' },
    ];
    ratings.forEach(r => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `fc-rate-btn fc-rate-${r.value}`;
        btn.textContent = r.label;
        btn.addEventListener('click', async () => {
            try {
                await reviewFlashcard(card.id, r.value);
                flashcardFlipped = false;
                flashcardIndex = (flashcardIndex + 1) % Math.max(1, flashcardDeck.length);
                await loadFlashcards();
            } catch (error) {
                showAlert(error.message);
            }
        });
        ratingsWrap.appendChild(btn);
    });
    wrapper.appendChild(ratingsWrap);

    // NAVIGÁCIÓ
    const navRow = document.createElement('div');
    navRow.className = 'flashcard-nav-row';

    const leftNav = document.createElement('div');
    leftNav.className = 'test-actions';
    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'btn btn-sm btn-secondary';
    prevBtn.textContent = '← Előző';
    prevBtn.addEventListener('click', () => {
        flashcardIndex = (flashcardIndex - 1 + flashcardDeck.length) % flashcardDeck.length;
        flashcardFlipped = false;
        renderCurrentFlashcard();
    });

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'btn btn-sm btn-secondary';
    nextBtn.textContent = 'Következő →';
    nextBtn.addEventListener('click', () => {
        flashcardIndex = (flashcardIndex + 1) % flashcardDeck.length;
        flashcardFlipped = false;
        renderCurrentFlashcard();
    });
    leftNav.append(prevBtn, nextBtn);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-sm btn-danger';
    delBtn.textContent = 'Kártya törlése';
    delBtn.addEventListener('click', async () => {
        try {
            await deleteFlashcard(card.id);
            showAlert('Tanulókártya törölve.', 'success');
            await loadFlashcards();
        } catch (error) {
            showAlert(error.message);
        }
    });

    navRow.append(leftNav, delBtn);
    wrapper.appendChild(navRow);
    stage.appendChild(wrapper);
}

// --- PAPÍRALAPÚ VÁLASZLAPOK & OMR JAVÍTÁS ---
async function handleGeneratePaperSheet(testId) {
    try {
        const data = await generatePaperSheet(testId);
        openPrintableAnswerSheet({
            sheet: data.sheet,
            test: data.test,
            questions: data.questions,
            studentName: currentUser?.role === 'STUDENT' ? currentUser.name : '',
        });
        if (!data.templateOnly) {
            showAlert(data.message, 'success');
            await loadPaperSheets();
            if (currentUser?.role === 'STUDENT') await loadAttempts();
        }
    } catch (error) {
        showAlert(error.message);
    }
}

async function loadPaperSheets() {
    const container = document.getElementById('paperSheetsList');
    if (!container) return;
    container.replaceChildren();
    try {
        const data = await getPaperSheets();
        if (data.sheets.length === 0) {
            const empty = document.createElement('p');
            empty.className = 'editor-hint';
            empty.textContent = 'Még nincs papíralapú válaszlap. Kattints egy tesztnél a "Kitöltés papíron" gombra!';
            container.appendChild(empty);
            return;
        }

        data.sheets.forEach(sheet => {
            const item = document.createElement('div');
            item.className = 'attempt-item';

            const info = document.createElement('div');
            info.className = 'attempt-info';
            const title = document.createElement('h4');
            title.textContent = `${sheet.testTitle} · Kód: ${sheet.sheetCode}`;
            const meta = document.createElement('p');
            const parts = [
                sheet.studentName ? `Diák: ${sheet.studentName}` : null,
                new Date(sheet.createdAt).toLocaleString('hu-HU'),
                sheet.status === 'GRADED' && sheet.totalScore != null ? `Pontszám: ${sheet.totalScore}` : null,
            ].filter(Boolean);
            meta.textContent = parts.join(' · ');
            info.append(title, meta);

            const actions = document.createElement('div');
            actions.className = 'test-actions';

            const badge = document.createElement('span');
            badge.className = `status-badge status-${sheet.status}`;
            badge.textContent = formatPaperStatus(sheet.status);
            actions.appendChild(badge);

            const openBtn = document.createElement('button');
            openBtn.type = 'button';
            openBtn.className = 'btn btn-sm btn-primary';
            openBtn.textContent = sheet.status === 'GRADED' ? 'Megtekintés' : 'Kép feltöltése / Javítás';
            openBtn.addEventListener('click', () => openPaperReview(sheet.id));
            actions.appendChild(openBtn);

            item.append(info, actions);
            container.appendChild(item);
        });
    } catch (error) {
        container.textContent = error.message;
    }
}

async function openPaperReview(sheetId) {
    try {
        const data = await getPaperSheetById(sheetId);
        activePaperSheetDetail = data;

        const panel = document.getElementById('paperReviewPanel');
        panel.classList.remove('hidden');
        document.getElementById('paperReviewTitle').textContent =
            `${data.test.title} — Kód: ${data.sheet.sheetCode} (${formatPaperStatus(data.sheet.status)})`;
        document.getElementById('paperScanFile').value = '';

        const imageBox = document.getElementById('paperScanImageBox');
        imageBox.replaceChildren();
        if (data.sheet.scanFileUrl) {
            const img = document.createElement('img');
            img.src = getUploadUrl(data.sheet.scanFileUrl);
            img.alt = `Beolvasott válaszlap: ${data.sheet.sheetCode}`;
            imageBox.appendChild(img);
        } else {
            const hint = document.createElement('p');
            hint.className = 'editor-hint';
            hint.textContent = 'Még nincs feltöltött fotó. Tölts fel egy képet a kitöltött válaszlapról, vagy jelöld be kézzel a válaszokat!';
            imageBox.appendChild(hint);
        }

        const list = document.getElementById('paperDetectedList');
        list.replaceChildren();
        const isGraded = data.sheet.status === 'GRADED';
        const isExamForStudent = currentUser.role === 'STUDENT'
            && data.test.testType === 'EXAM'
            && !data.attempt.isPrivate;

        data.questions.forEach((q, idx) => {
            const row = document.createElement('div');
            row.className = `paper-q-row${q.detected?.needsReview && !isGraded ? ' needs-review' : ''}`;
            row.dataset.questionId = String(q.id);

            const head = document.createElement('div');
            head.style.display = 'flex';
            head.style.justifyContent = 'space-between';
            head.style.gap = '8px';
            const qLabel = document.createElement('strong');
            qLabel.textContent = `${idx + 1}. ${q.questionText.slice(0, 75)}${q.questionText.length > 75 ? '…' : ''}`;
            head.appendChild(qLabel);

            if (q.detected && q.detected.confidence !== null) {
                const conf = document.createElement('small');
                conf.textContent = `${Math.round(q.detected.confidence * 100)}%`;
                conf.style.color = q.detected.needsReview ? '#b45309' : '#2d7a5e';
                head.appendChild(conf);
            }
            row.appendChild(head);

            const optsWrap = document.createElement('div');
            optsWrap.className = 'paper-q-options';
            const selectedSet = new Set(q.detected?.selectedOptionIds || []);

            (q.options || []).forEach((opt, oi) => {
                const lbl = document.createElement('label');
                const input = document.createElement('input');
                input.type = q.answerType === 'MULTIPLE' ? 'checkbox' : 'radio';
                input.name = `paper_q_${q.id}`;
                input.value = String(opt.id);
                input.checked = selectedSet.has(opt.id);
                input.disabled = isGraded;
                const letter = LETTERS[oi] || String(oi + 1);
                lbl.append(input, document.createTextNode(`${letter}) ${opt.optionText.slice(0, 35)}`));
                optsWrap.appendChild(lbl);
            });
            row.appendChild(optsWrap);
            list.appendChild(row);
        });

        const scanBtn = document.getElementById('scanPaperImageBtn');
        const scanFileInput = document.getElementById('paperScanFile');
        const gradeBtn = document.getElementById('gradePaperSheetBtn');
        scanBtn.disabled = isGraded;
        scanFileInput.disabled = isGraded;
        gradeBtn.classList.toggle('hidden', isGraded || isExamForStudent);

        panel.scrollIntoView({ behavior: 'smooth' });
    } catch (error) {
        showAlert(error.message);
    }
}

async function handleScanPaperImage() {
    if (!activePaperSheetDetail) return;
    const fileInput = document.getElementById('paperScanFile');
    const file = fileInput.files && fileInput.files[0];
    if (!file) {
        showAlert('Válassz ki egy fotót (JPG, PNG vagy WEBP) a kitöltött válaszlapról.');
        return;
    }

    const scanBtn = document.getElementById('scanPaperImageBtn');
    scanBtn.disabled = true;
    scanBtn.textContent = 'Feldolgozás...';
    try {
        const detectedAnswers = await analyzeAnswerSheetImage(file, activePaperSheetDetail.questions);
        const formData = new FormData();
        formData.append('file', file);
        formData.append('detectedAnswers', JSON.stringify(detectedAnswers));

        const res = await uploadPaperSheetScan(activePaperSheetDetail.sheet.id, formData);
        showAlert(res.message, 'success');
        await loadPaperSheets();
        await openPaperReview(activePaperSheetDetail.sheet.id);
    } catch (error) {
        showAlert(error.message);
    } finally {
        scanBtn.disabled = false;
        scanBtn.textContent = 'Kép beolvasása (OMR)';
    }
}

async function handleGradePaperSheet() {
    if (!activePaperSheetDetail) return;
    const answers = [];
    document.querySelectorAll('#paperDetectedList .paper-q-row').forEach(row => {
        const questionId = Number(row.dataset.questionId);
        const optionIds = Array.from(row.querySelectorAll('input:checked'), input => Number(input.value));
        answers.push({ questionId, optionIds });
    });

    const gradeBtn = document.getElementById('gradePaperSheetBtn');
    gradeBtn.disabled = true;
    try {
        const res = await gradePaperSheet(activePaperSheetDetail.sheet.id, answers);
        showAlert(res.message, 'success');
        await loadPaperSheets();
        if (currentUser?.role === 'STUDENT') {
            await loadAttempts();
            document.getElementById('paperReviewPanel').classList.add('hidden');
            showResultScreen({
                totalScore: res.totalScore,
                maxScore: res.maxScore,
                feedback: res.feedback,
                attemptId: res.attempt?.id,
            });
        } else {
            await openPaperReview(activePaperSheetDetail.sheet.id);
        }
    } catch (error) {
        showAlert(error.message);
    } finally {
        gradeBtn.disabled = false;
    }
}

// --- KATEGÓRIÁK ÉS TÉMAKÖRÖK BETÖLTÉSE ---
async function loadCategories() {
    try {
        const [categoryData, topicData] = await Promise.all([
            getCategories(),
            getTopics(),
        ]);
        categoryList = categoryData.categories;
        topicList = topicData.topics;

        fillCategorySelect(document.getElementById('newQuestionKategoria'), 'Vizsgatárgy kiválasztása...');
        fillCategorySelect(document.getElementById('bankCategorySelect'), 'Vizsgatárgy szűrése...');
        fillCategorySelect(document.getElementById('practiceCategorySelect'), 'Vizsgatárgy kiválasztása...');
        fillCategorySelect(document.getElementById('customTestCategorySelect'), 'Vizsgatárgy kiválasztása...');
        fillCategorySelect(document.getElementById('importCategory'), 'Vizsgatárgy kiválasztása...');
        fillCategorySelect(document.getElementById('newTopicCategory'), 'Vizsgatárgy kiválasztása...');

        const practiceCategory = document.getElementById('practiceCategorySelect');
        const customCategory = document.getElementById('customTestCategorySelect');
        const importCategory = document.getElementById('importCategory');
        const newQuestionCategory = document.getElementById('newQuestionKategoria');
        const newTopicCategory = document.getElementById('newTopicCategory');

        if (categoryList.length > 0) {
            const defaultCatId = String(categoryList[0].id);
            if (practiceCategory && !practiceCategory.value) practiceCategory.value = defaultCatId;
            if (customCategory && !customCategory.value) customCategory.value = defaultCatId;
            if (importCategory && !importCategory.value) importCategory.value = defaultCatId;
            if (newQuestionCategory && !newQuestionCategory.value) newQuestionCategory.value = defaultCatId;
            if (newTopicCategory && !newTopicCategory.value) newTopicCategory.value = defaultCatId;
        }
        renderSearchableTopicPicker(
            document.getElementById('newQuestionTopics'),
            newQuestionCategory.value,
            getSelectedTopicIds(document.getElementById('newQuestionTopics')),
        );
        fillTopicSelect(document.getElementById('practiceTopicSelect'), practiceCategory.value);
        renderCustomTestTopicsList(customCategory.value);

        if (importCategory) {
            document.querySelectorAll('#importQuestions .import-topic-options').forEach(optionsEl => {
                renderImportTopicOptions(optionsEl, importCategory.value, getSelectedTopicIds(optionsEl));
            });
        }

        const materialTopicSelect = document.getElementById('materialTopicSelect');
        if (materialTopicSelect) {
            const prevMaterialTopic = materialTopicSelect.value;
            materialTopicSelect.replaceChildren(new Option('Témakör kiválasztása...', ''));
            topicList.forEach(topic => {
                materialTopicSelect.add(new Option(topic.name, String(topic.id)));
            });
            if (prevMaterialTopic) materialTopicSelect.value = prevMaterialTopic;
        }

        const fcTopicSelect = document.getElementById('flashcardTopicSelect');
        if (fcTopicSelect) {
            const prevFc = fcTopicSelect.value;
            fcTopicSelect.replaceChildren(new Option('Összes témakör / válassz generáláshoz...', ''));
            topicList.forEach(t => fcTopicSelect.add(new Option(t.name, String(t.id))));
            if (prevFc) fcTopicSelect.value = prevFc;
        }
    } catch (error) {
        showAlert(error.message);
    }
}

function updateCustomTestAllocationSummary() {
    const rows = Array.from(document.querySelectorAll('#customTestTopicsList .topic-alloc-row'));
    let selectedCount = 0;
    let totalPct = 0;
    let totalAvailable = 0;

    rows.forEach(row => {
        const cb = row.querySelector('.topic-alloc-checkbox');
        const pctInput = row.querySelector('.topic-alloc-pct-input');
        const checked = cb && cb.checked;
        row.classList.toggle('is-selected', checked);
        if (pctInput) pctInput.disabled = !checked;
        if (checked) {
            selectedCount++;
            totalPct += Number(pctInput?.value) || 0;
            totalAvailable += Number(row.dataset.questionCount) || 0;
        }
    });

    const summaryEl = document.getElementById('customTestTotalPct');
    if (summaryEl) {
        summaryEl.textContent = `Kijelölve: ${selectedCount} témakör · Összesen: ${Math.round(totalPct)}%`;
        summaryEl.className = `fc-stat-pill${selectedCount > 0 && Math.abs(totalPct - 100) <= 0.5 ? ' is-mastered' : (selectedCount > 0 ? ' is-due' : '')}`;
    }
    const infoEl = document.getElementById('customTestAvailableInfo');
    if (infoEl) {
        infoEl.textContent = selectedCount > 0
            ? `Elérhető kérdések: max. ${totalAvailable} db`
            : 'Válassz témaköröket';
    }
}

function evenSplitCustomPercentages() {
    const checkedInputs = Array.from(document.querySelectorAll('#customTestTopicsList .topic-alloc-row'))
        .filter(row => row.querySelector('.topic-alloc-checkbox')?.checked)
        .map(row => row.querySelector('.topic-alloc-pct-input'));
    if (checkedInputs.length === 0) return;

    const base = Math.floor(100 / checkedInputs.length);
    let remainder = 100 - base * checkedInputs.length;
    checkedInputs.forEach(input => {
        const val = base + (remainder > 0 ? 1 : 0);
        if (remainder > 0) remainder--;
        input.value = String(val);
    });
    updateCustomTestAllocationSummary();
}

function renderCustomTestTopicsList(categoryId) {
    const container = document.getElementById('customTestTopicsList');
    if (!container) return;
    container.replaceChildren();

    const matchingTopics = topicList.filter(topic => String(topic.categoryId) === String(categoryId));
    if (matchingTopics.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'editor-hint';
        empty.style.margin = '8px 0';
        empty.textContent = categoryId
            ? 'Ehhez a vizsgatárgyhoz még nincs témakör.'
            : 'Válassz vizsgatárgyat a témakörök megjelenítéséhez.';
        container.appendChild(empty);
        updateCustomTestAllocationSummary();
        return;
    }

    matchingTopics.forEach(topic => {
        const qCount = Number(topic.questionCount) || 0;
        const row = document.createElement('div');
        row.className = `topic-alloc-row${qCount === 0 ? ' is-empty' : ''}`;
        row.dataset.topicId = String(topic.id);
        row.dataset.topicName = topic.name;
        row.dataset.questionCount = String(qCount);

        const label = document.createElement('label');
        label.className = 'topic-alloc-check';

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'topic-alloc-checkbox';
        cb.value = String(topic.id);
        cb.disabled = qCount === 0;

        const nameSpan = document.createElement('span');
        nameSpan.textContent = topic.name;

        const countSpan = document.createElement('span');
        countSpan.className = 'topic-alloc-count';
        countSpan.textContent = `(${qCount} kérdés)`;

        label.append(cb, nameSpan, countSpan);

        const pctWrap = document.createElement('div');
        pctWrap.className = 'topic-alloc-pct-wrap';

        const pctInput = document.createElement('input');
        pctInput.type = 'number';
        pctInput.className = 'topic-alloc-pct-input';
        pctInput.min = '1';
        pctInput.max = '100';
        pctInput.value = '0';
        pctInput.disabled = true;
        pctInput.setAttribute('aria-label', `${topic.name} százalékos arány`);

        const pctSign = document.createElement('span');
        pctSign.textContent = '%';

        cb.addEventListener('change', () => {
            if (cb.checked) {
                const currentlyChecked = document.querySelectorAll('#customTestTopicsList .topic-alloc-checkbox:checked').length;
                if (currentlyChecked === 1) {
                    pctInput.value = '100';
                } else {
                    evenSplitCustomPercentages();
                    return;
                }
            } else {
                pctInput.value = '0';
            }
            updateCustomTestAllocationSummary();
        });

        pctInput.addEventListener('input', updateCustomTestAllocationSummary);

        pctWrap.append(pctInput, pctSign);
        row.append(label, pctWrap);
        container.appendChild(row);
    });

    updateCustomTestAllocationSummary();
}

async function loadTopicPracticeQuestions() {
    const categoryId = document.getElementById('practiceCategorySelect').value;
    const topicId = document.getElementById('practiceTopicSelect').value;
    const container = document.getElementById('topicPracticeQuestions');
    container.replaceChildren();
    if (!categoryId || !topicId) {
        showAlert('Válassz vizsgatárgyat és témakört.');
        return;
    }

    await loadTopicMaterials(topicId, 'topicMaterialsList', false);
    try {
        const data = await getQuestions(categoryId, topicId);
        if (data.questions.length === 0) {
            container.textContent = 'Ehhez a témakörhöz még nincs kérdés.';
            return;
        }
        data.questions.forEach((question, index) => {
            const card = document.createElement('article');
            card.className = 'question-block';
            const heading = document.createElement('h4');
            heading.textContent = `${index + 1}. ${question.questionText}`;
            card.appendChild(heading);

            const optionsList = document.createElement('div');
            const optionType = question.answerType === 'MULTIPLE' ? 'checkbox' : 'radio';
            question.options.forEach(option => {
                const label = document.createElement('label');
                label.className = 'form-row';
                label.style.alignItems = 'center';
                const input = document.createElement('input');
                input.type = optionType;
                input.name = `practice_${question.id}`;
                input.value = option.id;
                input.style.flex = '0 0 auto';
                label.append(input, document.createTextNode(option.optionText));
                optionsList.appendChild(label);
            });

            const btnRow = document.createElement('div');
            btnRow.className = 'test-actions';
            const checkButton = document.createElement('button');
            checkButton.type = 'button';
            checkButton.className = 'btn btn-sm btn-primary';
            checkButton.textContent = 'Válasz ellenőrzése';

            const addCardBtn = document.createElement('button');
            addCardBtn.type = 'button';
            addCardBtn.className = 'btn btn-sm btn-secondary';
            addCardBtn.textContent = '+ Tanulókártyához';
            addCardBtn.addEventListener('click', async () => {
                try {
                    const res = await createFlashcard(question.id);
                    showAlert(res.message, 'success');
                    await loadFlashcards();
                } catch (error) {
                    showAlert(error.message);
                }
            });

            const feedback = document.createElement('p');
            feedback.setAttribute('aria-live', 'polite');
            feedback.style.marginTop = '10px';
            checkButton.addEventListener('click', async () => {
                const selectedIds = Array.from(optionsList.querySelectorAll('input:checked'), input => Number(input.value));
                if (selectedIds.length === 0) {
                    showAlert('Válassz ki legalább egy választ.');
                    return;
                }
                checkButton.disabled = true;
                try {
                    const result = await answerTopicPractice(question.id, topicId, selectedIds);
                    feedback.textContent = `${result.isCorrect ? '✓ Helyes válasz!' : '✗ Nem helyes.'} ${
                        result.explanation
                            ? `Magyarázat: ${result.explanation} (Helyes: ${result.correctOptions.join(', ')})`
                            : `Helyes válasz(ok): ${result.correctOptions.join(', ')}`
                    }`;
                    feedback.className = result.isCorrect ? 'alert-success' : 'alert-error';
                    feedback.style.padding = '8px 12px';
                    feedback.style.borderRadius = '8px';
                    optionsList.querySelectorAll('input').forEach(input => { input.disabled = true; });
                } catch (error) {
                    checkButton.disabled = false;
                    showAlert(error.message);
                }
            });
            btnRow.append(checkButton, addCardBtn);
            card.append(optionsList, btnRow, feedback);
            container.appendChild(card);
        });
    } catch (error) {
        showAlert(error.message);
    }
}

function filterCustomTestTopics() {
    const query = normalizeSearch(document.getElementById('customTestTopicSearch')?.value || '');
    document.querySelectorAll('#customTestTopicsList .topic-alloc-row').forEach(row => {
        const name = normalizeSearch(row.dataset.topicName || '');
        row.classList.toggle('hidden', Boolean(query) && !name.includes(query));
    });
}

function renderSearchableTopicPicker(container, categoryId, selectedIds = []) {
    if (!container) return;
    const selectedSet = new Set(selectedIds.map(Number));
    const matchingTopics = topicList.filter(topic => String(topic.categoryId) === String(categoryId));
    container.replaceChildren();

    if (matchingTopics.length === 0) {
        const empty = document.createElement('span');
        empty.className = 'import-topic-empty';
        empty.textContent = categoryId
            ? 'Ehhez a vizsgatárgyhoz még nincs témakör.'
            : 'Előbb válassz vizsgatárgyat.';
        container.appendChild(empty);
        return;
    }

    const chipsWrap = document.createElement('div');
    chipsWrap.className = 'picker-selected-chips';

    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'picker-search-input';
    searchInput.placeholder = 'Témakör keresése (kezdj el gépelni)...';

    const listWrap = document.createElement('div');
    listWrap.className = 'picker-options-list';

    const renderChips = () => {
        chipsWrap.replaceChildren();
        matchingTopics.filter(t => selectedSet.has(t.id)).forEach(t => {
            const chip = document.createElement('span');
            chip.className = 'picker-chip';
            chip.textContent = t.name;
            const rm = document.createElement('button');
            rm.type = 'button';
            rm.textContent = '×';
            rm.title = 'Eltávolítás';
            rm.addEventListener('click', () => {
                selectedSet.delete(t.id);
                const cb = listWrap.querySelector(`input[value="${t.id}"]`);
                if (cb) {
                    cb.checked = false;
                    cb.closest('.picker-option-item')?.classList.remove('is-selected');
                }
                renderChips();
            });
            chip.appendChild(rm);
            chipsWrap.appendChild(chip);
        });
        chipsWrap.classList.toggle('hidden', selectedSet.size === 0);
    };

    const renderItems = (queryStr = '') => {
        const q = normalizeSearch(queryStr);
        let visibleCount = 0;
        listWrap.querySelectorAll('.picker-option-item').forEach(item => {
            const match = !q || normalizeSearch(item.dataset.topicName).includes(q);
            item.classList.toggle('hidden', !match);
            if (match) visibleCount++;
        });
        let noMatch = listWrap.querySelector('.picker-no-match');
        if (visibleCount === 0) {
            if (!noMatch) {
                noMatch = document.createElement('span');
                noMatch.className = 'import-topic-empty picker-no-match';
                noMatch.textContent = 'Nincs a keresésnek megfelelő témakör.';
                listWrap.appendChild(noMatch);
            }
        } else if (noMatch) {
            noMatch.remove();
        }
    };

    matchingTopics.forEach(topic => {
        const label = document.createElement('label');
        label.className = `picker-option-item${selectedSet.has(topic.id) ? ' is-selected' : ''}`;
        label.dataset.topicName = topic.name;

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.className = 'import-topic-checkbox';
        checkbox.value = String(topic.id);
        checkbox.checked = selectedSet.has(topic.id);

        checkbox.addEventListener('change', () => {
            if (checkbox.checked) selectedSet.add(topic.id);
            else selectedSet.delete(topic.id);
            label.classList.toggle('is-selected', checkbox.checked);
            renderChips();
        });

        label.append(checkbox, document.createTextNode(topic.name));
        listWrap.appendChild(label);
    });

    searchInput.addEventListener('input', () => renderItems(searchInput.value));

    container.append(chipsWrap, searchInput, listWrap);
    renderChips();
}

function fillTopicSelect(select, categoryId, selectedIds = []) {
    if (!select) return;
    select.replaceChildren();
    const selected = new Set(selectedIds.map(Number));
    const matchingTopics = topicList.filter(topic => String(topic.categoryId) === String(categoryId));
    matchingTopics.forEach(topic => {
        const option = new Option(topic.name, String(topic.id));
        option.selected = selected.has(topic.id);
        select.add(option);
    });
    select.disabled = matchingTopics.length === 0;
}

function getSelectedTopicIds(select) {
    if (!select) return [];
    if (select.tagName !== 'SELECT') {
        return Array.from(
            select.querySelectorAll('.import-topic-checkbox:checked'),
            checkbox => Number(checkbox.value),
        );
    }
    return Array.from(select.selectedOptions, option => Number(option.value));
}

function fillCategorySelect(select, placeholder, selectedId = '') {
    if (!select) return;
    const prev = selectedId || select.value;
    select.replaceChildren();
    select.add(new Option(placeholder, ''));
    categoryList.forEach(category => {
        const option = new Option(category.name, String(category.id));
        option.selected = String(category.id) === String(prev);
        select.add(option);
    });
}

async function loadTestForEditing(testId) {
    const editor = document.getElementById('testEditor');
    try {
        const data = await getTestById(testId);
        editingTest = data.test;
        document.getElementById('editTestSelect').value = String(testId);
        document.getElementById('editTestTitle').value = editingTest.title;
        document.getElementById('editTestDescription').value = editingTest.description || '';
        document.getElementById('editTestTime').value = editingTest.timeLimitMinutes || '';
        document.getElementById('editTestType').value = editingTest.testType || 'PRACTICE';
        document.getElementById('editTestAllowBreak').checked = editingTest.allowBreak === true;
        renderEditableQuestions();
        editor.classList.remove('hidden');
        await loadBankQuestions();
    } catch (error) {
        editingTest = null;
        editor.classList.add('hidden');
        showAlert(error.message);
    }
}

function renderEditableQuestions() {
    const container = document.getElementById('editTestQuestions');
    container.replaceChildren();
    const questions = editingTest.questions || [];
    document.getElementById('editQuestionCount').textContent = `${questions.length} kérdés`;

    if (questions.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'editor-hint';
        empty.textContent = 'Ehhez a teszthez még nincs kérdés. A kérdésbankból hozzáadhatsz egyet.';
        container.appendChild(empty);
    }

    questions.forEach((question, index) => {
        const card = document.createElement('article');
        card.className = 'question-block editor-question';

        const heading = document.createElement('div');
        heading.className = 'editor-question-heading';
        const number = document.createElement('span');
        number.className = 'question-number';
        number.textContent = `KÉRDÉS ${index + 1}`;
        heading.appendChild(number);
        card.appendChild(heading);

        const text = document.createElement('textarea');
        text.className = 'edit-question-text';
        text.value = question.questionText;
        text.rows = 3;
        text.setAttribute('aria-label', `Kérdés ${index + 1} szövege`);
        card.appendChild(text);

        const explanation = document.createElement('textarea');
        explanation.className = 'edit-question-explanation';
        explanation.value = question.explanation || '';
        explanation.rows = 2;
        explanation.placeholder = 'Magyarázat (gyakorló tesztben jelenik meg)';
        explanation.style.marginTop = '8px';
        explanation.setAttribute('aria-label', `Kérdés ${index + 1} magyarázata`);
        card.appendChild(explanation);

        const settings = document.createElement('div');
        settings.className = 'editor-question-settings';
        const category = document.createElement('select');
        category.className = 'edit-question-category';
        category.setAttribute('aria-label', `Kérdés ${index + 1} vizsgatárgya`);
        fillCategorySelect(category, 'Vizsgatárgy kiválasztása...', question.categoryId);
        const type = document.createElement('select');
        type.className = 'edit-question-type';
        type.setAttribute('aria-label', `Kérdés ${index + 1} válaszadási módja`);
        [
            { value: 'SINGLE', label: 'Egyszeres választás' },
            { value: 'MULTIPLE', label: 'Többszörös választás' },
        ].forEach(item => {
            const option = new Option(item.label, item.value);
            option.selected = question.answerType === item.value;
            type.add(option);
        });
        const points = document.createElement('input');
        points.className = 'edit-question-points';
        points.type = 'number';
        points.min = '1';
        points.value = question.points || 1;
        points.setAttribute('aria-label', `Kérdés ${index + 1} pontértéke`);
        settings.append(category, type, points);
        card.appendChild(settings);

        const topicPicker = document.createElement('div');
        topicPicker.className = 'edit-question-topics searchable-topic-picker';
        renderSearchableTopicPicker(topicPicker, question.categoryId, (question.topics || []).map(topic => topic.id));
        category.addEventListener('change', () => renderSearchableTopicPicker(topicPicker, category.value, []));
        card.appendChild(topicPicker);

        const optionsContainer = document.createElement('div');
        optionsContainer.className = 'edit-question-options';
        (question.options || []).forEach(option => {
            optionsContainer.appendChild(createEditableOption(option.optionText, option.isCorrect));
        });
        card.appendChild(optionsContainer);

        const actions = document.createElement('div');
        actions.className = 'editor-question-actions';
        const addOptionButton = document.createElement('button');
        addOptionButton.type = 'button';
        addOptionButton.className = 'btn btn-sm btn-secondary';
        addOptionButton.textContent = '+ Válaszlehetőség';
        addOptionButton.addEventListener('click', () => optionsContainer.appendChild(createEditableOption('', false)));

        const saveButton = document.createElement('button');
        saveButton.type = 'button';
        saveButton.className = 'btn btn-sm btn-primary';
        saveButton.textContent = 'Kérdés mentése';
        saveButton.addEventListener('click', () => saveEditedQuestion(question.id, card));

        const removeButton = document.createElement('button');
        removeButton.type = 'button';
        removeButton.className = 'btn btn-sm btn-danger';
        removeButton.textContent = 'Eltávolítás';
        removeButton.addEventListener('click', () => removeEditedQuestion(question.id));
        actions.append(addOptionButton, saveButton, removeButton);
        card.appendChild(actions);
        container.appendChild(card);
    });
}

function createEditableOption(value, isCorrect) {
    const row = document.createElement('div');
    row.className = 'editor-option';
    const text = document.createElement('input');
    text.type = 'text';
    text.className = 'edit-option-text';
    text.placeholder = 'Válaszlehetőség';
    text.value = value || '';
    const correctLabel = document.createElement('label');
    const correct = document.createElement('input');
    correct.type = 'checkbox';
    correct.className = 'edit-option-correct';
    correct.checked = !!isCorrect;
    correctLabel.append(correct, document.createTextNode(' Helyes'));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'option-remove';
    remove.textContent = 'Törlés';
    remove.addEventListener('click', () => row.remove());
    row.append(text, correctLabel, remove);
    return row;
}

async function saveEditedQuestion(questionId, card) {
    const options = Array.from(card.querySelectorAll('.editor-option')).map(row => ({
        optionText: row.querySelector('.edit-option-text').value.trim(),
        isCorrect: row.querySelector('.edit-option-correct').checked,
    })).filter(option => option.optionText);
    const data = {
        categoryId: Number(card.querySelector('.edit-question-category').value),
        topicIds: getSelectedTopicIds(card.querySelector('.edit-question-topics')),
        questionText: card.querySelector('.edit-question-text').value.trim(),
        explanation: card.querySelector('.edit-question-explanation').value.trim(),
        answerType: card.querySelector('.edit-question-type').value,
        points: Number(card.querySelector('.edit-question-points').value),
        options,
    };
    if (!data.categoryId) {
        showAlert('Válassz vizsgatárgyat a kérdéshez.');
        return;
    }
    if (!data.questionText || options.length < 2) {
        showAlert('A kérdés szövege és legalább 2 válaszlehetőség szükséges.');
        return;
    }
    try {
        await updateTestQuestion(editingTest.id, questionId, data);
        await loadTestForEditing(editingTest.id);
        showAlert('Kérdés, magyarázat és téma mentve!', 'success');
    } catch (error) {
        showAlert(error.message);
    }
}

async function removeEditedQuestion(questionId) {
    if (!window.confirm('Biztosan eltávolítod ezt a kérdést a tesztből?')) return;
    try {
        await removeQuestionFromTest(editingTest.id, questionId);
        await loadTestForEditing(editingTest.id);
        showAlert('Kérdés eltávolítva a tesztből.', 'success');
    } catch (error) {
        showAlert(error.message);
    }
}

function renderFilteredBankQuestions() {
    const select = document.getElementById('bankQuestionSelect');
    const addButton = document.getElementById('addBankQuestionBtn');
    const q = normalizeSearch(document.getElementById('bankQuestionSearch')?.value || '');
    select.replaceChildren();
    const filtered = bankQuestionsCache.filter(question =>
        !q || normalizeSearch(question.questionText).includes(q)
    );
    if (filtered.length === 0) {
        select.add(new Option(q ? 'Nincs a keresésnek megfelelő kérdés' : 'Nincs hozzáadható kérdés ebben a vizsgatárgyban', ''));
        select.disabled = true;
        addButton.disabled = true;
        return;
    }
    select.add(new Option(`Kérdés kiválasztása (${filtered.length} találat)...`, ''));
    filtered.forEach(question => {
        select.add(new Option(question.questionText, String(question.id)));
    });
    select.disabled = false;
    addButton.disabled = false;
}

async function loadBankQuestions() {
    const categoryId = document.getElementById('bankCategorySelect').value;
    const select = document.getElementById('bankQuestionSelect');
    const addButton = document.getElementById('addBankQuestionBtn');
    select.replaceChildren();
    bankQuestionsCache = [];
    if (!categoryId || !editingTest) {
        select.add(new Option('Előbb válassz vizsgatárgyat...', ''));
        select.disabled = true;
        addButton.disabled = true;
        return;
    }
    try {
        const data = await getQuestions(categoryId);
        const existingIds = new Set((editingTest.questions || []).map(question => question.id));
        bankQuestionsCache = data.questions.filter(question => !existingIds.has(question.id));
        renderFilteredBankQuestions();
    } catch (error) {
        showAlert(error.message);
    }
}

// --- ADMIN: TANÁROK KEZELÉSE ---
async function loadAdminTeachers() {
    const container = document.getElementById('adminTeachersList');
    if (!container) return;
    container.replaceChildren();
    try {
        const data = await getAdminTeachers();
        if (data.teachers.length === 0) {
            const empty = document.createElement('p');
            empty.className = 'editor-hint';
            empty.textContent = 'Még nincs regisztrált tanár.';
            container.appendChild(empty);
            return;
        }
        data.teachers.forEach(teacher => {
            const item = document.createElement('div');
            item.className = 'attempt-item';
            const info = document.createElement('div');
            info.className = 'attempt-info';
            const name = document.createElement('h4');
            name.textContent = teacher.name;
            const meta = document.createElement('p');
            meta.textContent = `${teacher.email} · Hozzáadva: ${new Date(teacher.createdAt).toLocaleDateString('hu-HU')}`;
            info.append(name, meta);

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'btn btn-sm btn-danger';
            delBtn.textContent = 'Eltávolítás';
            delBtn.addEventListener('click', async () => {
                if (!window.confirm(`Biztosan eltávolítod ${teacher.name} (${teacher.email}) tanárt?`)) return;
                try {
                    const res = await deleteAdminTeacher(teacher.id);
                    showAlert(res.message, 'success');
                    await loadAdminTeachers();
                } catch (error) {
                    showAlert(error.message);
                }
            });

            item.append(info, delBtn);
            container.appendChild(item);
        });
    } catch (error) {
        container.textContent = error.message;
    }
}

async function handleAdminAddTeacher() {
    const nameEl = document.getElementById('adminNewTeacherName');
    const emailEl = document.getElementById('adminNewTeacherEmail');
    const name = nameEl.value.trim();
    const email = emailEl.value.trim();
    if (!name || !email) {
        showAlert('Add meg a tanár nevét és e-mail-címét!');
        return;
    }
    const btn = document.getElementById('adminAddTeacherBtn');
    btn.disabled = true;
    try {
        const res = await addAdminTeacher(name, email);
        showAlert(res.message, 'success');
        nameEl.value = '';
        emailEl.value = '';
        await loadAdminTeachers();
    } catch (error) {
        showAlert(error.message);
    } finally {
        btn.disabled = false;
    }
}

async function addBankQuestion() {
    const questionId = Number(document.getElementById('bankQuestionSelect').value);
    if (!questionId || !editingTest) {
        showAlert('Válassz ki egy kérdést a hozzáadáshoz.');
        return;
    }
    try {
        await addQuestionToTest(editingTest.id, questionId);
        await loadTestForEditing(editingTest.id);
        showAlert('Kérdés hozzáadva a teszthez.', 'success');
    } catch (error) {
        showAlert(error.message);
    }
}

// --- TANÁR: ÚJ TESZT ---
async function handleCreateTest() {
    const title = document.getElementById('newTestCim').value.trim();
    const description = document.getElementById('newTestLeiras').value.trim();
    const timeLimit = document.getElementById('newTestIdo').value;
    const testType = document.getElementById('newTestType').value;
    const allowBreak = document.getElementById('newTestAllowBreak').checked;

    if (!title) {
        showAlert('A teszt címe kötelező.');
        return;
    }

    try {
        await createTest({
            title,
            description,
            timeLimitMinutes: timeLimit ? Number(timeLimit) : null,
            testType,
            allowBreak,
        });
        showAlert('Teszt létrehozva!', 'success');
        document.getElementById('newTestCim').value = '';
        document.getElementById('newTestLeiras').value = '';
        document.getElementById('newTestIdo').value = '';
        document.getElementById('newTestType').value = 'PRACTICE';
        document.getElementById('newTestAllowBreak').checked = false;
        await loadTests();
        await loadGroups();
    } catch (error) {
        showAlert(error.message);
    }
}

// --- TANÁR: ÚJ KATEGÓRIA & TÉMAKÖR ---
async function handleCreateCategory() {
    const name = document.getElementById('newCategoryNev').value.trim();
    if (!name) {
        showAlert('A vizsgatárgy neve kötelező.');
        return;
    }

    try {
        await createCategory(name);
        showAlert('Vizsgatárgy létrehozva!', 'success');
        document.getElementById('newCategoryNev').value = '';
        await loadCategories();
        if (editingTest) renderEditableQuestions();
    } catch (error) {
        showAlert(error.message);
    }
}

async function handleCreateTopic() {
    const categoryId = Number(document.getElementById('newTopicCategory').value);
    const name = document.getElementById('newTopicName').value.trim();

    if (!categoryId) {
        showAlert('Válassz vizsgatárgyat a témakörhöz.');
        return;
    }
    if (!name) {
        showAlert('Add meg a témakör nevét.');
        return;
    }

    try {
        await createTopic({ name, categoryId });
        showAlert('Témakör létrehozva!', 'success');
        document.getElementById('newTopicName').value = '';
        await loadCategories();
        if (editingTest) renderEditableQuestions();
    } catch (error) {
        showAlert(error.message);
    }
}

// --- TANÁR: OPCIÓK KEZELÉSE ---
function addOption() {
    const container = document.getElementById('optionsContainer');
    const div = document.createElement('div');
    div.className = 'option-editor';
    const row = document.createElement('div');
    row.className = 'form-row';
    const textInput = document.createElement('input');
    textInput.type = 'text';
    textInput.className = 'option-text';
    textInput.placeholder = 'Válasz szövege';
    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'option-correct';
    label.append(checkbox, document.createTextNode(' Helyes'));
    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'option-remove';
    removeBtn.textContent = 'Törlés';
    removeBtn.addEventListener('click', () => div.remove());
    row.append(textInput, label, removeBtn);
    div.appendChild(row);
    container.appendChild(div);
}

// --- TANÁR: ÚJ KÉRDÉS ---
async function handleCreateQuestion() {
    const categoryId = document.getElementById('newQuestionKategoria').value;
    const questionText = document.getElementById('newQuestionSzoveg').value.trim();
    const explanation = document.getElementById('newQuestionMagyarazat').value.trim();
    const answerType = document.getElementById('newQuestionTipus').value;

    if (!categoryId) {
        showAlert('Válassz vizsgatárgyat!');
        return;
    }
    if (!questionText) {
        showAlert('A kérdés szövege kötelező.');
        return;
    }

    const optionEditors = document.querySelectorAll('.option-editor');
    const options = [];
    optionEditors.forEach(editor => {
        const text = editor.querySelector('.option-text').value.trim();
        const correct = editor.querySelector('.option-correct').checked;
        if (text) {
            options.push({ optionText: text, isCorrect: correct });
        }
    });

    if (options.length < 2) {
        showAlert('Legalább 2 válaszlehetőség szükséges.');
        return;
    }

    try {
        await createQuestion({
            categoryId: Number(categoryId),
            topicIds: getSelectedTopicIds(document.getElementById('newQuestionTopics')),
            questionText,
            explanation: explanation || null,
            answerType,
            options,
        });
        showAlert('Kérdés létrehozva!', 'success');
        document.getElementById('newQuestionSzoveg').value = '';
        document.getElementById('newQuestionMagyarazat').value = '';
        document.getElementById('optionsContainer').replaceChildren();
        for (let i = 0; i < 4; i++) addOption();
        await loadCategories();
        if (editingTest) await loadBankQuestions();
    } catch (error) {
        showAlert(error.message);
    }
}

// --- ESEMÉNYKEZELŐK ---
logoutBtn.addEventListener('click', () => {
    clearToken();
    window.location.href = '/index.html';
});

submitTestBtn.addEventListener('click', submitTest);
abandonAttemptBtn.addEventListener('click', async () => {
    if (!currentAttemptId) return;
    if (!window.confirm('Biztosan megszakítod ezt a gyakorló kitöltést?')) return;
    try {
        await abandonAttempt(currentAttemptId);
        stopAttemptTimer();
        currentAttemptId = null;
        switchSection('tests');
        showAlert('Kitöltés megszakítva.', 'success');
        await loadAttempts();
    } catch (error) {
        showAlert(error.message);
    }
});

document.getElementById('enterFullscreenBtn').addEventListener('click', () => {
    if (document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(() => {
            showAlert('A teljes képernyős mód aktiválása nem sikerült.');
        });
    }
});

document.getElementById('pauseTestBtn').addEventListener('click', toggleAttemptPause);

document.getElementById('makeFlashcardsFromAttemptBtn').addEventListener('click', async () => {
    if (!lastCompletedAttemptId) return;
    try {
        const res = await generateFlashcardsFromAttempt(lastCompletedAttemptId);
        showAlert(res.message, 'success');
        await loadFlashcards();
    } catch (error) {
        showAlert(error.message);
    }
});

document.getElementById('sendTestReportBtn').addEventListener('click', async () => {
    if (!currentTest) return;
    const message = document.getElementById('reportMessage').value.trim();
    const questionId = document.getElementById('reportQuestionSelect').value;
    if (message.length < 5) {
        showAlert('Írd le a hibát legalább 5 karakterben.');
        return;
    }
    try {
        const result = await reportTestIssue(currentTest.id, {
            message,
            questionId: questionId ? Number(questionId) : null,
        });
        document.getElementById('reportMessage').value = '';
        showAlert(result.message, 'success');
    } catch (error) {
        showAlert(error.message);
    }
});

document.getElementById('refreshTestReportsBtn').addEventListener('click', loadTestReports);
document.getElementById('refreshPaperSheetsBtn').addEventListener('click', loadPaperSheets);
document.getElementById('closePaperReviewBtn').addEventListener('click', () => {
    activePaperSheetDetail = null;
    document.getElementById('paperReviewPanel').classList.add('hidden');
});
document.getElementById('scanPaperImageBtn').addEventListener('click', handleScanPaperImage);
document.getElementById('gradePaperSheetBtn').addEventListener('click', handleGradePaperSheet);

document.getElementById('generateTopicFlashcardsBtn').addEventListener('click', async () => {
    const topicId = Number(document.getElementById('flashcardTopicSelect').value);
    if (!topicId) {
        showAlert('Válassz témakört a tanulókártyák generálásához.');
        return;
    }
    try {
        const res = await generateFlashcardsFromTopic(topicId);
        showAlert(res.message, 'success');
        await loadFlashcards();
    } catch (error) {
        showAlert(error.message);
    }
});
document.getElementById('flashcardTopicSelect').addEventListener('change', loadFlashcards);
document.getElementById('flashcardsDueOnly').addEventListener('change', loadFlashcards);
document.getElementById('shuffleFlashcardsBtn').addEventListener('click', () => {
    if (flashcardDeck.length < 2) return;
    for (let i = flashcardDeck.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [flashcardDeck[i], flashcardDeck[j]] = [flashcardDeck[j], flashcardDeck[i]];
    }
    flashcardIndex = 0;
    flashcardFlipped = false;
    renderCurrentFlashcard();
    showAlert('Pakli megkeverve!', 'success');
});

backToTestsBtn.addEventListener('click', () => {
    switchSection('tests');
    loadTests();
});

document.querySelectorAll('.menu-item[data-section]').forEach(btn => {
    btn.addEventListener('click', () => {
        if (isStrictExamActive()) {
            showAlert('Éles vizsga közben előbb add be a tesztet!');
            return;
        }
        switchSection(btn.dataset.section);
    });
});

document.getElementById('quickCreateTestNavBtn').addEventListener('click', () => {
    switchSection('create-test');
});

document.getElementById('createTestBtn').addEventListener('click', handleCreateTest);
document.getElementById('createCategoryBtn').addEventListener('click', handleCreateCategory);
document.getElementById('createTopicBtn').addEventListener('click', handleCreateTopic);
document.getElementById('addOptionBtn').addEventListener('click', addOption);
document.getElementById('createQuestionBtn').addEventListener('click', handleCreateQuestion);

document.getElementById('editTestSelect').addEventListener('change', event => {
    if (event.target.value) {
        loadTestForEditing(Number(event.target.value));
    } else {
        editingTest = null;
        document.getElementById('testEditor').classList.add('hidden');
    }
});

document.getElementById('saveTestDetailsBtn').addEventListener('click', async () => {
    if (!editingTest) return;
    const title = document.getElementById('editTestTitle').value.trim();
    const rawTime = document.getElementById('editTestTime').value;
    const timeLimitMinutes = rawTime ? Number(rawTime) : null;
    if (!title) {
        showAlert('A teszt címe kötelező.');
        return;
    }
    if (timeLimitMinutes !== null && (!Number.isInteger(timeLimitMinutes) || timeLimitMinutes < 1)) {
        showAlert('Az időkorlát legalább 1 perc legyen.');
        return;
    }
    try {
        await updateTest(editingTest.id, {
            title,
            description: document.getElementById('editTestDescription').value.trim(),
            timeLimitMinutes,
            testType: document.getElementById('editTestType').value,
            allowBreak: document.getElementById('editTestAllowBreak').checked,
        });
        await loadTests();
        await loadGroups();
        await loadTestForEditing(editingTest.id);
        showAlert('Teszt adatai mentve!', 'success');
    } catch (error) {
        showAlert(error.message);
    }
});

document.getElementById('bankCategorySelect').addEventListener('change', loadBankQuestions);
document.getElementById('bankQuestionSearch').addEventListener('input', renderFilteredBankQuestions);
document.getElementById('addBankQuestionBtn').addEventListener('click', addBankQuestion);
document.getElementById('adminAddTeacherBtn').addEventListener('click', handleAdminAddTeacher);
document.getElementById('newQuestionKategoria').addEventListener('change', event => {
    renderSearchableTopicPicker(document.getElementById('newQuestionTopics'), event.target.value, []);
});
document.getElementById('practiceCategorySelect').addEventListener('change', event => {
    fillTopicSelect(document.getElementById('practiceTopicSelect'), event.target.value);
});
document.getElementById('customTestCategorySelect').addEventListener('change', event => {
    renderCustomTestTopicsList(event.target.value);
    filterCustomTestTopics();
});
document.getElementById('customTestTopicSearch').addEventListener('input', filterCustomTestTopics);
document.getElementById('evenSplitPctBtn').addEventListener('click', evenSplitCustomPercentages);
document.querySelectorAll('.study-subtab').forEach(btn => {
    btn.addEventListener('click', () => switchStudyTab(btn.dataset.studyTab));
});

document.getElementById('createPracticeTestBtn').addEventListener('click', async () => {
    const totalQuestions = Number(document.getElementById('customTestQuestionCount').value);
    if (!Number.isInteger(totalQuestions) || totalQuestions < 1 || totalQuestions > 200) {
        showAlert('Add meg a kérdések számát (1 és 200 között).');
        return;
    }

    const topicAllocations = [];
    document.querySelectorAll('#customTestTopicsList .topic-alloc-row').forEach(row => {
        const cb = row.querySelector('.topic-alloc-checkbox');
        if (cb && cb.checked) {
            const pct = Number(row.querySelector('.topic-alloc-pct-input').value);
            topicAllocations.push({
                topicId: Number(row.dataset.topicId),
                percentage: pct,
            });
        }
    });

    if (topicAllocations.length === 0) {
        showAlert('Válassz ki legalább egy témakört (amelyhez már tartozik kérdés).');
        return;
    }
    if (topicAllocations.some(a => !Number.isFinite(a.percentage) || a.percentage <= 0 || a.percentage > 100)) {
        showAlert('Minden kijelölt témakörnél adj meg 1 és 100 közötti százalékot.');
        return;
    }
    const sumPct = topicAllocations.reduce((sum, a) => sum + a.percentage, 0);
    if (Math.abs(sumPct - 100) > 0.5) {
        showAlert(`A témakörök százalékos arányának összege 100% kell legyen (jelenleg ${Math.round(sumPct)}%). Használd az "Egyenlő % elosztás" gombot vagy igazítsd a számokat.`);
        return;
    }

    const button = document.getElementById('createPracticeTestBtn');
    button.disabled = true;
    try {
        const result = await createStudentPracticeTest({ totalQuestions, topicAllocations });
        showAlert(`${result.message} ${result.questionCount} kérdés került bele.`, 'success');
        await loadTests();
        await openTest(result.test.id);
    } catch (error) {
        showAlert(error.message);
    } finally {
        button.disabled = false;
    }
});

document.getElementById('practiceTopicSelect').addEventListener('change', event => {
    if (event.target.value) {
        loadTopicMaterials(event.target.value, 'topicMaterialsList', false);
    } else {
        document.getElementById('topicMaterialsList').replaceChildren();
    }
});

document.getElementById('materialTopicSelect').addEventListener('change', event => {
    if (event.target.value) {
        loadTopicMaterials(event.target.value, 'teacherTopicMaterialsList', true);
    } else {
        document.getElementById('teacherTopicMaterialsList').replaceChildren();
    }
});

document.getElementById('loadTopicPracticeBtn').addEventListener('click', loadTopicPracticeQuestions);

document.getElementById('uploadMaterialBtn').addEventListener('click', async () => {
    const topicId = document.getElementById('materialTopicSelect').value;
    const file = document.getElementById('materialFile').files[0];
    if (!topicId || !file) {
        showAlert('Válassz témakört és tananyagot.');
        return;
    }

    const formData = new FormData();
    formData.append('file', file);
    formData.append('title', document.getElementById('materialTitle').value.trim());
    const button = document.getElementById('uploadMaterialBtn');
    button.disabled = true;
    try {
        const result = await uploadTopicMaterial(topicId, formData);
        showAlert(result.message, 'success');
        document.getElementById('materialFile').value = '';
        document.getElementById('materialTitle').value = '';
        await loadTopicMaterials(topicId, 'teacherTopicMaterialsList', true);
    } catch (error) {
        showAlert(error.message);
    } finally {
        button.disabled = false;
    }
});

document.getElementById('createGroupBtn').addEventListener('click', async () => {
    const nameInput = document.getElementById('newGroupName');
    const name = nameInput.value.trim();
    if (!name) {
        showAlert('Add meg a csoport nevét.');
        return;
    }
    try {
        await createGroup(name);
        nameInput.value = '';
        await loadGroups();
        showAlert('Csoport létrehozva.', 'success');
    } catch (error) {
        showAlert(error.message);
    }
});

document.getElementById('joinGroupBtn').addEventListener('click', async () => {
    const input = document.getElementById('groupJoinCode');
    const joinCode = input.value.trim().toUpperCase();
    if (!joinCode) {
        showAlert('Add meg a tanártól kapott csoportkódot.');
        return;
    }
    const button = document.getElementById('joinGroupBtn');
    button.disabled = true;
    try {
        const result = await joinGroupByCode(joinCode);
        input.value = '';
        showAlert(result.message, 'success');
        await Promise.all([loadStudentGroups(), loadGroupInvitations(), loadTests()]);
    } catch (error) {
        showAlert(error.message);
    } finally {
        button.disabled = false;
    }
});

// ======== TESZT IMPORT (DOCX/PDF + KÉP ALAPÚ SZKENNELÉS) ========
let importToken = null;
const importResult = document.getElementById('importResult');
const importQuestionsEl = document.getElementById('importQuestions');

function resetImportView() {
    importToken = null;
    importResult.classList.add('hidden');
    importQuestionsEl.replaceChildren();
    document.getElementById('importScanPreviewBox').classList.add('hidden');
    document.getElementById('importScanPreviewBox').replaceChildren();
    document.getElementById('importFile').value = '';
    document.getElementById('scanImportFile').value = '';
    document.getElementById('scanImportRawText').value = '';
    document.getElementById('baremFile').value = '';
    document.getElementById('importTestType').value = 'PRACTICE';
    document.getElementById('importAllowBreak').checked = false;
}

function createImportOptionRow(opt = { text: '', isCorrect: false }) {
    const row = document.createElement('div');
    row.className = 'form-row';
    const txtInput = document.createElement('input');
    txtInput.type = 'text';
    txtInput.className = 'import-opt-text';
    txtInput.placeholder = 'Válaszlehetőség';
    txtInput.value = opt.text || '';
    txtInput.style.width = '100%';
    const label = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'import-opt-correct';
    cb.checked = !!opt.isCorrect;
    label.append(cb, document.createTextNode(' Helyes'));
    const removeOptBtn = document.createElement('button');
    removeOptBtn.type = 'button';
    removeOptBtn.className = 'option-remove';
    removeOptBtn.textContent = '×';
    removeOptBtn.title = 'Opció törlése';
    removeOptBtn.addEventListener('click', () => row.remove());
    row.append(txtInput, label, removeOptBtn);
    return row;
}

function renderImportPreview(preview, isImageScan = false) {
    const importCatSelect = document.getElementById('importCategory');
    if (importCatSelect && !importCatSelect.value && categoryList.length > 0) {
        importCatSelect.value = String(categoryList[0].id);
    }

    const previousTopicIds = Array.from(
        document.querySelectorAll('#importQuestions .import-topic-options'),
        options => getSelectedTopicIds(options),
    );
    document.getElementById('importTitle').value = preview.title || '';
    document.getElementById('importDesc').value = preview.description || '';
    document.getElementById('importTime').value = preview.timeLimitMinutes ? preview.timeLimitMinutes : '';

    const scanPreviewBox = document.getElementById('importScanPreviewBox');
    scanPreviewBox.replaceChildren();
    if (isImageScan && preview.fileUrl) {
        const img = document.createElement('img');
        img.src = getUploadUrl(preview.fileUrl);
        img.alt = 'Feltöltött tesztlap képe';
        img.style.maxWidth = '100%';
        img.style.maxHeight = '320px';
        img.style.borderRadius = '10px';
        img.style.border = '1px solid #ddd';
        scanPreviewBox.appendChild(img);
        scanPreviewBox.classList.remove('hidden');
    } else {
        scanPreviewBox.classList.add('hidden');
    }

    importQuestionsEl.replaceChildren();

    preview.questions.forEach((q, index) => {
        const block = document.createElement('div');
        block.className = 'question-block import-question';
        block.dataset.num = q.num;

        const head = document.createElement('div');
        head.className = 'editor-questions-header';
        const qLabel = document.createElement('label');
        qLabel.style.fontWeight = '700';
        qLabel.style.color = '#696bd2';
        qLabel.textContent = `Kérdés ${q.num}:`;
        const delQBtn = document.createElement('button');
        delQBtn.type = 'button';
        delQBtn.className = 'btn btn-sm btn-danger';
        delQBtn.textContent = 'Kérdés törlése';
        delQBtn.addEventListener('click', () => block.remove());
        head.append(qLabel, delQBtn);
        block.appendChild(head);

        const ta = document.createElement('textarea');
        ta.className = 'import-q-text';
        ta.value = q.text;
        ta.rows = 2;
        ta.style.width = '100%';
        block.appendChild(ta);

        const expInput = document.createElement('input');
        expInput.type = 'text';
        expInput.className = 'import-q-explanation';
        expInput.placeholder = 'Magyarázat (opcionális)';
        expInput.value = q.explanation || '';
        expInput.style.width = '100%';
        expInput.style.marginTop = '8px';
        block.appendChild(expInput);

        const topicPicker = document.createElement('fieldset');
        topicPicker.className = 'import-topic-picker';
        const topicLabel = document.createElement('legend');
        topicLabel.textContent = 'Kérdés témaköre';
        const topicHint = document.createElement('p');
        topicHint.className = 'import-topic-hint';
        topicHint.textContent = 'Kattints a témakörökre a kijelöléshez. Többet is választhatsz.';
        const topicOptions = document.createElement('div');
        topicOptions.className = 'import-topic-options';
        renderImportTopicOptions(
            topicOptions,
            document.getElementById('importCategory').value,
            q.topicIds?.length ? q.topicIds : previousTopicIds[index] || [],
        );
        topicPicker.append(topicLabel, topicHint, topicOptions);
        block.appendChild(topicPicker);

        const optionsWrap = document.createElement('div');
        optionsWrap.className = 'import-options-wrap';
        q.options.forEach(opt => {
            optionsWrap.appendChild(createImportOptionRow(opt));
        });
        block.appendChild(optionsWrap);

        const addOptBtn = document.createElement('button');
        addOptBtn.type = 'button';
        addOptBtn.className = 'btn btn-sm btn-secondary';
        addOptBtn.textContent = '+ Opció';
        addOptBtn.addEventListener('click', () => optionsWrap.appendChild(createImportOptionRow()));
        block.appendChild(addOptBtn);

        importQuestionsEl.appendChild(block);
    });
}

function renderImportTopicOptions(container, categoryId, selectedIds = []) {
    renderSearchableTopicPicker(container, categoryId, selectedIds);
}

function collectImportData() {
    const questions = [];
    document.querySelectorAll('#importQuestions .import-question').forEach(block => {
        const text = block.querySelector('.import-q-text').value.trim();
        const explanationEl = block.querySelector('.import-q-explanation');
        const explanation = explanationEl ? explanationEl.value.trim() : '';
        const opts = [];
        block.querySelectorAll('.form-row').forEach(row => {
            const t = row.querySelector('.import-opt-text');
            const c = row.querySelector('.import-opt-correct');
            if (t && t.value.trim()) {
                opts.push({ text: t.value.trim(), isCorrect: c ? c.checked : false });
            }
        });
        if (text && opts.length >= 2) {
            questions.push({
                text,
                explanation: explanation || null,
                options: opts,
                topicIds: getSelectedTopicIds(block.querySelector('.import-topic-options')),
            });
        }
    });
    return {
        title: document.getElementById('importTitle').value.trim(),
        description: document.getElementById('importDesc').value.trim(),
        timeLimitMinutes: document.getElementById('importTime').value ? Number(document.getElementById('importTime').value) : null,
        categoryId: Number(document.getElementById('importCategory').value),
        testType: document.getElementById('importTestType').value,
        allowBreak: document.getElementById('importAllowBreak').checked,
        questions,
    };
}

document.getElementById('importBtn').addEventListener('click', async () => {
    const fileInput = document.getElementById('importFile');
    const file = fileInput.files && fileInput.files[0];
    if (!file) { showAlert('Válassz egy tesztfájlt (docx/pdf).'); return; }
    const formData = new FormData();
    formData.append('file', file);
    try {
        if (categoryList.length === 0) await loadCategories();
        const data = await uploadTestFile(formData);
        importToken = data.preview.token;
        renderImportPreview(data.preview, false);
        importResult.classList.remove('hidden');
        showAlert(data.message, 'success');
    } catch (error) {
        showAlert(error.message);
    }
});

document.getElementById('scanImportBtn').addEventListener('click', async () => {
    const fileInput = document.getElementById('scanImportFile');
    const file = fileInput.files && fileInput.files[0];
    if (!file) { showAlert('Válassz egy képet (JPG/PNG/WEBP) a tesztlapról.'); return; }
    const formData = new FormData();
    formData.append('file', file);
    formData.append('rawText', document.getElementById('scanImportRawText').value);
    try {
        if (categoryList.length === 0) await loadCategories();
        const data = await uploadScanTestFile(formData);
        importToken = data.preview.token;
        renderImportPreview(data.preview, true);
        importResult.classList.remove('hidden');
        showAlert(data.message, 'success');
    } catch (error) {
        showAlert(error.message);
    }
});

document.getElementById('baremBtn').addEventListener('click', async () => {
    if (!importToken) { showAlert('Előbb töltsd fel a tesztet.'); return; }
    const fileInput = document.getElementById('baremFile');
    const file = fileInput.files && fileInput.files[0];
    if (!file) { showAlert('Válassz egy javítókulcs fájlt.'); return; }
    const formData = new FormData();
    formData.append('file', file);
    try {
        const data = await uploadAnswerKey(importToken, formData);
        const isImg = !document.getElementById('importScanPreviewBox').classList.contains('hidden');
        renderImportPreview(data.preview, isImg);
        showAlert(data.message, 'success');
    } catch (error) {
        showAlert(error.message);
    }
});

document.getElementById('importCategory').addEventListener('change', event => {
    document.querySelectorAll('#importQuestions .import-topic-options').forEach(options => {
        renderImportTopicOptions(options, event.target.value, getSelectedTopicIds(options));
    });
});

document.getElementById('approveImportBtn').addEventListener('click', async () => {
    if (!importToken) { showAlert('Előbb töltsd fel a tesztet.'); return; }
    const data = collectImportData();
    if (!data.categoryId) { showAlert('Válassz vizsgatárgyat.'); return; }
    if (data.questions.length === 0) { showAlert('Nincs érvényes kérdés a mentésre.'); return; }
    try {
        const result = await approveImport(importToken, data);
        showAlert(result.message, 'success');
        resetImportView();
        await loadTests();
        await loadGroups();
    } catch (error) {
        showAlert(error.message);
    }
});

document.getElementById('cancelImportBtn').addEventListener('click', () => {
    resetImportView();
});

// --- INDÍTÁS ---
loadUser();
