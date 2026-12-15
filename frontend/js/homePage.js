// ByteView main page: patients, the 3D mouth, symptom entry and history.
//
// Talks to the Flask API (same origin) through apiFetch() from auth.js, which
// adds the signed-in user's token:
//     GET  /auth/me                         who is signed in (role)
//     GET  /symptoms                        the symptom list for the form
//     GET  /patients/search[?patient_id=]   patients (no filter = all, up to 200)
//     POST /patients/register               new patient
//     GET  /record/<patient_id>             current record of every tooth
//     GET  /patients/<patient_id>/history   every record, old and current
//     POST /record/<patient_id>/symptoms    add a change (Dentist: saved;
//                                           Dental Assistant: staged for review)
//     GET  /record/<patient_id>/staged      this patient's staged edits, reviewed or not
//     GET  /review/staging/queue            every staged edit (Dentist only)
//     POST /review/<edit_id>/approve|reject decide on a staged edit (Dentist only)
//
// The 3D mouth (mouth3d.js) does the picking; this file listens for its
// 'mouth-selection' event and colours the teeth through window.byteviewMouth.

import { toothName, STATUS_STYLE, SELECTED_COLOR } from './mouth3d.js';
import { renderSymptomChart } from './symptomChart.js';
import { setupPager, showPager, validPage } from './pager.js';


// ---------------------------------------------------------------------------
// How a tooth's current record turns into a colour. Edit freely: the first
// rule that matches wins, so the most serious status goes first.
// ---------------------------------------------------------------------------
const STATUS_RULES = [
    // MISS only exists once database/migrations/002_missing_tooth_symptom.sql has been run
    { status: 'missing', codes: ['MISS'] },
    { status: 'damaged', codes: ['CARS', 'FRAC', 'LOST', 'LOOS', 'SWEL'], gumDecayAtLeast: 7 },
    { status: 'pain',    codes: ['SENS', 'TACH', 'PAIN'] },
    { status: 'plaque',  codes: ['DISC', 'GING', 'BLED', 'POCK'], gumDecayAtLeast: 3 },
];
// Symptoms about the mouth as a whole rather than one tooth (grouped separately in the form)
const WHOLE_MOUTH_CODES = ['BADB', 'DRYM', 'JAWP'];

// Everyday words that quick entry should understand, on top of the codes and
// the symptom names from the database. Add more freely (lowercase).
const SYMPTOM_ALIASES = {
    cavity: 'CARS', cavities: 'CARS', decay: 'CARS', caries: 'CARS',
    crack: 'FRAC', cracked: 'FRAC', fracture: 'FRAC', chipped: 'FRAC',
    filling: 'LOST', crown: 'LOST', restoration: 'LOST',
    abscess: 'SWEL', swelling: 'SWEL', swollen: 'SWEL', infection: 'SWEL',
    bleeding: 'BLED', bleed: 'BLED',
    bop: 'BLED', 'bleeding on probing': 'BLED',          // acronym from the SRS symptoms document
    cal: 'POCK', 'clinical attachment loss': 'POCK', 'attachment loss': 'POCK',   // ditto
    'bad breath': 'BADB', halitosis: 'BADB',
    tmj: 'JAWP', grinding: 'JAWP', clenching: 'JAWP', bruxism: 'JAWP',
    xerostomia: 'DRYM', 'dry mouth': 'DRYM',
    recession: 'POCK', pocket: 'POCK', pockets: 'POCK',
    stain: 'DISC', stained: 'DISC', staining: 'DISC',
    sensitive: 'SENS', ache: 'TACH',
    missing: 'MISS', extracted: 'MISS', absent: 'MISS',
};

const CLINICAL_ROLES = ['Dentist', 'Dental Assistant'];
const PAGE_SIZE = 10;               // patients shown in the list at a time
const PATIENT_LIMIT = 200;          // the most /patients/search returns
const QUEUE_PAGE_SIZE = 3;
const HISTORY_PAGE_SIZE = 5;
const PANELS_KEY = 'byteview-panels';
const PATIENT_KEY = 'byteview-patient';


// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const mouth = window.byteviewMouth || null;      // null if the browser can't do 3D
const state = {
    me: null,
    symptoms: new Map(),        // code -> { shorthand, formal_name, description }
    patients: [],               // everything /patients/search returned
    shown: [],                  // the patients the list is showing (all pages)
    page: 0,                    // which page of 10 is on screen
    queuePage: 0,
    historyPage: 0,
    patient: null,
    records: [],                // current records (one per tooth, null = whole mouth)
    history: [],                // all records, old and current
    pending: [],                // staged edits for this patient, waiting for review
    reviewed: [],               // staged edits for this patient, approved or rejected
    queue: [],                  // staged edits for every patient (Dentist only)
    rejecting: null,            // the staged edit the reject dialog is open for
    editing: null,              // the staged edit the change dialog is open for (null = a new change)
    selection: { teeth: [], wholeMouth: false },
    loadToken: 0,
};
const $ = (id) => document.getElementById(id);


// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

// Build DOM without innerHTML, so names and notes can never inject markup.
function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === 'class') node.className = v;
        else if (k === 'style') Object.assign(node.style, v);
        else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
        else if (k.startsWith('--')) node.style.setProperty(k, v);
        else node.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) {
        if (c === null || c === undefined || c === false) continue;
        node.append(c instanceof Node ? c : String(c));
    }
    return node;
}

// Like node.replaceChildren(), but skips null/undefined/false (replaceChildren
// would print them as text) and accepts nested arrays.
function put(node, ...children) {
    node.replaceChildren(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
    return node;
}

async function api(path, options = {}) {
    const opts = { ...options, headers: { ...(options.headers || {}) } };
    if (opts.body !== undefined && typeof opts.body !== 'string') {
        opts.body = JSON.stringify(opts.body);
        opts.headers['Content-Type'] = 'application/json';
    }
    let res;
    try {
        res = await apiFetch(path, opts);
    } catch (e) {
        throw new Error('Could not reach the ByteView server.');
    }
    if (res.status === 401) {                       // session expired
        window.location.href = 'login.html';
        throw new Error('Signed out');
    }
    let data = null;
    try { data = await res.json(); } catch (e) { /* not JSON (e.g. a 404 page) */ }
    if (!res.ok) {
        const msg = (data && data.error) || (res.status === 404 ? 'Not found' : `Request failed (${res.status})`);
        throw new Error(msg);
    }
    return data;
}

// The API sends UTC timestamps; some have no offset, so treat those as UTC.
function parseTime(iso) {
    if (!iso) return null;
    return new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : iso + 'Z');
}
const dateTimeFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
function formatTime(iso) { const d = parseTime(iso); return d ? dateTimeFmt.format(d) : ''; }
function formatDob(iso) { return iso ? dateFmt.format(new Date(iso + 'T00:00:00Z')) : ''; }

function fullName(p) { return `${p.first_name || ''} ${p.last_name || ''}`.trim() || `Patient ${p.patient_id}`; }
function symptomName(code) { return state.symptoms.get(code)?.formal_name || code; }
function targetLabel(n) { return n === null || n === undefined ? 'Whole mouth' : `#${n} ${toothName(n)}`; }

function statusOf(record) {
    if (!record) return 'healthy';
    const codes = record.symptom_codes || [];
    const decay = record.gum_decay;
    for (const rule of STATUS_RULES) {
        if (codes.some((c) => rule.codes.includes(c))) return rule.status;
        if (rule.gumDecayAtLeast !== undefined && decay !== null && decay !== undefined && decay >= rule.gumDecayAtLeast) return rule.status;
    }
    return 'healthy';
}
function swatchOf(status) { return STATUS_STYLE[status]?.swatch || STATUS_STYLE.healthy.swatch; }

function currentRecord(tooth) {
    return state.records.find((r) => (r.tooth_number ?? null) === (tooth ?? null)) || null;
}
function pendingFor(tooth) {
    return state.pending.filter((e) => (e.tooth_number ?? null) === (tooth ?? null));
}

function swatch(status, extra = '') {
    return el('span', { class: 'sw ' + extra, '--swatch': swatchOf(status), 'aria-hidden': 'true' });
}
function statusChip(status, pending = false) {
    return el('span', { class: 'chip status' + (pending ? ' pending' : ''), '--swatch': swatchOf(status) },
        swatch(status), STATUS_STYLE[status]?.label || status);
}

function describeRecord(r) {
    const parts = [];
    if (r.symptom_codes?.length) parts.push(r.symptom_codes.map(symptomName).join(', '));
    if (r.gum_decay !== null && r.gum_decay !== undefined) parts.push(`Gum decay ${Number(r.gum_decay).toFixed(1)}`);
    return parts.join(' · ');
}

// One line per thing recorded: symptoms, gum decay, notes
function recordDetails(r, { withNotes = true } = {}) {
    const out = [];
    if (r.symptom_codes?.length) {
        out.push(el('div', { class: 'chips' }, r.symptom_codes.map((c) =>
            el('span', { class: 'chip', title: state.symptoms.get(c)?.description || '' }, symptomName(c)))));
    }
    if (r.gum_decay !== null && r.gum_decay !== undefined) out.push(el('p', {}, `Gum decay ${Number(r.gum_decay).toFixed(1)} / 10`));
    if (withNotes && r.symptom_notes) out.push(el('p', { class: 'notes' }, r.symptom_notes));
    return out;
}


// ---------------------------------------------------------------------------
// Collapsible side columns
// ---------------------------------------------------------------------------
function setupPanels() {
    const ws = $('workspace');
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(PANELS_KEY)) || {}; } catch (e) { /* ignore */ }
    for (const side of ['left', 'right']) ws.dataset[side] = saved[side] === 'closed' ? 'closed' : 'open';
    syncToggles();

    document.querySelectorAll('[data-toggle]').forEach((btn) => btn.addEventListener('click', () => {
        const side = btn.dataset.toggle;
        ws.dataset[side] = ws.dataset[side] === 'closed' ? 'open' : 'closed';
        try { localStorage.setItem(PANELS_KEY, JSON.stringify({ left: ws.dataset.left, right: ws.dataset.right })); } catch (e) { /* ignore */ }
        syncToggles();
        // move focus to the matching button on the other state, so keyboard users don't get lost
        const next = document.querySelector(ws.dataset[side] === 'closed'
            ? `.panel-rail[data-toggle="${side}"]` : `.panel-toggle[data-toggle="${side}"]`);
        if (next) next.focus();
    }));

    function syncToggles() {
        for (const side of ['left', 'right']) {
            const open = ws.dataset[side] !== 'closed';
            document.querySelectorAll(`[data-toggle="${side}"]`).forEach((b) => b.setAttribute('aria-expanded', String(open)));
        }
    }
}


// ---------------------------------------------------------------------------
// Legend: built from the same colours the 3D mouth uses
// ---------------------------------------------------------------------------
function renderLegend() {
    const rulesText = (status) => {
        const rule = STATUS_RULES.find((r) => r.status === status);
        if (!rule) return 'No symptoms recorded, or gum decay below the gums & plaque threshold.';
        const names = rule.codes.map((c) => state.symptoms.has(c) ? symptomName(c) : c);
        return 'Any of: ' + names.join(', ') + (rule.gumDecayAtLeast !== undefined ? `; or gum decay ≥ ${rule.gumDecayAtLeast}` : '');
    };
    const legend = $('legend');
    put(legend, 
        ...['healthy', 'plaque', 'pain', 'damaged', 'missing'].map((s) =>
            el('li', { title: rulesText(s) }, swatch(s), STATUS_STYLE[s].label)),
        el('li', { title: 'Selected teeth keep their colour and get a blue outline.' },
            el('span', { class: 'sw outline', '--sel': SELECTED_COLOR, 'aria-hidden': 'true' }), 'Selected'),
        el('li', { title: 'A change waiting for a dentist to approve it. The tooth pulses.' },
            el('span', { class: 'sw pending', '--swatch': '#ffffff', 'aria-hidden': 'true' }), 'Pending review'),
    );
}


// ---------------------------------------------------------------------------
// Patients
// ---------------------------------------------------------------------------
async function loadPatients() {
    $('patientMeta').textContent = 'Loading patients…';
    try {
        state.patients = await api('/patients/search');
        showPatients(state.patients, state.patients.length >= PATIENT_LIMIT
            ? 'Showing the first 200 patients. Search to find others.' : null);
    } catch (e) {
        $('patientMeta').textContent = '';
        put($('patientList'), el('li', {}, el('p', { class: 'notice error' }, 'Could not load patients: ' + e.message)));
    }
}

// Show a new list of patients, starting on the page with the open patient (or page 1).
function showPatients(list, note) {
    state.shown = list;
    state.listNote = note || null;
    const i = state.patient ? list.findIndex((p) => p.patient_id === state.patient.patient_id) : -1;
    state.page = i >= 0 ? Math.floor(i / PAGE_SIZE) : 0;
    renderPatientPage();
}

// Only PAGE_SIZE rows are ever on the page, however many patients there are.
function renderPatientPage() {
    const list = state.shown;
    state.page = validPage(state.page, PAGE_SIZE, list.length);
    const start = state.page * PAGE_SIZE;
    const rows = list.slice(start, start + PAGE_SIZE);

    $('patientMeta').textContent = state.listNote || `${list.length} patient${list.length === 1 ? '' : 's'}`;
    showPager($('patientPager'), state.page, PAGE_SIZE, list.length);

    put($('patientList'), ...rows.map((p) => el('li', {},
        el('button', {
            type: 'button',
            class: 'patient-row' + (p.is_active === false ? ' inactive' : ''),
            'aria-current': state.patient && state.patient.patient_id === p.patient_id ? 'true' : null,
            onclick: () => { selectPatient(p); leaveQueue(); },
        },
            el('span', { class: 'name' }, fullName(p)),
            el('span', { class: 'meta' }, `ID ${p.patient_id} · Born ${formatDob(p.dob)}${p.is_active === false ? ' · Inactive' : ''}`),
        ))));
}

async function searchPatients(event) {
    event.preventDefault();
    const idText = $('searchId').value.trim();
    const name = $('searchName').value.trim().toLowerCase();
    let list = state.patients;

    if (idText) {
        if (!/^\d+$/.test(idText)) { $('patientMeta').textContent = 'Patient ID is a number.'; return; }
        list = list.filter((p) => String(p.patient_id) === idText);
        if (!list.length) {                          // not in the first 200: ask the server
            try { list = await api(`/patients/search?patient_id=${idText}`); } catch (e) { list = []; }
        }
    }
    if (name) {
        const words = name.split(/\s+/);
        let matches = list.filter((p) => words.every((w) => fullName(p).toLowerCase().includes(w)));
        if (!matches.length && !idText && state.patients.length >= PATIENT_LIMIT) {
            // The server only matches whole first/last names (they are stored hashed).
            const q = words.length > 1
                ? [`first_name=${encodeURIComponent(words[0])}&last_name=${encodeURIComponent(words.slice(1).join(' '))}`]
                : [`first_name=${encodeURIComponent(words[0])}`, `last_name=${encodeURIComponent(words[0])}`];
            const results = await Promise.all(q.map((qs) => api('/patients/search?' + qs).catch(() => [])));
            const seen = new Set();
            matches = results.flat().filter((p) => !seen.has(p.patient_id) && seen.add(p.patient_id));
        }
        list = matches;
    }
    showPatients(list, list.length ? null : 'No patients match.');
}

async function selectPatient(p) {
    state.patient = p;
    try { sessionStorage.setItem(PATIENT_KEY, String(p.patient_id)); } catch (e) { /* ignore */ }
    const i = state.shown.findIndex((x) => x.patient_id === p.patient_id);
    if (i >= 0) state.page = Math.floor(i / PAGE_SIZE);   // e.g. a new patient on the last page
    renderPatientPage();
    $('mouthPatient').textContent = `${fullName(p)} · ID ${p.patient_id}`;
    if (mouth) mouth.clearSelection();
    state.records = []; state.history = []; state.pending = []; state.reviewed = [];
    state.historyPage = 0;
    renderDetails();
    $('patientCard').querySelector('.hint')?.replaceWith(el('p', { class: 'hint' }, 'Loading records…'));
    await loadPatientData();
}

async function loadPatientData() {
    const p = state.patient;
    if (!p) return;
    const token = ++state.loadToken;                   // ignore answers for a patient we've left
    try {
        const [records, history, stagedEdits] = await Promise.all([
            api(`/record/${p.patient_id}`),
            api(`/patients/${p.patient_id}/history`),
            api(`/record/${p.patient_id}/staged`),
        ]);
        if (token !== state.loadToken) return;
        state.records = records;
        state.history = history;
        state.pending = stagedEdits.filter((e) => e.status === 'Staged');
        state.reviewed = stagedEdits.filter((e) => e.status !== 'Staged');
        state.loadError = null;
    } catch (e) {
        if (token !== state.loadToken) return;
        state.loadError = e.message;
    }
    paintMouth();
    renderDetails();
}

function paintMouth() {
    if (!mouth) return;
    mouth.ready.then(() => {
        const statuses = {};
        for (let n = 1; n <= 32; n++) {
            const r = currentRecord(n);
            if (r) statuses[n] = statusOf(r);
            const pend = pendingFor(n);
            const lines = [];
            if (r) lines.push(describeRecord(r));
            if (pend.length) lines.push(`Pending: ${describeRecord(pend[pend.length - 1].edit_payload || {}) || 'change'}`);
            mouth.setToothDetail(n, lines.filter(Boolean).join('\n') || null);
        }
        mouth.setStatuses(statuses);
        mouth.setPendingTeeth(state.pending.map((e) => e.tooth_number).filter((n) => n));
    }).catch(() => { /* the viewer shows its own error */ });
}


// ---------------------------------------------------------------------------
// Staging queue (Dentist only)
// ---------------------------------------------------------------------------
function isDentist() { return state.me?.role === 'Dentist'; }

function showRightView(view) {
    $('queueView').hidden = view !== 'queue';
    $('detailsView').hidden = view !== 'details';
    $('symptomChart').hidden = view !== 'chart';
    $('showQueueBtn').setAttribute('aria-pressed', String(view === 'queue'));
    $('showDetailsBtn').setAttribute('aria-pressed', String(view === 'details'));
    $('showChartBtn').setAttribute('aria-pressed', String(view === 'chart'));
}

function leaveQueue() {
    if (!$('queueView').hidden) showRightView('details');
}

async function setupQueue() {
    $('viewTabs').hidden = false;
    $('showQueueBtn').addEventListener('click', () => showRightView('queue'));
    $('showDetailsBtn').addEventListener('click', () => showRightView('details'));
    $('showChartBtn').addEventListener('click', () => showRightView('chart'));
    $('rejectForm').addEventListener('submit', submitRejection);
    window.addEventListener('focus', loadQueue);      // pick up changes staged while away
    showRightView('queue');
    await loadQueue();
}

async function loadQueue() {
    try {
        state.queue = await api('/review/staging/queue');
        const hasNewPatient = state.queue.some((edit) => !state.patients.some((p) => p.patient_id === edit.patient_id));
        const listIsComplete = state.patients.length < PATIENT_LIMIT;
        if (hasNewPatient && listIsComplete) await loadPatients();   // an assistant added them while this page was open
        renderQueue();
    } catch (e) {
        $('queueMessage').textContent = 'Could not load the staging queue: ' + e.message;
    }
}

function renderQueue() {
    const count = state.queue.length;
    $('showQueueBtn').textContent = `Queue (${count})`;
    $('queueMessage').textContent = count
        ? 'Changes staged by dental assistants, oldest first.'
        : 'Nothing is waiting for review.';

    state.queuePage = validPage(state.queuePage, QUEUE_PAGE_SIZE, count);
    const start = state.queuePage * QUEUE_PAGE_SIZE;
    put($('queueList'), state.queue.slice(start, start + QUEUE_PAGE_SIZE).map(queueCard));
    showPager($('queuePager'), state.queuePage, QUEUE_PAGE_SIZE, count);
}

function queueCard(edit) {
    const current = edit.current_record;

    return el('li', { class: 'queue-card' },
        el('p', { class: 'queue-title' }, fullName(edit.patient)),
        el('p', {}, targetLabel(edit.tooth_number)),
        el('p', { class: 'queue-meta' }, `Staged by ${edit.staged_by}, ${formatTime(edit.timestamp)}`),
        edit.editor ? el('p', { class: 'queue-meta' }, `Edited by ${edit.editor}`) : null,
        el('h4', {}, 'Current record'),
        current ? recordDetails(current) : el('p', {}, 'Nothing recorded.'),
        el('h4', {}, 'Proposed record'),
        recordDetails(edit.edit_payload),
        el('div', { class: 'queue-actions' },
            el('button', { type: 'button', class: 'confirmbtn secondary', onclick: () => showInMouth(edit) }, 'Show'),
            el('button', { type: 'button', class: 'confirmbtn secondary', onclick: () => openEditDialog(edit) }, 'Edit'),
            el('button', { type: 'button', class: 'confirmbtn secondary', onclick: () => openRejectDialog(edit) }, 'Reject'),
            el('button', { type: 'button', class: 'confirmbtn secondary', onclick: () => reviewChange(edit, 'approve') }, 'Approve'),
        ),
    );
}

async function showInMouth(edit) {
    if (state.patient?.patient_id !== edit.patient_id) await selectPatient(edit.patient);
    if (!mouth) return;
    if (edit.tooth_number === null) mouth.selectWholeMouth(true);
    else mouth.selectTeeth([edit.tooth_number]);
}

function openEditDialog(edit) {
    state.editing = edit;
    $('changeTitle').textContent = 'Edit staged change';
    put($('changeTarget'),
        targetLabel(edit.tooth_number),
        el('span', { class: 'hint' }, `  ·  ${fullName(edit.patient)}`));
    $('changeMode').textContent = `Starts with what ${edit.staged_by} proposed. Change what you need.`;
    $('mergeChoice').hidden = true;
    $('roleNote').textContent = 'This updates the proposal. It stays in the queue until you approve or reject it.';
    fillChangeForm(edit.edit_payload);
    $('changeDialog').showModal();
}

async function saveEditedChange(body) {
    const edit = state.editing;
    $('saveChangeBtn').disabled = true;
    try {
        await api(`/review/${edit.edit_id}`, { method: 'PUT', body });
    } catch (e) {
        $('changeError').textContent = 'Could not save the edit: ' + e.message;
        $('saveChangeBtn').disabled = false;
        return;
    }
    $('changeDialog').close();
    await Promise.all([loadQueue(), loadPatientData()]);
    $('queueMessage').textContent = `Edited: ${targetLabel(edit.tooth_number)}. Approve it when you are ready.`;
}

function openRejectDialog(edit) {
    state.rejecting = edit;
    $('rejectTarget').textContent = targetLabel(edit.tooth_number);
    $('rejectReason').value = '';
    $('rejectDialog').showModal();
    $('rejectReason').focus();
}

function submitRejection(event) {
    event.preventDefault();
    const reason = $('rejectReason').value.trim() || null;
    $('rejectDialog').close();
    reviewChange(state.rejecting, 'reject', { reason });
}

async function reviewChange(edit, decision, body = {}) {
    $('queueList').querySelectorAll('button').forEach((button) => { button.disabled = true; });
    let message = `${decision === 'approve' ? 'Approved' : 'Rejected'}: ${targetLabel(edit.tooth_number)}.`;
    try {
        await api(`/review/${edit.edit_id}/${decision}`, { method: 'POST', body });
    } catch (e) {
        message = `Could not ${decision} the change: ${e.message}`;
    }
    await Promise.all([loadQueue(), loadPatientData()]);
    $('queueMessage').textContent = message;
}


// ---------------------------------------------------------------------------
// Details column
// ---------------------------------------------------------------------------
function renderDetails() {
    renderPatientCard();
    renderSelection();
    renderHistory();
    renderSymptomChart($('symptomChart'), state.patient, state.records, statusOf, (teeth) => mouth?.selectTeeth(teeth));
}

function renderPatientCard() {
    const card = $('patientCard');
    const p = state.patient;
    if (!p) {
        put(card, el('h3', {}, 'Patient'), el('p', { class: 'hint' }, 'Choose a patient from the list.'));
        return;
    }
    const counts = { plaque: 0, pain: 0, damaged: 0, missing: 0 };
    for (const r of state.records) if (r.tooth_number) { const s = statusOf(r); if (s in counts) counts[s]++; }
    const pendingTeeth = new Set(state.pending.map((e) => e.tooth_number ?? 0)).size;
    const whole = currentRecord(null);

    put(card, 
        el('h3', {}, 'Patient'),
        el('p', { class: 'patient-name' }, fullName(p)),
        el('dl', { class: 'facts' },
            el('dt', {}, 'ID'), el('dd', {}, String(p.patient_id)),
            el('dt', {}, 'Born'), el('dd', {}, formatDob(p.dob)),
            p.email ? [el('dt', {}, 'Email'), el('dd', {}, p.email)] : null,
            p.phone ? [el('dt', {}, 'Phone'), el('dd', {}, p.phone)] : null,
            p.is_active === false ? [el('dt', {}, 'Status'), el('dd', {}, 'Inactive')] : null,
        ),
        state.loadError ? el('p', { class: 'notice error' }, 'Could not load records: ' + state.loadError) : null,
        el('div', { class: 'summary' },
            Object.entries(counts).filter(([, n]) => n).map(([s, n]) =>
                el('span', { class: 'chip status', '--swatch': swatchOf(s) }, swatch(s), `${n} ${STATUS_STYLE[s].label.toLowerCase()}`)),
            pendingTeeth ? el('span', { class: 'chip status pending', '--swatch': '#ffffff' },
                el('span', { class: 'sw pending', '--swatch': '#ffffff' }), `${pendingTeeth} pending review`) : null,
            !state.loadError && !counts.plaque && !counts.pain && !counts.damaged && !counts.missing
                ? el('span', { class: 'chip status', '--swatch': swatchOf('healthy') }, swatch('healthy'), 'No tooth problems on record') : null,
        ),
        whole ? el('div', { class: 'tooth-item', '--swatch': swatchOf(statusOf(whole)), '--sel': 'transparent' },
            el('div', { class: 'title' }, 'Whole mouth'), recordDetails(whole)) : null,
    );
}

function renderSelection() {
    const box = $('selectionInfo');
    const btn = $('addChangeBtn');
    const hint = $('addChangeHint');
    const { teeth, wholeMouth } = state.selection;
    const p = state.patient;

    if (!mouth) {
        put(box, el('p', { class: 'notice' }, 'The 3D mouth could not load in this browser, so teeth can’t be selected here.'));
        btn.disabled = true; hint.textContent = '';
        return;
    }
    if (!teeth.length && !wholeMouth) {
        put(box, el('p', { class: 'hint' },
            'Click a tooth in the mouth. Ctrl/⌘-click adds more, Shift-click picks a range. Click the gums for the whole mouth.'));
    } else if (wholeMouth) {
        put(box, toothCard(null));
    } else if (teeth.length <= 4) {
        put(box, el('ul', { class: 'tooth-list' }, teeth.map((n) => el('li', {}, toothCard(n)))));
    } else {
        // many teeth: one chip each, coloured like the tooth; click one to select just that tooth
        put(box, 
            el('p', { class: 'hint' }, `${teeth.length} teeth selected. Click one to look at it alone.`),
            el('div', { class: 'chips' }, teeth.map((n) => {
                const s = statusOf(currentRecord(n));
                return el('button', {
                    type: 'button', class: 'chip tooth status' + (pendingFor(n).length ? ' pending' : ''),
                    '--swatch': swatchOf(s), title: `${targetLabel(n)} · ${STATUS_STYLE[s].label}`,
                    onclick: () => mouth.selectTeeth([n]),
                }, swatch(s), `#${n}`);
            })),
        );
    }

    const canEdit = !!p && (teeth.length > 0 || wholeMouth) && CLINICAL_ROLES.includes(state.me?.role) && !state.loadError;
    btn.disabled = !canEdit;
    hint.textContent = !p ? 'Choose a patient first.'
        : (!teeth.length && !wholeMouth) ? 'Select teeth or the whole mouth to add a change.'
        : state.me?.role === 'Dental Assistant' ? 'Your change goes to the dentist for review.'
        : '';
}

function toothCard(n) {
    const r = currentRecord(n);
    const s = statusOf(r);
    const pend = pendingFor(n);
    return el('div', { class: 'tooth-item', '--swatch': swatchOf(s), '--sel': n === null ? 'transparent' : SELECTED_COLOR },
        el('div', { class: 'title' }, swatch(s), targetLabel(n)),
        el('div', { class: 'chips' }, statusChip(s),
            pend.length ? el('span', { class: 'chip status pending', '--swatch': '#ffffff' },
                el('span', { class: 'sw pending', '--swatch': '#ffffff' }), 'Pending review') : null),
        r ? recordDetails(r) : el('p', { class: 'notes' }, 'Nothing recorded.'),
        r ? el('p', { class: 'notes' }, `Recorded ${formatTime(r.start_date)}`) : null,
    );
}

function renderHistory() {
    const list = $('historyList');
    const scope = $('historyScope');
    const { teeth, wholeMouth } = state.selection;
    if (!state.patient) { put(list); scope.textContent = ''; $('historyPager').hidden = true; return; }

    let entries = [
        ...state.history.map((r) => ({ kind: 'record', tooth: r.tooth_number ?? null, time: r.start_date, r })),
        ...state.pending.map((e) => ({ kind: 'pending', tooth: e.tooth_number ?? null, time: e.timestamp, r: e.edit_payload || {}, e })),
        ...state.reviewed.filter((e) => e.status === 'Rejected')
            .map((e) => ({ kind: 'rejected', tooth: e.tooth_number ?? null, time: e.reviewed_at, r: e.edit_payload, e })),
    ];
    if (wholeMouth) { entries = entries.filter((x) => x.tooth === null); scope.textContent = '· whole mouth'; }
    else if (teeth.length) { const set = new Set(teeth); entries = entries.filter((x) => set.has(x.tooth)); scope.textContent = '· ' + (teeth.length === 1 ? `#${teeth[0]}` : `${teeth.length} teeth`); }
    else scope.textContent = '· all teeth';
    entries.sort((a, b) => (parseTime(b.time) || 0) - (parseTime(a.time) || 0));

    state.historyPage = validPage(state.historyPage, HISTORY_PAGE_SIZE, entries.length);
    showPager($('historyPager'), state.historyPage, HISTORY_PAGE_SIZE, entries.length);
    if (!entries.length) {
        put(list, el('li', {}, el('p', { class: 'hint' }, 'Nothing recorded yet.')));
        return;
    }
    const start = state.historyPage * HISTORY_PAGE_SIZE;
    put(list, ...entries.slice(start, start + HISTORY_PAGE_SIZE).map((x) => {
        const s = statusOf(x.r);
        const replaced = x.kind === 'record' && x.r.change_date;
        const who = x.kind === 'record' ? x.r.user_id : x.e.user_id;
        const review = x.kind === 'rejected' ? x.e : state.reviewed.find((e) => e.edit_id === x.r.edit_id);
        const edit = review || x.e;
        const editor = edit?.editor;
        return el('li', { class: 'h-entry' + (replaced || x.kind === 'rejected' ? ' replaced' : '') + (x.kind === 'pending' ? ' pending' : ''), '--swatch': swatchOf(s) },
            el('div', { class: 'h-top' }, el('span', {}, targetLabel(x.tooth)), el('time', { datetime: x.time || '' }, formatTime(x.time))),
            el('div', { class: 'chips' }, statusChip(s, x.kind === 'pending'),
                (x.r.symptom_codes || []).map((c) => el('span', { class: 'chip', title: state.symptoms.get(c)?.description || '' }, symptomName(c)))),
            el('p', { class: 'h-meta' },
                x.kind === 'pending' ? el('span', { class: 'badge pending' }, 'Pending review')
                    : x.kind === 'rejected' ? el('span', { class: 'badge rejected' }, 'Rejected')
                    : replaced ? el('span', { class: 'badge muted' }, 'Replaced ' + formatTime(x.r.change_date))
                    : el('span', { class: 'badge' }, 'Current'),
                x.r.gum_decay !== null && x.r.gum_decay !== undefined ? ` · Gum decay ${Number(x.r.gum_decay).toFixed(1)}` : '',
                who && !review ? ` · ${who === state.me?.id ? 'You' : 'Staff #' + who}` : ''),
            editor && !review ? el('p', { class: 'h-meta' }, `Edited by ${editor}`) : null,
            review ? el('p', { class: 'h-meta' }, `Staged by ${review.staged_by}${editor ? ` · Edited by ${editor}` : ''} · ${review.status} by ${review.reviewer}`) : null,
            review?.reject_reason ? el('p', { class: 'reject-reason' }, `Reason: ${review.reject_reason}`) : null,
            x.r.symptom_notes ? el('p', { class: 'h-notes' }, x.r.symptom_notes) : null,
            editor ? el('div', { class: 'original-change' },
                el('h4', {}, `Originally proposed by ${edit.staged_by}`),
                recordDetails(edit.original_payload)) : null,
        );
    }));
}


// ---------------------------------------------------------------------------
// Add change (symptom data entry)
// ---------------------------------------------------------------------------
function targetsOfSelection() {
    return state.selection.wholeMouth ? [null] : [...state.selection.teeth];
}

function buildSymptomGrid() {
    const grid = $('symptomGrid');
    const all = [...state.symptoms.values()];
    const tooth = all.filter((s) => !WHOLE_MOUTH_CODES.includes(s.shorthand));
    const whole = all.filter((s) => WHOLE_MOUTH_CODES.includes(s.shorthand));
    const item = (s) => {
        const status = statusOf({ symptom_codes: [s.shorthand] });
        return el('label', { class: 'check', title: s.description },
            el('input', { type: 'checkbox', name: 'symptom', value: s.shorthand }),
            swatch(status),
            el('span', {}, s.formal_name, el('small', {}, s.shorthand)));
    };
    put(grid, 
        tooth.length && whole.length ? el('p', { class: 'group' }, 'Tooth and gum') : null,
        ...tooth.map(item),
        whole.length ? el('p', { class: 'group' }, 'Whole mouth') : null,
        ...whole.map(item),
    );
}

function openChangeDialog() {
    const targets = targetsOfSelection();
    if (!state.patient || !targets.length) return;
    const dlg = $('changeDialog');
    const single = targets.length === 1;
    const current = single ? currentRecord(targets[0]) : null;
    state.editing = null;
    $('changeTitle').textContent = isDentist() ? 'Add change' : 'Stage change';

    put($('changeTarget'), 
        single ? targetLabel(targets[0]) : `${targets.length} teeth`,
        el('span', { class: 'hint' }, `  ·  ${fullName(state.patient)}`));
    put($('changeMode'), single
        ? (current ? 'This becomes the tooth’s new record. It starts with what is recorded now: change what you need. The old record stays in History.'
                   : 'Nothing is recorded for this yet.')
        : el('span', {}, 'Teeth: ',
            ...targets.map((n, i) => [i ? ', ' : '', `#${n}`])));
    $('mergeChoice').hidden = single;
    dlg.querySelector('input[name="merge"][value="add"]').checked = true;

    fillChangeForm(current);                          // blank for several teeth
    $('roleNote').textContent = state.me.role === 'Dentist'
        ? 'You are signed in as a dentist: this is saved to the record straight away.'
        : 'You are signed in as a dental assistant: this goes to the dentist’s review queue and shows as pending until it is approved.';
    dlg.showModal();
}

function fillChangeForm(record) {
    $('changeDialog').querySelectorAll('input[name="symptom"]').forEach((cb) => {
        cb.checked = !!record?.symptom_codes?.includes(cb.value);
    });
    $('gumDecay').value = record?.gum_decay ?? '';
    $('notes').value = record?.symptom_notes || '';
    $('changeError').textContent = '';
    $('saveChangeBtn').disabled = false;
    resetQuickEntry();
}

async function saveChange(event) {
    event.preventDefault();
    const targets = state.editing ? [state.editing.tooth_number] : targetsOfSelection();
    const dlg = $('changeDialog');
    const error = $('changeError');
    const codes = [...dlg.querySelectorAll('input[name="symptom"]:checked')].map((cb) => cb.value);
    const decayText = $('gumDecay').value.trim();
    const notes = $('notes').value.trim();
    const merge = targets.length > 1 && dlg.querySelector('input[name="merge"]:checked').value === 'add';

    let decay = null;
    if (decayText !== '') {
        decay = Number(decayText);
        if (!Number.isFinite(decay) || decay < 0 || decay > 10) { error.textContent = 'Gum decay must be a number from 0 to 10.'; return; }
        decay = Math.round(decay * 10) / 10;
    }
    if (!merge && !codes.length && decay === null && !notes) {
        error.textContent = 'Choose at least one symptom, a gum decay score or a note. To record a tooth as healthy, enter gum decay 0.';
        return;
    }
    if (merge && !codes.length && decay === null && !notes) {
        error.textContent = 'Choose something to add to the selected teeth.';
        return;
    }

    if (state.editing) {
        await saveEditedChange({ symptom_codes: codes.length ? codes : null, gum_decay: decay, symptom_notes: notes || null });
        return;
    }

    const pid = state.patient.patient_id;
    $('saveChangeBtn').disabled = true;
    error.textContent = 'Saving…';
    const failed = [];
    let staged = 0;
    for (const t of targets) {
        const cur = currentRecord(t);
        let c = codes, d = decay, n = notes || null;
        if (merge && cur) {
            c = [...new Set([...(cur.symptom_codes || []), ...codes])];
            if (d === null) d = cur.gum_decay ?? null;
            if (!n) n = cur.symptom_notes || null;
        }
        const body = { tooth_number: t, symptom_codes: c.length ? c : null, gum_decay: d, symptom_notes: n };
        try {
            const result = await api(`/record/${pid}/symptoms`, { method: 'POST', body });
            if (result && result.status === 'Staged') staged++;
        } catch (e) {
            failed.push(`${targetLabel(t)}: ${e.message}`);
        }
    }
    $('saveChangeBtn').disabled = false;
    await loadPatientData();
    if (failed.length) {
        error.textContent = 'Some changes were not saved. ' + failed.join(' · ');
        return;
    }
    error.textContent = '';
    dlg.close();
    flash(staged ? `Sent ${staged} change${staged === 1 ? '' : 's'} for review.` : `Saved ${targets.length} change${targets.length === 1 ? '' : 's'}.`);
}

// short confirmation under the Add change button
function flash(message) {
    const hint = $('addChangeHint');
    hint.textContent = message;
    clearTimeout(flash.timer);
    flash.timer = setTimeout(renderSelection, 4000);
}


// ---------------------------------------------------------------------------
// Quick symptom entry: type "cars", "sens", "cras" (typo), "bleed" or
// "cavity" and Enter ticks the matching symptom. Several at once work too:
// "cars, sens frac". Tab, Enter or a comma accepts; arrows pick from the list.
// ---------------------------------------------------------------------------
const quick = { matches: [], active: -1, navigated: false };

function normalizeText(t) {
    return t.toLowerCase().replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

// Edit distance that counts a swap of two neighbouring letters as one typo ("cras" -> "cars").
function typoDistance(a, b) {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
            if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
        }
    }
    return d[a.length][b.length];
}
function isSubsequence(small, big) {
    let i = 0;
    for (const ch of big) if (ch === small[i]) i++;
    return i === small.length;
}

// Every symptom that fits what was typed, best first.
// score: 0 exact code · 1 exact name/word · 2 start of a code · 3 start of a name or word
//        4 code with one typo · 5 name with a typo, or letters of a code in order · 6 code with two typos
function findSymptoms(raw) {
    const q = normalizeText(raw);
    const qc = q.replace(/ /g, '');
    if (!qc) return [];
    const results = [];
    for (const s of state.symptoms.values()) {
        const code = s.shorthand.toLowerCase();
        const name = normalizeText(s.formal_name);
        const words = [name, ...name.split(' ').filter((w) => w.length > 2),
                       ...Object.keys(SYMPTOM_ALIASES).filter((a) => SYMPTOM_ALIASES[a] === s.shorthand)];
        let score = Infinity;
        const fit = (n) => { if (n < score) score = n; };
        if (qc === code) fit(0);
        if (words.includes(q)) fit(1);
        if (code.startsWith(qc)) fit(2);
        if (words.some((w) => w.startsWith(q))) fit(3);
        if (qc.length >= 3) {
            const d = typoDistance(qc, code);
            if (d === 1) fit(4);
            else if (d === 2 && qc.length >= 4) fit(6);
            if (qc.length < code.length && isSubsequence(qc, code)) fit(5);
        }
        if (q.length >= 4) {
            const allowed = q.length >= 7 ? 2 : 1;
            if (words.some((w) => w.length >= 4 && Math.min(typoDistance(q, w), typoDistance(q, w.slice(0, q.length))) <= allowed)) fit(5);
        }
        if (score < Infinity) results.push({ s, score });
    }
    return results.sort((a, b) => a.score - b.score || a.s.formal_name.localeCompare(b.s.formal_name));
}

// One clear winner? (Otherwise the user picks from the list.)
function clearWinner(matches, typed) {
    if (!matches.length) return null;
    const [top, next] = matches;
    if (top.score <= 1) return top;
    if (normalizeText(typed).replace(/ /g, '').length < 2) return null;
    return !next || next.score > top.score ? top : null;
}

function setupQuickEntry() {
    const input = $('symptomQuick');
    input.addEventListener('input', () => {
        quick.navigated = false;
        const typed = input.value;
        if (/[,;]/.test(typed)) {                     // a comma accepts what's before it
            const parts = typed.split(/[,;]/);
            const rest = parts.pop();
            acceptText(parts.join(' , '));
            input.value = rest.trimStart();
        }
        showSuggestions(findSymptoms(input.value).slice(0, 7));
    });
    input.addEventListener('keydown', (e) => {
        const open = !$('symptomSuggest').hidden;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            if (!quick.matches.length) return;
            e.preventDefault();
            const step = e.key === 'ArrowDown' ? 1 : -1;
            quick.active = (quick.active + step + quick.matches.length) % quick.matches.length;
            quick.navigated = true;
            renderSuggestions();
        } else if (e.key === 'Enter') {
            e.preventDefault();                       // never submits the form
            if (quick.navigated && quick.active >= 0) acceptMatch(quick.matches[quick.active], input.value);
            else acceptText(input.value);
        } else if (e.key === 'Tab' && open && input.value.trim()) {
            const winner = quick.navigated ? quick.matches[quick.active] : clearWinner(quick.matches, input.value);
            if (winner) { e.preventDefault(); acceptMatch(winner, input.value); }
        } else if (e.key === 'Escape' && (open || input.value)) {
            e.preventDefault();                       // close the list, not the whole form
            e.stopPropagation();
            input.value = '';
            showSuggestions([]);
        }
    });
    input.addEventListener('blur', () => setTimeout(() => showSuggestions([]), 120));
    $('symptomSuggest').addEventListener('mousedown', (e) => {
        const li = e.target.closest('li[data-code]');
        if (!li) return;
        e.preventDefault();                           // keep focus in the box
        acceptMatch(quick.matches.find((m) => m.s.shorthand === li.dataset.code), $('symptomQuick').value);
    });
}

function resetQuickEntry() {
    $('symptomQuick').value = '';
    quickNote('');
    showSuggestions([]);
}

function showSuggestions(matches) {
    quick.matches = matches;
    quick.active = matches.length ? 0 : -1;
    renderSuggestions();
}

function renderSuggestions() {
    const list = $('symptomSuggest');
    const input = $('symptomQuick');
    const open = quick.matches.length > 0;
    list.hidden = !open;
    input.setAttribute('aria-expanded', String(open));
    const hows = ['code', 'name', 'code', 'name', 'closest code', 'closest match', 'closest code'];
    put(list, quick.matches.map((m, i) => {
        const ticked = document.querySelector(`#symptomGrid input[value="${m.s.shorthand}"]`)?.checked;
        return el('li', {
            id: `quick-${m.s.shorthand}`, role: 'option', 'data-code': m.s.shorthand,
            'aria-selected': String(i === quick.active),
        },
            swatch(statusOf({ symptom_codes: [m.s.shorthand] })),
            el('span', {}, m.s.formal_name, ticked ? el('span', { class: 'how' }, '  · already ticked') : null),
            el('span', { class: 'how' }, hows[m.score] || ''),
            el('span', { class: 'code' }, m.s.shorthand));
    }));
    if (quick.active >= 0) input.setAttribute('aria-activedescendant', `quick-${quick.matches[quick.active].s.shorthand}`);
    else input.removeAttribute('aria-activedescendant');
}

// Turn typed text into ticked boxes: the whole text first ("bad breath"),
// otherwise word by word ("cars sens frac").
function acceptText(text) {
    if (!text.trim()) return;
    const whole = findSymptoms(text);
    const winner = clearWinner(whole, text);
    if (winner && winner.score <= 3) { acceptMatch(winner, text); return; }

    const tokens = text.split(/[\s,;/]+/).filter(Boolean);
    if (tokens.length > 1) {
        const added = [], unsure = [];
        for (const t of tokens) {
            const w = clearWinner(findSymptoms(t), t);
            if (w) added.push(tick(w.s.shorthand, t)); else unsure.push(t);
        }
        $('symptomQuick').value = unsure.join(' ');
        showSuggestions(unsure.length ? findSymptoms(unsure[0]).slice(0, 7) : []);
        quickNote([added.join(' · '), unsure.length ? `Not sure about “${unsure.join('”, “')}”: pick from the list.` : '']
            .filter(Boolean).join('  '), unsure.length > 0);
        return;
    }
    if (winner) { acceptMatch(winner, text); return; }
    if (whole.length) {
        showSuggestions(whole.slice(0, 7));
        quickNote(`Several symptoms match “${text.trim()}”: pick one with ↑ ↓ and Enter.`, true);
    } else {
        quickNote(`No symptom matches “${text.trim()}”.`, true);
    }
}

function acceptMatch(match, typed) {
    if (!match) return;
    quickNote(tick(match.s.shorthand, typed));
    $('symptomQuick').value = '';
    showSuggestions([]);
}

// Tick one symptom's box; returns what to tell the user.
function tick(code, typed) {
    const s = state.symptoms.get(code);
    const box = document.querySelector(`#symptomGrid input[value="${code}"]`);
    const label = `${s.formal_name} (${code})`;
    if (!box) return `${label} is not in the form.`;
    const corrected = normalizeText(typed || '').replace(/ /g, '') !== code.toLowerCase();
    const was = box.checked;
    box.checked = true;
    const row = box.closest('label');
    row.classList.remove('just-added');
    void row.offsetWidth;                             // restart the flash
    row.classList.add('just-added');
    row.scrollIntoView({ block: 'nearest' });
    if (was) return `${label} was already ticked.`;
    return corrected ? `“${(typed || '').trim()}” → ${label}` : `Added ${label}`;
}

function quickNote(text, warn = false) {
    const note = $('quickNote');
    note.textContent = text;
    note.classList.toggle('warn', warn);
}


// ---------------------------------------------------------------------------
// New patient
// ---------------------------------------------------------------------------
function openPatientDialog() {
    const form = $('patientForm');
    form.reset();
    $('patientError').textContent = '';
    $('patientDialog').showModal();
    $('pFirst').focus();
}

async function savePatient(event) {
    event.preventDefault();
    const error = $('patientError');
    const body = {
        first_name: $('pFirst').value.trim(),
        last_name: $('pLast').value.trim(),
        dob: $('pDob').value,
        email: $('pEmail').value.trim() || null,
        phone: $('pPhone').value.trim() || null,
    };
    if (!body.first_name || !body.last_name || !body.dob) { error.textContent = 'First name, last name and date of birth are required.'; return; }
    error.textContent = 'Saving…';
    try {
        const p = await api('/patients/register', { method: 'POST', body });
        $('patientDialog').close();
        state.patients = [...state.patients, p].sort((a, b) => a.patient_id - b.patient_id);
        $('searchForm').reset();
        showPatients(state.patients);
        selectPatient(p);
    } catch (e) {
        error.textContent = 'Could not add the patient: ' + e.message;
    }
}


// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
function wireUi() {
    setupPanels();
    renderLegend();
    $('searchForm').addEventListener('submit', searchPatients);
    $('searchForm').addEventListener('reset', () => setTimeout(() => showPatients(state.patients), 0));
    $('newPatientBtn').addEventListener('click', openPatientDialog);
    setupPager($('patientPager'), (step) => { state.page += step; renderPatientPage(); });
    setupPager($('queuePager'), (step) => {
        state.queuePage += step;
        renderQueue();
        $('queueView').scrollIntoView();
    });
    setupPager($('historyPager'), (step) => {
        state.historyPage += step;
        renderHistory();
        $('historySection').scrollIntoView();
    });
    $('patientForm').addEventListener('submit', savePatient);
    $('addChangeBtn').addEventListener('click', openChangeDialog);
    $('changeForm').addEventListener('submit', saveChange);
    setupQuickEntry();
    $('signOutBtn').addEventListener('click', () => signOut());
    document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
    document.querySelectorAll('dialog').forEach((d) => d.addEventListener('click', (e) => { if (e.target === d) d.close(); }));
    window.addEventListener('mouth-selection', (e) => {
        state.selection = e.detail;
        state.historyPage = 0;
        renderSelection();
        renderHistory();
    });
}

async function start() {
    wireUi();
    renderDetails();
    const me = await requireLogin();          // sends people to login/MFA if needed
    if (!me) return;
    state.me = me;
    put($('userInfo'), me.username || me.email || 'Signed in', el('span', { class: 'role' }, `  ·  ${me.role}`));

    if (me.role === 'Developer') {
        window.location.href = 'auditLog.html';
        return;
    }
    $('workspace').style.visibility = 'visible';
    if (me.role === 'Dentist') $('newPatientBtn').remove();    // assistants add new patients
    if (me.role === 'Dental Assistant') {
        put($('addChangeBtn'), el('span', {}, 'Stage change'));
        put($('saveChangeBtn'), el('span', {}, 'Stage change'));
    }

    try {
        const symptoms = await api('/symptoms');
        state.symptoms = new Map(symptoms.map((s) => [s.shorthand, s]));
    } catch (e) {
        console.error('ByteView: could not load symptoms', e);
    }
    buildSymptomGrid();
    renderLegend();                           // now with symptom names in the tooltips
    await loadPatients();
    if (isDentist()) {
        await setupQueue();
    }

    // Come back to the patient you had open before a reload
    let last = null;
    try { last = sessionStorage.getItem(PATIENT_KEY); } catch (e) { /* ignore */ }
    const again = last && state.patients.find((p) => String(p.patient_id) === last);
    if (again) selectPatient(again);
}

start();
