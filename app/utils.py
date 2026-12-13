from app.db import db
from app.encryption import decrypt
from app.models import AuditLog


def log_audit(patient_id, user_id, action, description, record_id=None, edit_id=None):
    """Add an audit entry to the session; the caller commits it with its change."""
    db.session.add(AuditLog(
        patient_id=patient_id,
        user_id=user_id,
        record_id=record_id,
        edit_id=edit_id,
        action=action,
        action_description=description,
    ))


def patient_to_dict(p):
    return {
        'patient_id': p.patient_id,
        'first_name': decrypt(p.first_name),
        'last_name': decrypt(p.last_name),
        'dob': p.dob.isoformat() if p.dob else None,
        'phone': decrypt(p.phone),
        'email': decrypt(p.email),
        'is_active': p.is_active,
        'created_at': p.created_at.isoformat() if p.created_at else None,
    }


def record_to_dict(r):
    return {
        'record_id': r.record_id,
        'patient_id': r.patient_id,
        'tooth_number': r.tooth_number,
        'gum_decay': float(r.gum_decay) if r.gum_decay is not None else None,
        'symptom_notes': decrypt(r.symptom_notes),
        'symptom_codes': r.symptom_codes,
        'user_id': r.user_id,
        'edit_id': r.edit_id,
        'start_date': r.start_date.isoformat() if r.start_date else None,
        'change_date': r.change_date.isoformat() if r.change_date else None,
        'is_current': r.is_current(),
    }


def payload_to_dict(payload):
    if not isinstance(payload, dict):
        return payload
    payload = dict(payload)
    if payload.get('symptom_notes') is not None:
        payload['symptom_notes'] = decrypt(payload['symptom_notes'])
    return payload


def staged_edit_to_dict(e):
    return {
        'edit_id': e.edit_id,
        'patient_id': e.patient_id,
        'user_id': e.user_id,
        'tooth_number': e.tooth_number,
        'edit_payload': payload_to_dict(e.edit_payload),
        'original_payload': payload_to_dict(e.original_payload),
        'status': e.status,
        'reviewed_by': e.reviewed_by,
        'reviewed_at': e.reviewed_at.isoformat() if e.reviewed_at else None,
        'reject_reason': decrypt(e.reject_reason),
        'staged_by': e.author.username,
        'editor': e.editor.username if e.editor else None,
        'reviewer': e.reviewer.username if e.reviewer else None,
        'timestamp': e.timestamp.isoformat() if e.timestamp else None,
    }
