import { toothName, STATUS_STYLE } from './mouth3d.js';

const REGIONS = ['Molars', 'Premolars', 'Canines', 'Incisors'];

// Same statuses and colours as the mouth, from the bottom of a bar to the top
const STATUSES = ['plaque', 'pain', 'damaged', 'missing', 'healthy'];

const SHORTEST_SCALE = 5;      // keeps one symptom from filling the whole chart


// ---------------------------------------------------------------------------
// Counting
// ---------------------------------------------------------------------------
function regionOf(tooth) {
    const name = toothName(tooth);
    if (name.includes('premolar')) return 'Premolars';
    if (name.includes('molar')) return 'Molars';
    if (name.includes('canine')) return 'Canines';
    return 'Incisors';
}

// A symptom that does not change a tooth's colour is listed as "Other"
function labelOf(status) {
    return status === 'healthy' ? 'Other' : STATUS_STYLE[status].label;
}

function listToothSymptoms(records, statusOf) {
    const symptoms = [];
    for (const record of records) {
        if (record.tooth_number === null) continue;
        for (const code of record.symptom_codes || []) {
            symptoms.push({
                tooth: record.tooth_number,
                region: regionOf(record.tooth_number),
                status: statusOf({ symptom_codes: [code] }),
            });
        }
    }
    return symptoms;
}

function countWholeMouthSymptoms(records) {
    const wholeMouth = records.find((record) => record.tooth_number === null);
    return wholeMouth?.symptom_codes?.length || 0;
}

function plural(count, word) {
    return `${count} ${word}${count === 1 ? '' : 's'}`;
}


// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------
function element(tag, className, text = '') {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
}

function drawSegment(region, status, symptoms, scale, detail, onSelectTeeth) {
    const teeth = [...new Set(symptoms.map((symptom) => symptom.tooth))].sort((a, b) => a - b);
    const teethText = teeth.map((tooth) => `#${tooth}`).join(', ');
    const description = `${region}, ${labelOf(status)}: ${plural(symptoms.length, 'symptom')} on ${teethText}`;

    const segment = element('button', `chart-segment ${status}`, symptoms.length);
    segment.type = 'button';
    segment.style.height = `${symptoms.length / scale * 100}%`;
    segment.style.background = STATUS_STYLE[status].swatch;
    segment.setAttribute('aria-label', description);

    const showDescription = () => { detail.textContent = description; };
    const hideDescription = () => { detail.textContent = ''; };
    segment.addEventListener('mouseenter', showDescription);
    segment.addEventListener('focus', showDescription);
    segment.addEventListener('mouseleave', hideDescription);
    segment.addEventListener('blur', hideDescription);
    segment.addEventListener('click', () => onSelectTeeth(teeth));
    return segment;
}

function drawRegion(region, symptoms, scale, detail, onSelectTeeth) {
    const inRegion = symptoms.filter((symptom) => symptom.region === region);
    const column = element('div', 'chart-column');
    const bar = element('div', 'chart-bar');

    bar.append(element('span', 'chart-total', inRegion.length));
    for (const status of [...STATUSES].reverse()) {
        const withStatus = inRegion.filter((symptom) => symptom.status === status);
        if (withStatus.length) {
            bar.append(drawSegment(region, status, withStatus, scale, detail, onSelectTeeth));
        }
    }

    column.append(bar, element('span', 'chart-region', region));
    return column;
}

function drawLegend(symptoms) {
    const legend = element('ul', 'chart-legend');
    for (const status of STATUSES) {
        const isUsed = symptoms.some((symptom) => symptom.status === status);
        if (status === 'healthy' && !isUsed) continue;

        const item = element('li', '');
        const swatch = element('span', 'sw');
        swatch.style.background = STATUS_STYLE[status].swatch;
        item.append(swatch, labelOf(status));
        legend.append(item);
    }
    return legend;
}

export function renderSymptomChart(container, patient, records, statusOf, onSelectTeeth) {
    const title = element('h3', 'chart-title', 'Symptoms by tooth region');
    if (!patient) {
        container.replaceChildren(title, element('p', 'hint', 'Choose a patient from the list.'));
        return;
    }

    const symptoms = listToothSymptoms(records, statusOf);
    const wholeMouthCount = countWholeMouthSymptoms(records);
    const parts = [title];

    if (symptoms.length) {
        const totals = REGIONS.map((region) => symptoms.filter((symptom) => symptom.region === region).length);
        const scale = Math.max(...totals, SHORTEST_SCALE);
        const detail = element('p', 'chart-detail');
        const plot = element('div', 'chart-plot');
        for (const region of REGIONS) {
            plot.append(drawRegion(region, symptoms, scale, detail, onSelectTeeth));
        }
        parts.push(drawLegend(symptoms), plot, detail);
    } else {
        parts.push(element('p', 'hint', 'No tooth symptoms on record.'));
    }

    if (wholeMouthCount) {
        parts.push(element('p', 'hint small', `Not shown: ${plural(wholeMouthCount, 'whole mouth symptom')}.`));
    }
    container.replaceChildren(...parts);
}
