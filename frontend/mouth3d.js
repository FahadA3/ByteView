// ByteView 3D mouth viewer
//
// Shows the 32-tooth mouth model (models/mouth.glb) in any element with
// id="mouthViewer" and lets the user pick teeth, as described in the SDS:
//     click        select one tooth
//     Ctrl-click   add or remove a tooth (Cmd-click on a Mac)
//     Shift-click  select every tooth from the last clicked tooth to this one
//     gums/tongue  select the whole mouth (FR-3.1), or use the "Whole mouth" button
//     empty space  clear the selection (so does Esc)
// Drag to rotate, scroll to zoom, right-drag to move.
//
// It is purely visual: it never calls the API. Other code can listen for the
// selection and drive the colours through window.byteviewMouth:
//
//     window.addEventListener('mouth-selection', (e) => {
//         e.detail.teeth        // e.g. [3, 14, 15], Universal numbers 1-32
//         e.detail.wholeMouth   // true when the whole mouth is selected
//     });
//     byteviewMouth.setToothStatus(14, 'plaque');   // healthy | plaque | damaged | missing
//     byteviewMouth.setPending(14, true);           // staged edit waiting for review (FR-4.1)
//     byteviewMouth.selectTeeth([3, 4]);  byteviewMouth.clearSelection();
//     byteviewMouth.setView('front');               // front | left | right | upper | lower
//
// Needs the import map in homePage.html for 'three' and 'three/addons/'.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const MODEL_URL = 'models/mouth.glb';
const SELECTION_LABEL_ID = 'teethSelection';   // the "Selection: ???" box in the right column

// Colour code (matches the legend on the page). `tint` multiplies the tooth texture.
const LOOK = {
    healthy:  { tint: 0xffffff, glow: 0x000000, glowStrength: 0 },
    selected: { tint: 0x5b9bff, glow: 0x0b46c9, glowStrength: 0.55 },
    plaque:   { tint: 0xffdd55, glow: 0x5a4300, glowStrength: 0.25 },
    damaged:  { tint: 0xff5a4f, glow: 0x6a0000, glowStrength: 0.3 },
    missing:  { tint: 0x161616, glow: 0x000000, glowStrength: 0, opacity: 0.45 },
};
const HOVER_GLOW = 0.22;            // extra white glow under the mouse
const SOFT_TISSUE_SELECTED = { tint: 0x8fb0ff, glow: 0x1d4fd6, glowStrength: 0.3 };
const MAX_JAW_OPEN = 22;           // degrees

const VIEWS = {
    // direction from the mouth to the camera (three.js: +Z is the front of the
    // mouth, +X the patient's left, +Y up) and which jaws to show
    front: { dir: [0, 0.03, 1],      jaws: 'both' },
    left:  { dir: [1, 0.03, 0.12],   jaws: 'both' },   // the patient's left side
    right: { dir: [-1, 0.03, 0.12],  jaws: 'both' },
    upper: { dir: [0, -1, 0.03],     jaws: 'upper' },  // biting surfaces, front teeth at the top
    lower: { dir: [0, 1, 0.03],      jaws: 'lower' },  // biting surfaces, front teeth at the bottom
};

const TOOTH_TYPES = ['third molar', 'second molar', 'first molar', 'second premolar',
                     'first premolar', 'canine', 'lateral incisor', 'central incisor'];


// ---------------------------------------------------------------------------
// Tooth names (Universal Numbering System)
// ---------------------------------------------------------------------------

export function toothName(n) {
    if (n >= 1 && n <= 8)   return 'Upper right ' + TOOTH_TYPES[n - 1];
    if (n >= 9 && n <= 16)  return 'Upper left ' + TOOTH_TYPES[16 - n];
    if (n >= 17 && n <= 24) return 'Lower left ' + TOOTH_TYPES[n - 17];
    if (n >= 25 && n <= 32) return 'Lower right ' + TOOTH_TYPES[32 - n];
    return 'Tooth ' + n;
}

// [3, 14, 15, 16] -> "#3, #14–16"
function compactList(nums) {
    const sorted = [...nums].sort((a, b) => a - b);
    const runs = [];
    for (const n of sorted) {
        const last = runs[runs.length - 1];
        if (last && n === last[1] + 1) last[1] = n;
        else runs.push([n, n]);
    }
    return runs.map(([a, b]) => (a === b ? '#' + a : b === a + 1 ? `#${a}, #${b}` : `#${a}–${b}`)).join(', ');
}


// ---------------------------------------------------------------------------
// Viewer
// ---------------------------------------------------------------------------

function createViewer(host) {
    const state = {
        teeth: new Map(),          // number -> mesh
        softTissue: [],            // gum_upper, gum_lower, tongue
        upperJaw: [], lowerJaw: [],
        status: new Map(),         // number -> healthy | plaque | damaged | missing
        pending: new Set(),
        selected: new Set(),
        wholeMouth: false,
        anchor: null,              // last tooth clicked without Shift
        hovered: null,             // tooth number, 'soft', or null
        view: 'front',
        userMoved: false,          // rotated/zoomed by hand since the last view button
        jawPivot: null,
        tongue: null,
        needsRender: true,
        tween: null,
    };

    // ---- DOM -------------------------------------------------------------
    host.classList.add('mouth3d');
    host.tabIndex = 0;
    host.setAttribute('aria-label', '3D mouth. Click a tooth to select it.');
    host.innerHTML = `
        <div class="m3d-stage">
            <div class="m3d-tip" hidden></div>
            <div class="m3d-overlay">Loading 3D mouth…</div>
        </div>
        <div class="m3d-bar" role="toolbar" aria-label="View">
            <button type="button" data-view="front" aria-pressed="true">Front</button>
            <button type="button" data-view="right" title="Patient's right side">Right</button>
            <button type="button" data-view="left" title="Patient's left side">Left</button>
            <button type="button" data-view="upper" title="Upper teeth, biting surfaces">Upper row</button>
            <button type="button" data-view="lower" title="Lower teeth, biting surfaces">Lower row</button>
        </div>
        <div class="m3d-bar" role="toolbar" aria-label="Selection">
            <button type="button" class="m3d-whole" aria-pressed="false" title="Select the entire mouth for general symptoms">Whole mouth</button>
            <button type="button" class="m3d-clear" title="Clear the selection (Esc)">Clear</button>
            <label class="m3d-open" title="Open the jaw to see the biting surfaces">Open
                <input type="range" min="0" max="100" value="0">
            </label>
            <label class="m3d-tongue"><input type="checkbox" checked> Tongue</label>
        </div>
        <div class="m3d-hint">Click a tooth · Ctrl/⌘-click to add · Shift-click for a range · Click the gums for the whole mouth · Drag to rotate · Scroll to zoom</div>`;

    const stage = host.querySelector('.m3d-stage');
    const tip = host.querySelector('.m3d-tip');
    const overlay = host.querySelector('.m3d-overlay');
    const viewButtons = [...host.querySelectorAll('[data-view]')];
    const wholeButton = host.querySelector('.m3d-whole');
    const openSlider = host.querySelector('.m3d-open input');
    const tongueBox = host.querySelector('.m3d-tongue input');

    // ---- three.js setup --------------------------------------------------
    let renderer;
    try {
        renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch (e) {
        showFallback('This browser cannot show 3D graphics (WebGL is off or unsupported).');
        return null;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 0);
    renderer.toneMapping = THREE.NeutralToneMapping;
    stage.prepend(renderer.domElement);

    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.7;
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(0.3, 0.6, 1);
    scene.add(key);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8a7070, 0.6));

    const camera = new THREE.PerspectiveCamera(30, 1, 0.001, 5);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.12;
    controls.rotateSpeed = 0.8;
    controls.addEventListener('change', requestRender);
    controls.addEventListener('start', () => { state.userMoved = true; });

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let fitDistance = 0.3;
    const modelCentre = new THREE.Vector3();
    const modelSize = new THREE.Vector3();

    function requestRender() { state.needsRender = true; }

    function showFallback(message) {
        host.classList.add('m3d-failed');                  // hides the toolbars
        overlay.hidden = false;
        overlay.classList.add('m3d-error');
        overlay.innerHTML = `<img src="teeth/teeth.png" alt="" class="m3d-fallback-img"><br>${message}`;
    }

    // ---- load the model --------------------------------------------------
    const ready = new Promise((resolve, reject) => {
        new GLTFLoader().load(MODEL_URL, (gltf) => {
            setUpModel(gltf.scene);
            overlay.hidden = true;
            resolve();
        }, (progress) => {
            if (progress.total) overlay.textContent = `Loading 3D mouth… ${Math.round(100 * progress.loaded / progress.total)}%`;
        }, (err) => {
            console.error('ByteView: could not load the mouth model', err);
            showFallback('The 3D mouth could not be loaded.');
            reject(err);
        });
    });

    function setUpModel(model) {
        scene.add(model);
        model.traverse((obj) => {
            if (!obj.isMesh) return;
            obj.material = obj.material.clone();          // each part gets its own colours
            const m = obj.name.match(/^tooth_(\d+)$/);
            if (m) {
                const n = Number(m[1]);
                obj.userData.tooth = n;
                state.teeth.set(n, obj);
                state.status.set(n, 'healthy');
                (n <= 16 ? state.upperJaw : state.lowerJaw).push(obj);
            } else if (/^(gum_upper|gum_lower|tongue)$/.test(obj.name)) {
                obj.userData.soft = true;
                state.softTissue.push(obj);
                (obj.name === 'gum_upper' ? state.upperJaw : state.lowerJaw).push(obj);
                if (obj.name === 'tongue') state.tongue = obj;
            }
        });

        const box = new THREE.Box3().setFromObject(model);
        box.getCenter(modelCentre);
        box.getSize(modelSize);
        const radius = box.getBoundingSphere(new THREE.Sphere()).radius;
        fitDistance = radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 0.95;
        controls.minDistance = radius * 0.6;
        controls.maxDistance = fitDistance * 2.5;
        makeJawHinge(box);

        state.teeth.forEach((_, n) => paintTooth(n));
        paintSoftTissue();
        resize();
        setView('front', false);
        announceSelection();                               // "Selection: None"
    }

    // The lower jaw (teeth, gums, tongue) swings open around a hinge behind the molars.
    function makeJawHinge(box) {
        const upperBottom = Math.min(...[...state.teeth].filter(([n]) => n <= 16)
            .map(([, t]) => new THREE.Box3().setFromObject(t).min.y));
        const lowerTop = Math.max(...[...state.teeth].filter(([n]) => n > 16)
            .map(([, t]) => new THREE.Box3().setFromObject(t).max.y));
        const pivot = new THREE.Group();
        pivot.position.set(0, (upperBottom + lowerTop) / 2 + (box.max.y - box.min.y) * 0.15, box.min.z);
        scene.add(pivot);
        pivot.updateMatrixWorld(true);
        state.lowerJaw.forEach((obj) => pivot.attach(obj));
        state.jawPivot = pivot;
    }

    // ---- colours ---------------------------------------------------------
    function paintTooth(n) {
        const mesh = state.teeth.get(n);
        if (!mesh) return;
        const status = state.status.get(n) || 'healthy';
        const look = state.selected.has(n) ? LOOK.selected : LOOK[status];
        const mat = mesh.material;
        mat.color.setHex(look.tint);
        mat.emissive.setHex(look.glow);
        mat.emissiveIntensity = look.glowStrength;
        if (state.hovered === n) {
            mat.emissive.setHex(state.selected.has(n) ? LOOK.selected.glow : 0xffffff);
            mat.emissiveIntensity = look.glowStrength + HOVER_GLOW;
        }
        const missing = status === 'missing' && !state.selected.has(n);
        const opacity = missing ? LOOK.missing.opacity : 1;
        mat.transparent = opacity < 1 || state.pending.has(n);
        mat.opacity = opacity;
        mat.depthWrite = !missing;
        mat.needsUpdate = true;
        requestRender();
    }

    function paintSoftTissue() {
        for (const mesh of state.softTissue) {
            const mat = mesh.material;
            if (state.wholeMouth) {
                mat.color.setHex(SOFT_TISSUE_SELECTED.tint);
                mat.emissive.setHex(SOFT_TISSUE_SELECTED.glow);
                mat.emissiveIntensity = SOFT_TISSUE_SELECTED.glowStrength + (state.hovered === 'soft' ? 0.15 : 0);
            } else {
                mat.color.setHex(0xffffff);
                mat.emissive.setHex(0xffffff);
                mat.emissiveIntensity = state.hovered === 'soft' ? 0.12 : 0;
            }
        }
        requestRender();
    }

    function repaintAll() {
        state.teeth.forEach((_, n) => paintTooth(n));
        paintSoftTissue();
    }

    // ---- selection -------------------------------------------------------
    function setSelection(teeth, wholeMouth = false) {
        state.selected = new Set(teeth);
        state.wholeMouth = wholeMouth;
        if (wholeMouth) state.selected.clear();
        repaintAll();
        announceSelection();
    }

    function clickTooth(n, event) {
        const add = event.ctrlKey || event.metaKey;
        if (event.shiftKey && state.anchor !== null) {
            const [a, b] = [Math.min(state.anchor, n), Math.max(state.anchor, n)];
            const range = [];
            for (let i = a; i <= b; i++) range.push(i);
            setSelection(add ? [...state.selected, ...range] : range);
            return;                                        // the anchor stays put
        }
        if (add) {
            const next = new Set(state.selected);
            next.has(n) ? next.delete(n) : next.add(n);
            setSelection(next);
        } else {
            setSelection([n]);
        }
        state.anchor = n;
    }

    function toggleWholeMouth(on = !state.wholeMouth) {
        state.anchor = null;
        setSelection([], on);
    }

    function clearSelection() {
        state.anchor = null;
        setSelection([], false);
    }

    function selectionText() {
        if (state.wholeMouth) return 'Whole mouth';
        const teeth = [...state.selected];
        if (teeth.length === 0) return 'None';
        if (teeth.length === 1) return `#${teeth[0]} ${toothName(teeth[0])}`;
        return `${compactList(teeth)} (${teeth.length} teeth)`;
    }

    function announceSelection() {
        wholeButton.setAttribute('aria-pressed', String(state.wholeMouth));
        const label = document.getElementById(SELECTION_LABEL_ID);
        if (label) label.textContent = 'Selection: ' + selectionText();
        window.dispatchEvent(new CustomEvent('mouth-selection', {
            detail: { teeth: [...state.selected].sort((a, b) => a - b), wholeMouth: state.wholeMouth },
        }));
    }

    // ---- picking ---------------------------------------------------------
    function pick(clientX, clientY) {
        const rect = renderer.domElement.getBoundingClientRect();
        pointer.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
        raycaster.setFromCamera(pointer, camera);
        const targets = [];
        scene.traverseVisible((o) => { if (o.isMesh && (o.userData.tooth || o.userData.soft)) targets.push(o); });
        const hit = raycaster.intersectObjects(targets, false)[0];
        if (!hit) return null;
        return hit.object.userData.tooth || 'soft';
    }

    function setHovered(target) {
        if (target === state.hovered) return;
        const before = state.hovered;
        state.hovered = target;
        if (typeof before === 'number') paintTooth(before);
        if (typeof target === 'number') paintTooth(target);
        if (before === 'soft' || target === 'soft') paintSoftTissue();
        renderer.domElement.style.cursor = target ? 'pointer' : '';
    }

    function tipText(target) {
        if (target === 'soft') return 'Gums & tongue: whole mouth';
        let text = `#${target} ${toothName(target)}`;
        const status = state.status.get(target);
        if (status && status !== 'healthy') text += ' · ' + status[0].toUpperCase() + status.slice(1);
        if (state.pending.has(target)) text += ' · Pending review';
        return text;
    }

    let down = null;
    renderer.domElement.addEventListener('pointerdown', (e) => {
        down = { x: e.clientX, y: e.clientY, button: e.button };
    });
    renderer.domElement.addEventListener('pointerup', (e) => {
        if (!down || down.button !== 0 || state.tween) { down = null; return; }
        const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
        down = null;
        if (moved > 5) return;                             // that was a drag to rotate
        const target = pick(e.clientX, e.clientY);
        if (typeof target === 'number') clickTooth(target, e);
        else if (target === 'soft') toggleWholeMouth();
        else if (!e.ctrlKey && !e.metaKey && !e.shiftKey) clearSelection();
        host.focus({ preventScroll: true });
    });

    let moveQueued = null;
    renderer.domElement.addEventListener('pointermove', (e) => {
        if (e.buttons) { tip.hidden = true; return; }      // dragging: no hover effects
        if (moveQueued) { moveQueued = e; return; }
        moveQueued = e;
        requestAnimationFrame(() => {
            const ev = moveQueued;
            moveQueued = null;
            const target = pick(ev.clientX, ev.clientY);
            setHovered(target);
            if (target) {
                const rect = stage.getBoundingClientRect();
                tip.textContent = tipText(target);
                tip.hidden = false;
                const x = Math.min(ev.clientX - rect.left + 14, rect.width - tip.offsetWidth - 4);
                const y = ev.clientY - rect.top + 16 + tip.offsetHeight > rect.height
                    ? ev.clientY - rect.top - tip.offsetHeight - 10 : ev.clientY - rect.top + 16;
                tip.style.transform = `translate(${Math.max(4, x)}px, ${y}px)`;
            } else {
                tip.hidden = true;
            }
        });
    });
    renderer.domElement.addEventListener('pointerleave', () => { setHovered(null); tip.hidden = true; });

    host.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') clearSelection();
        else if (e.key === 'w' || e.key === 'W') toggleWholeMouth();
        else if (e.key === 'r' || e.key === 'R') setView(state.view);
    });

    // ---- views -----------------------------------------------------------
    function showJaws(which) {
        state.upperJaw.forEach((o) => { o.visible = which !== 'lower'; });
        state.lowerJaw.forEach((o) => { o.visible = which !== 'upper'; });
        if (state.tongue) state.tongue.visible = state.tongue.visible && tongueBox.checked;
        requestRender();
    }

    function setView(name, animate = true) {
        const view = VIEWS[name];
        if (!view) return;
        state.view = name;
        state.userMoved = false;
        viewButtons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === name)));
        showJaws(view.jaws);
        const to = new THREE.Vector3(...view.dir).normalize();
        const distance = distanceFor(name);
        const target = frameCentre(name);
        if (!animate) {
            controls.target.copy(target);
            camera.position.copy(target).addScaledVector(to, distance);
            controls.update();
            requestRender();
            return;
        }
        const from = camera.position.clone().sub(controls.target);
        state.tween = {
            start: performance.now(), duration: 450,
            fromDir: from.clone().normalize(), toDir: to,
            fromDist: from.length(), toDist: distance,
            fromTarget: controls.target.clone(), toTarget: target,
            turn: new THREE.Quaternion().setFromUnitVectors(from.clone().normalize(), to),
        };
        controls.enabled = false;
    }

    // How far the open jaw drops below the closed mouth (front and side views).
    function jawDrop(name) {
        if (name === 'upper' || name === 'lower') return 0;
        const angle = THREE.MathUtils.degToRad(MAX_JAW_OPEN * openSlider.value / 100);
        return Math.sin(angle) * modelSize.z;
    }

    function frameCentre(name) {
        return modelCentre.clone().add(new THREE.Vector3(0, -jawDrop(name) / 2, 0));
    }

    // How far back the camera must be for the mouth to fill the view with a margin.
    function distanceFor(name) {
        const { x, y, z } = modelSize;
        let [w, h, depth] = name === 'left' || name === 'right' ? [z, y, x]
                          : name === 'upper' || name === 'lower' ? [x, z, y] : [x, y, z];
        h += jawDrop(name);
        const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
        const extent = Math.max(h, w / (camera.aspect || 1)) * 1.18;
        return extent / 2 / tan + depth / 2;
    }

    function stepTween(now) {
        const t = state.tween;
        const k = Math.min(1, (now - t.start) / t.duration);
        const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;   // ease in-out
        const dir = t.fromDir.clone().applyQuaternion(new THREE.Quaternion().slerp(t.turn, e));
        controls.target.lerpVectors(t.fromTarget, t.toTarget, e);
        camera.position.copy(controls.target).addScaledVector(dir, THREE.MathUtils.lerp(t.fromDist, t.toDist, e));
        camera.lookAt(controls.target);
        if (k >= 1) {
            state.tween = null;
            controls.enabled = true;
            controls.update();
        }
    }

    viewButtons.forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
    wholeButton.addEventListener('click', () => toggleWholeMouth());
    host.querySelector('.m3d-clear').addEventListener('click', clearSelection);
    openSlider.addEventListener('input', () => {
        if (state.jawPivot) state.jawPivot.rotation.x = THREE.MathUtils.degToRad(MAX_JAW_OPEN * openSlider.value / 100);
        refit();
        requestRender();
    });
    tongueBox.addEventListener('change', () => {
        if (state.tongue) state.tongue.visible = tongueBox.checked && VIEWS[state.view].jaws !== 'upper';
        requestRender();
    });

    // ---- size and drawing ------------------------------------------------
    function resize() {
        const w = stage.clientWidth, h = stage.clientHeight;
        if (!w || !h) return;
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        refit();
        requestRender();
    }

    // Keep the mouth framed after a resize or jaw change, unless the user has
    // rotated or zoomed by hand (then leave their camera alone).
    function refit() {
        if (state.userMoved || state.tween || !state.teeth.size) return;
        const dir = camera.position.clone().sub(controls.target).normalize();
        controls.target.copy(frameCentre(state.view));
        camera.position.copy(controls.target).addScaledVector(dir, distanceFor(state.view));
        controls.update();
    }
    new ResizeObserver(resize).observe(stage);

    function frame(now) {
        requestAnimationFrame(frame);
        if (state.tween) { stepTween(now); state.needsRender = true; }
        else controls.update();                            // damping; fires 'change' while moving
        if (state.pending.size) {
            const pulse = 0.55 + 0.4 * (0.5 + 0.5 * Math.sin(now / 260));
            state.pending.forEach((n) => {
                const mesh = state.teeth.get(n);
                if (mesh && state.status.get(n) !== 'missing') mesh.material.opacity = pulse;
            });
            state.needsRender = true;
        }
        if (state.needsRender) {
            state.needsRender = false;
            renderer.render(scene, camera);
        }
    }
    requestAnimationFrame(frame);

    // ---- public API ------------------------------------------------------
    return {
        ready,
        toothName,
        getSelection: () => ({ teeth: [...state.selected].sort((a, b) => a - b), wholeMouth: state.wholeMouth }),
        selectTeeth: (teeth) => { state.anchor = teeth.length ? teeth[teeth.length - 1] : null; setSelection(teeth); },
        selectWholeMouth: (on = true) => toggleWholeMouth(on),
        clearSelection,
        setToothStatus(n, status) {
            if (!LOOK[status] || status === 'selected') throw new Error('Unknown status: ' + status);
            state.status.set(n, status);
            paintTooth(n);
        },
        setPending(n, on = true) {
            on ? state.pending.add(n) : state.pending.delete(n);
            paintTooth(n);
        },
        setView,
        // Where a tooth is on screen (page pixels), e.g. to place a popup next to it.
        // null if the tooth is hidden or not loaded.
        toothScreenPosition(n) {
            const mesh = state.teeth.get(n);
            if (!mesh || !mesh.visible || !mesh.parent?.visible) return null;
            // aim at the crown (the visible part), not the middle of the tooth under the gum
            const box = new THREE.Box3().setFromObject(mesh);
            const p = box.getCenter(new THREE.Vector3());
            const h = box.max.y - box.min.y;
            p.y = n <= 16 ? box.min.y + h * 0.22 : box.max.y - h * 0.22;
            p.project(camera);
            const rect = renderer.domElement.getBoundingClientRect();
            return { x: rect.left + (p.x + 1) / 2 * rect.width + window.scrollX,
                     y: rect.top + (1 - p.y) / 2 * rect.height + window.scrollY };
        },
    };
}


// Start on any page that has <div id="mouthViewer">
const host = document.getElementById('mouthViewer');
if (host) {
    window.byteviewMouth = createViewer(host);
}
