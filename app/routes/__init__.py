from .auth_routes import bp as auth_bp
from .patient_routes import bp as patients_bp
from .symptoms_routes import bp as symptoms_bp
from .record_routes import bp as record_bp
from .review_routes import bp as review_bp
from .audit_routes import bp as audit_bp


def register_blueprints(app):
    app.register_blueprint(auth_bp)
    app.register_blueprint(patients_bp)
    app.register_blueprint(symptoms_bp)
    # Backwards/typo-compatible alias for the symptoms blueprint.
    app.register_blueprint(symptoms_bp, url_prefix='/symptoms', name='symptoms_alias')
    app.register_blueprint(record_bp)
    app.register_blueprint(review_bp)
    app.register_blueprint(audit_bp)
