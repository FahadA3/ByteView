from datetime import datetime

from flask import Blueprint, jsonify, request

from app.auth import require_auth, require_role
from app.models import AuditLog, Patient, User

bp = Blueprint('audit', __name__, url_prefix='/audit')

AUDIT_PAGE_SIZE = 12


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


# ---------------------------------------------------------------------------
# Audit log for developers: IDs and actions only, never PHI
# ---------------------------------------------------------------------------
@bp.route('/employees', methods=['GET'])
@require_auth
@require_role('Developer')
def list_employees():
    users = User.query.order_by(User.username).all()
    return jsonify([{'id': u.id, 'username': u.username, 'role': u.role} for u in users])


@bp.route('/logs', methods=['GET'])
@require_auth
@require_role('Developer')
def list_audit_logs():
    employee_id = request.args.get('employee_id', type=int)
    patient_id = request.args.get('patient_id', type=int)
    action = request.args.get('action')
    start = request.args.get('from', type=datetime.fromisoformat)
    end = request.args.get('to', type=datetime.fromisoformat)
    page = max(0, request.args.get('page', default=0, type=int))

    query = AuditLog.query
    if employee_id is not None:
        query = query.filter(AuditLog.user_id == employee_id)
    if patient_id is not None:
        query = query.filter(AuditLog.patient_id == patient_id)
    if action:
        query = query.filter(AuditLog.action == action)
    if start:
        query = query.filter(AuditLog.timestamp >= start)
    if end:
        query = query.filter(AuditLog.timestamp < end)

    logs = (query
            .order_by(AuditLog.timestamp.desc(), AuditLog.log_id.desc())
            .offset(page * AUDIT_PAGE_SIZE)
            .limit(AUDIT_PAGE_SIZE)
            .all())
    return jsonify(
        total=query.count(),
        page_size=AUDIT_PAGE_SIZE,
        logs=[audit_log_without_phi(log) for log in logs],
    )


def audit_log_without_phi(log):
    return {
        'timestamp': log.timestamp.isoformat(),
        'employee': log.user.username,
        'role': log.user.role,
        'action': log.action,
        'patient_id': log.patient_id,
        'record_id': log.record_id,
        'edit_id': log.edit_id,
    }
