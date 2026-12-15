import { setupPager, showPager } from './pager.js';

const ACTION_LABELS = {
    CREATE: 'Created',
    UPDATE: 'Updated',
    ARCHIVE: 'Archived',
    STAGE_EDIT: 'Staged a change',
    APPROVE_EDIT: 'Approved a change',
    REJECT_EDIT: 'Rejected a change',
};

const filters = document.getElementById('auditFilters');
const employeeFilter = document.getElementById('filterEmployee');
const patientFilter = document.getElementById('filterPatient');
const actionFilter = document.getElementById('filterAction');
const fromFilter = document.getElementById('filterFrom');
const toFilter = document.getElementById('filterTo');
const countText = document.getElementById('auditCount');
const tableBody = document.getElementById('auditRows');
const pager = document.getElementById('auditPager');

let latestRequest = 0;
let page = 0;


// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------
function startOfDay(dateText) {
    return new Date(`${dateText}T00:00`);
}

function startOfNextDay(dateText) {
    const day = startOfDay(dateText);
    day.setDate(day.getDate() + 1);
    return day;
}

function readFilters() {
    const query = new URLSearchParams();
    if (employeeFilter.value) query.set('employee_id', employeeFilter.value);
    if (patientFilter.value) query.set('patient_id', patientFilter.value);
    if (actionFilter.value) query.set('action', actionFilter.value);
    if (fromFilter.value) query.set('from', startOfDay(fromFilter.value).toISOString());
    if (toFilter.value) query.set('to', startOfNextDay(toFilter.value).toISOString());
    return query;
}

async function fillFilterChoices() {
    const response = await apiFetch('/audit/employees');
    const employees = await response.json();
    for (const employee of employees) {
        employeeFilter.append(new Option(`${employee.username} (${employee.role})`, employee.id));
    }
    for (const [action, label] of Object.entries(ACTION_LABELS)) {
        actionFilter.append(new Option(label, action));
    }
}


// ---------------------------------------------------------------------------
// Table
// ---------------------------------------------------------------------------
function formatTime(timestamp) {
    return new Date(timestamp).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function appliesTo(log) {
    const targets = [];
    if (log.edit_id) targets.push(`Staged change ${log.edit_id}`);
    if (log.record_id) targets.push(`Record ${log.record_id}`);
    return targets.join(', ') || 'Patient';
}

function showLogs(logs, total, pageSize) {
    tableBody.replaceChildren();
    for (const log of logs) {
        const row = tableBody.insertRow();
        row.insertCell().textContent = formatTime(log.timestamp);
        row.insertCell().textContent = log.employee;
        row.insertCell().textContent = log.role;
        row.insertCell().textContent = ACTION_LABELS[log.action] || log.action;
        row.insertCell().textContent = log.patient_id;
        row.insertCell().textContent = appliesTo(log);
    }

    if (total === 0) {
        countText.textContent = 'No entries match these filters.';
    } else {
        countText.textContent = `${total} ${total === 1 ? 'entry' : 'entries'}, newest first`;
    }
    showPager(pager, page, pageSize, total);
}

async function loadLogs() {
    latestRequest += 1;
    const thisRequest = latestRequest;
    const query = readFilters();
    query.set('page', page);

    try {
        const response = await apiFetch(`/audit/logs?${query}`);
        if (!response.ok) throw new Error('Request failed');
        const { logs, total, page_size: pageSize } = await response.json();
        if (thisRequest === latestRequest) showLogs(logs, total, pageSize);
    } catch (error) {
        if (thisRequest !== latestRequest) return;
        tableBody.replaceChildren();
        pager.hidden = true;
        countText.textContent = 'Could not load the audit log.';
    }
}

function loadFirstPage() {
    page = 0;
    return loadLogs();
}

function changePage(step) {
    page += step;
    return loadLogs();
}


// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
async function start() {
    document.getElementById('signOutBtn').addEventListener('click', signOut);

    const user = await requireLogin();
    if (!user) return;
    if (user.role !== 'Developer') {
        window.location.href = 'homePage.html';
        return;
    }
    document.getElementById('userInfo').textContent = `${user.username}  ·  ${user.role}`;

    await fillFilterChoices();
    setupPager(pager, changePage);
    filters.addEventListener('input', loadFirstPage);
    filters.addEventListener('reset', () => setTimeout(loadFirstPage));
    filters.addEventListener('submit', (event) => event.preventDefault());
    await loadLogs();
}

start();
