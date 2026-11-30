from datetime import datetime

from flask import Blueprint, request, jsonify, g

from app.auth import require_auth, require_role
from app.db import db
from app.models import Patient, ToothRecord, StagedEdit, Symptom, AuditLog
from app.utils import record_to_dict, staged_edit_to_dict
from app.encryption import encrypt

bp = Blueprint('review', __name__, url_prefix='/review')


def _log_audit(patient_id, user_id, action, description, record_id=None, edit_id=None):
    entry = AuditLog(
        patient_id=patient_id,
        user_id=user_id,
        record_id=record_id,
        edit_id=edit_id,
        action=action,
        action_description=description,
    )
    db.session.add(entry)


def _valid_symptom_codes(codes):
    if codes is None:
        return True
    if not isinstance(codes, list):
        return False
    valid = {s.shorthand for s in Symptom.query.all()}
    return all(isinstance(c, str) and c in valid for c in codes)


@bp.route('/staging/queue', methods=['GET'])
@require_auth
@require_role('Dentist')
def staging_queue():
    edits = (StagedEdit.query
             .filter_by(status='Staged')
             .order_by(StagedEdit.timestamp.asc())
             .all())
    return jsonify([staged_edit_to_dict(e) for e in edits])


@bp.route('/<int:edit_id>', methods=['GET'])
@require_auth
@require_role('Dentist')
def get_staged_edit(edit_id):
    edit = StagedEdit.query.get_or_404(edit_id)
    return jsonify(staged_edit_to_dict(edit))


@bp.route('/<int:edit_id>', methods=['PUT'])
@require_auth
@require_role('Dentist')
def edit(edit_id):
    staged = StagedEdit.query.get_or_404(edit_id)
    if staged.status != 'Staged':
        return jsonify(error='edit is not in Staged status'), 400

    data = request.get_json(silent=True) or {}
    payload = dict(staged.edit_payload) if isinstance(staged.edit_payload, dict) else {}

    if 'tooth_number' in data:
        tn = data['tooth_number']
        if tn is not None:
            try:
                tn = int(tn)
            except (TypeError, ValueError):
                return jsonify(error='invalid tooth_number'), 400
            if not (1 <= tn <= 32):
                return jsonify(error='tooth_number must be 1-32 or null'), 400
        staged.tooth_number = tn

    if 'gum_decay' in data:
        gd = data['gum_decay']
        if gd is not None:
            try:
                gd = float(gd)
            except (TypeError, ValueError):
                return jsonify(error='invalid gum_decay'), 400
            if not (0.0 <= gd <= 10.0):
                return jsonify(error='gum_decay must be 0.0-10.0'), 400
            payload['gum_decay'] = gd
        else:
            payload.pop('gum_decay', None)

    if 'symptom_notes' in data:
        notes = data['symptom_notes']
        if notes:
            payload['symptom_notes'] = encrypt(notes)
        else:
            payload.pop('symptom_notes', None)

    if 'symptom_codes' in data:
        codes = data['symptom_codes']
        if codes is None:
            payload.pop('symptom_codes', None)
        else:
            if not _valid_symptom_codes(codes):
                return jsonify(error='invalid symptom_codes'), 400
            payload['symptom_codes'] = codes

    if not payload:
        return jsonify(error='edit_payload must not be empty'), 400

    staged.edit_payload = payload
    db.session.add(staged)
    _log_audit(staged.patient_id, g.user.id, 'UPDATE',
               'Edited staged edit', edit_id=staged.edit_id)
    db.session.commit()
    return jsonify(staged_edit_to_dict(staged))


@bp.route('/<int:edit_id>/approve', methods=['POST'])
@require_auth
@require_role('Dentist')
def approve(edit_id):
    staged = StagedEdit.query.get_or_404(edit_id)
    if staged.status != 'Staged':
        return jsonify(error='edit is not in Staged status'), 400
    if staged.user_id == g.user.id:
        return jsonify(error='cannot approve your own edit'), 403

    payload = staged.edit_payload if isinstance(staged.edit_payload, dict) else {}

    existing = (ToothRecord.query
                .filter_by(patient_id=staged.patient_id, tooth_number=staged.tooth_number, change_date=None)
                .first())
    if existing is not None:
        existing.change_date = datetime.utcnow()
        db.session.add(existing)
        _log_audit(staged.patient_id, g.user.id, 'ARCHIVE',
                   'Archived prior tooth record', record_id=existing.record_id)

    gum_decay = payload.get('gum_decay', None)
    symptom_notes = payload.get('symptom_notes', None)  # already encrypted
    symptom_codes = payload.get('symptom_codes', None)

    new_record = ToothRecord(
        patient_id=staged.patient_id,
        tooth_number=staged.tooth_number,
        gum_decay=gum_decay,
        symptom_notes=symptom_notes,
        symptom_codes=symptom_codes,
        user_id=g.user.id,
        edit_id=staged.edit_id,
        start_date=datetime.utcnow(),
    )
    db.session.add(new_record)
    db.session.flush()

    staged.status = 'Approved'
    staged.reviewed_by = g.user.id
    staged.reviewed_at = datetime.utcnow()
    db.session.add(staged)

    _log_audit(staged.patient_id, g.user.id, 'APPROVE_EDIT',
               'Approved staged edit', record_id=new_record.record_id, edit_id=staged.edit_id)
    db.session.commit()
    return jsonify(record_to_dict(new_record)), 200


@bp.route('/<int:edit_id>/reject', methods=['POST'])
@require_auth
@require_role('Dentist')
def reject(edit_id):
    staged = StagedEdit.query.get_or_404(edit_id)
    if staged.status != 'Staged':
        return jsonify(error='edit is not in Staged status'), 400
    if staged.user_id == g.user.id:
        return jsonify(error='cannot reject your own edit'), 403

    staged.status = 'Rejected'
    staged.reviewed_by = g.user.id
    staged.reviewed_at = datetime.utcnow()
    db.session.add(staged)
    _log_audit(staged.patient_id, g.user.id, 'REJECT_EDIT',
               'Rejected staged edit', edit_id=staged.edit_id)
    db.session.commit()
    return jsonify(staged_edit_to_dict(staged)), 200
