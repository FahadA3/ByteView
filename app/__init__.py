from app.db import db
import os
from dotenv import load_dotenv
from flask import Flask, send_from_directory

FRONTEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'frontend'))


def create_app():
    load_dotenv()
    # Serve frontend/ at the site root (same origin as the API, so no CORS needed).
    app = Flask(__name__, static_folder=FRONTEND_DIR, static_url_path='')

    @app.route('/')
    def index():
        return send_from_directory(FRONTEND_DIR, 'login.html')

    db_url = os.environ.get('DATABASE_URL')
    if not db_url:
        db_url = (
            "postgresql+psycopg2://{user}:{password}@{host}:{port}/{name}".format(
                user=os.environ.get('DB_USER', 'postgres'),
                password=os.environ.get('DB_PASSWORD', ''),
                host=os.environ.get('DB_HOST', 'localhost'),
                port=os.environ.get('DB_PORT', '5432'),
                name=os.environ.get('DB_NAME', 'postgres'),
            )
        )
    if db_url.startswith('postgres://'):
        db_url = db_url.replace('postgres://', 'postgresql+psycopg2://', 1)
    elif db_url.startswith('postgresql://') and '+psycopg' not in db_url:
        db_url = db_url.replace('postgresql://', 'postgresql+psycopg2://', 1)
    app.config['SQLALCHEMY_DATABASE_URI'] = db_url
    if os.environ.get('VERCEL'):
        # Serverless: each invocation may be frozen/killed, so don't hold
        # connections open; let the Supabase pooler do the pooling.
        from sqlalchemy.pool import NullPool
        app.config['SQLALCHEMY_ENGINE_OPTIONS'] = {'poolclass': NullPool}
    else:
        app.config['SQLALCHEMY_ENGINE_OPTIONS'] = {'pool_pre_ping': True}

    db.init_app(app)

    from app import models
    from app.routes import register_blueprints
    register_blueprints(app)

    return app