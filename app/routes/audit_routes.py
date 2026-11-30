from flask import Blueprint, jsonify, g

from app.auth import require_auth, require_role
from app.db import db
from app.models import AuditLog, Patient

bp = Blueprint('audit', __name__, url_prefix='/audit')


@bp.route('/patient/<int:patient_id>', methods=['GET'])
@require_auth
@require_role('Dentist')
def get_patient_audit_log(patient_id):
    Patient.query.get_or_404(patient_id)
    logs = (AuditLog.query
            .filter_by(patient_id=patient_id)
            .order_by(AuditLog.log_id.desc())
            .all())
    return jsonify([
        {
            'log_id': log.log_id,
            'patient_id': log.patient_id,
            'user_id': log.user_id,
            'record_id': log.record_id,
            'edit_id': log.edit_id,
            'action': log.action,
            'action_description': log.action_description,
            'timestamp': log.timestamp.isoformat() if log.timestamp else None,
        } for log in logs
    ])
