// Shared sign-in helpers. Needs supabase-js loaded first:
// <script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>

let _client = null;

async function getSupabase() {
    if (_client) return _client;
    const res = await fetch('/auth/config');
    const cfg = await res.json();
    if (!res.ok) throw new Error(cfg.error || 'Could not load sign-in settings');
    _client = supabase.createClient(cfg.supabase_url, cfg.supabase_anon_key);
    return _client;
}

// Call the ByteView API with the signed-in user's token.
async function apiFetch(path, options = {}) {
    const sb = await getSupabase();
    const { data: { session } } = await sb.auth.getSession();
    const headers = Object.assign({}, options.headers);
    if (session) headers['Authorization'] = 'Bearer ' + session.access_token;
    return fetch(path, Object.assign({}, options, { headers }));
}

// For protected pages: signed in with a ByteView account AND two-factor done,
// otherwise send the user to the step they still need.
async function requireLogin() {
    try {
        const res = await apiFetch('/auth/me');
        if (res.ok) {
            const me = await res.json();
            if (me.mfa_complete) return me;
            window.location.href = 'mfa.html';
            return null;
        }
    } catch (e) { /* fall through to login */ }
    window.location.href = 'login.html';
    return null;
}

async function signOut() {
    const sb = await getSupabase();
    await sb.auth.signOut();
    window.location.href = 'login.html';
}

function showError(message) {
    const el = document.getElementById('error');
    if (el) el.textContent = message || '';
}
