// ByteView theme
// Load this in <head> on every ByteView page, before the page's own scripts:
//     <script src="byteview.js"></script>
// It does four things:
//   1. sets light or dark mode before the page draws (so it never flashes the wrong mode)
//   2. adds the page backdrop: the logo color filter and the edge ASCII art
//      (plus circuit lines around the card on sign-in pages: <body class="bv-signin">)
//   3. adds the light/dark switch in the top right, and remembers the choice
//   4. draws the ASCII art (edges, and behind the logo if the page has #logoAscii)
// See BYTEVIEW_STYLE.md for details.

(function () {
    const STORAGE_KEY = 'byteview-theme';
    const TRACES_KEY = 'byteview-traces-drawn';

    // 1. Light or dark mode: the saved choice, otherwise light
    function savedTheme() {
        try { return localStorage.getItem(STORAGE_KEY) === 'dark' ? 'dark' : 'light'; }
        catch (e) { return 'light'; }
    }
    function setTheme(theme) {
        document.documentElement.dataset.theme = theme;
        try { localStorage.setItem(STORAGE_KEY, theme); } catch (e) { /* private mode: just don't remember */ }
        const button = document.querySelector('.mode-switch');
        if (button) {
            button.textContent = theme === 'dark' ? 'Light mode' : 'Dark mode';
            button.setAttribute('aria-pressed', theme === 'dark');
        }
    }
    document.documentElement.dataset.theme = savedTheme();


    // 2. Backdrop pieces, shared by every page
    // Logo recolor: grayscale, then map dark-to-light onto
    // Ink Black, Ink Black, Dark Cyan, Sky Aqua, Tea Green, Mint Cream.
    // The same map works in both modes: the pale tooth reads as a solid shape on either card.
    const LOGO_FILTER = `
        <svg width="0" height="0" style="position: absolute;" aria-hidden="true">
            <filter id="paletteMap" color-interpolation-filters="sRGB">
                <feColorMatrix type="matrix" values=".3 .59 .11 0 0  .3 .59 .11 0 0  .3 .59 .11 0 0  0 0 0 1 0"/>
                <feComponentTransfer>
                    <feFuncR type="table" tableValues=".008 .008 .137 .145 .792 .949"/>
                    <feFuncG type="table" tableValues=".071 .071 .525 .773 1    1"/>
                    <feFuncB type="table" tableValues=".145 .145 .537 .914 .871 .965"/>
                </feComponentTransfer>
            </filter>
        </svg>`;

    const EDGE_ASCII = '<pre id="edgeAscii" class="ascii" aria-hidden="true"></pre>';

    // Circuit lines around a 440px card. Lines that end in a ring stop at the
    // ring's edge (radius 5) so the ring stays empty.
    const TRACES = `
        <svg class="traces" viewBox="-200 -100 1600 1000" aria-hidden="true">
            <g>
                <path pathLength="1" d="M440 210 H340 L300 170 H-40 L-90 120 H-165"/>
                <path pathLength="1" d="M440 340 H330 L270 400 H75"/>
                <path pathLength="1" d="M440 470 H350 L290 530 H40 L-10 580 H-145"/>
                <path pathLength="1" d="M760 220 H900 L960 160 H1105"/>
                <path pathLength="1" d="M760 400 H1100 L1150 350 H1325"/>
                <path pathLength="1" d="M760 610 H860 L920 670 V860 L960 900 H1245"/>
                <path pathLength="1" d="M600 600 V720 L640 760 V795"/>
            </g>
            <g>
                <circle cx="-170" cy="120" r="5"/>
                <circle cx="70"   cy="400" r="5"/>
                <circle cx="-150" cy="580" r="5"/>
                <circle cx="1110" cy="160" r="5"/>
                <circle cx="1330" cy="350" r="5"/>
                <circle cx="1250" cy="900" r="5"/>
                <rect x="-80"  y="116" width="14" height="8"/>
                <rect x="160"  y="396" width="14" height="8"/>
                <rect x="1230" y="346" width="14" height="8"/>
                <rect x="1100" y="896" width="14" height="8"/>
            </g>
        </svg>`;

    // True only for the first sign-in page opened in this tab
    function isFirstEntry() {
        try {
            if (sessionStorage.getItem(TRACES_KEY)) return false;
            sessionStorage.setItem(TRACES_KEY, 'yes');
        } catch (e) { /* private mode: just play it */ }
        return true;
    }

    function addBackdrop() {
        const body = document.body;
        // Circuit lines are drawn around the sign-in card, so only sign-in pages get them
        const traces = body.classList.contains('bv-signin') ? TRACES : '';
        body.insertAdjacentHTML('afterbegin', LOGO_FILTER + EDGE_ASCII + traces);

        // The lines draw themselves in once; on later steps they are already there
        if (traces && isFirstEntry()) body.querySelector('.traces').classList.add('draw-in');
    }


    // 3. The light/dark switch
    function addSwitch() {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'mode-switch';
        button.addEventListener('click', () => {
            setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
        });
        document.body.prepend(button);
        setTheme(document.documentElement.dataset.theme);   // sets the button's label
    }


    // 4. ASCII art: symbols only, from lightest to heaviest.
    const RAMP = ' .:+*#';

    // Fill a <pre> with symbols. shade(x, y) gets x and y from -1 to 1
    // (0 is the middle) and returns how heavy the symbol should be, 0 to 1.
    // Each run of symbols is wrapped in a .v1 to .v5 class so CSS can color it by weight.
    function fillAscii(pre, shade) {
        if (!pre) return;
        const style = getComputedStyle(pre);
        const charWidth = parseFloat(style.fontSize) * 0.6;   // Courier New is 0.6em wide
        const lineHeight = parseFloat(style.lineHeight);
        const cols = Math.ceil(pre.clientWidth / charWidth);
        const rows = Math.ceil(pre.clientHeight / lineHeight);
        let html = '';

        for (let y = 0; y < rows; y++) {
            let run = '';        // symbols in a row that share the same weight
            let runLevel = 0;

            for (let x = 0; x < cols; x++) {
                const nx = (x / (cols - 1)) * 2 - 1;
                const ny = (y / (rows - 1)) * 2 - 1;
                const s = Math.max(0, Math.min(1, shade(nx, ny, x, y)));
                const level = Math.round(s * (RAMP.length - 1));

                if (level !== runLevel) {
                    html += wrap(run, runLevel);
                    run = '';
                    runLevel = level;
                }
                run += RAMP[level];
            }
            html += wrap(run, runLevel) + '\n';
        }
        pre.innerHTML = html;
    }

    // Spaces need no color; everything else gets its value class
    function wrap(run, level) {
        if (run === '') return '';
        if (level === 0) return run;
        return '<span class="v' + level + '">' + run + '</span>';
    }

    // A gentle ripple so the shading isn't perfectly smooth
    function ripple(x, y) {
        return (Math.sin(x * 0.21 + y * 0.9) + Math.sin(x * 0.5 - y * 0.35)) / 4 + 0.5;
    }

    function drawArt() {
        // Page edges: empty in the middle, heavier toward the corners
        fillAscii(document.getElementById('edgeAscii'), (nx, ny, x, y) => {
            const distance = Math.hypot(nx, ny);
            const edge = (distance - 0.6) / 0.7;
            return edge * (0.6 + 0.6 * ripple(x, y));
        });

        // Behind the logo: heaviest in the middle, fading off both sides
        fillAscii(document.getElementById('logoAscii'), (nx, ny, x, y) => {
            const across = 1 - Math.abs(nx);
            const down = 1 - Math.abs(ny) * 0.7;
            return Math.pow(across, 1.6) * down * (0.7 + 0.5 * ripple(x, y));
        });
    }


    document.addEventListener('DOMContentLoaded', () => {
        addBackdrop();
        addSwitch();
        drawArt();
        window.addEventListener('resize', drawArt);
        document.fonts.ready.then(drawArt);
    });
})();
