import os

from flask import Blueprint, jsonify, g
from app.auth import require_auth

bp = Blueprint('auth', __name__, url_prefix = '/auth')


@bp.route('/config', methods = ['GET'])
def config():
    """Public Supabase settings the browser needs to sign in (the anon key is meant to be public)."""
    url = os.environ.get('SUPABASE_URL')
    anon_key = os.environ.get('SUPABASE_ANON_KEY')
    if not url or not anon_key:
        return jsonify(error='SUPABASE_URL and SUPABASE_ANON_KEY must be set in .env'), 500
    return jsonify(supabase_url = url, supabase_anon_key = anon_key)


@bp.route('/me', methods = ['GET'])
@require_auth(mfa = False)
def me():
    return jsonify(
        id = g.user.id,
        username = g.user.username,
        email = g.claims.get('email'),
        role = g.user.role,
        mfa_complete = g.claims.get('aal') == 'aal2',
    )
