from datetime import datetime

from flask import Blueprint, request, jsonify, g
from sqlalchemy.orm import joinedload

from app.auth import require_auth, require_role
from app.db import db
from app.models import Patient, ToothRecord, StagedEdit, Symptom
from app.utils import patient_to_dict, record_to_dict, staged_edit_to_dict, log_audit
from app.encryption import encrypt

bp = Blueprint('review', __name__, url_prefix='/review')

REJECT_REASON_MAX_LENGTH = 500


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
    # Load each edit's patient and staff along with it, instead of one query each.
    edits = (StagedEdit.query
             .options(
                 joinedload(StagedEdit.patient),
                 joinedload(StagedEdit.author),
                 joinedload(StagedEdit.editor),
             )
             .filter_by(status='Staged')
             .order_by(StagedEdit.timestamp.asc())
             .all())

    # One query for every current record, instead of one per staged edit.
    patient_ids = {e.patient_id for e in edits}
    records = (ToothRecord.query
               .filter(ToothRecord.patient_id.in_(patient_ids), ToothRecord.change_date.is_(None))
               .all())
    current_records = {(r.patient_id, r.tooth_number): record_to_dict(r) for r in records}

    return jsonify([
        {
            **staged_edit_to_dict(e),
            'patient': patient_to_dict(e.patient),
            'current_record': current_records.get((e.patient_id, e.tooth_number)),
        } for e in edits
    ])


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

    # Only the first edit saves the original, so it is always the assistant's version.
    if staged.original_payload is None:
        staged.original_payload = staged.edit_payload
    staged.edit_payload = payload
    staged.edited_by = g.user.id
    db.session.add(staged)
    log_audit(staged.patient_id, g.user.id, 'UPDATE',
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
        log_audit(staged.patient_id, g.user.id, 'ARCHIVE',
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

    log_audit(staged.patient_id, g.user.id, 'APPROVE_EDIT',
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

    data = request.get_json(silent=True) or {}
    reason = data.get('reason')
    if reason is not None and not isinstance(reason, str):
        return jsonify(error='invalid reason'), 400
    if reason and len(reason) > REJECT_REASON_MAX_LENGTH:
        return jsonify(error=f'reason must be {REJECT_REASON_MAX_LENGTH} characters or fewer'), 400

    staged.status = 'Rejected'
    staged.reject_reason = encrypt(reason) if reason else None
    staged.reviewed_by = g.user.id
    staged.reviewed_at = datetime.utcnow()
    db.session.add(staged)
    log_audit(staged.patient_id, g.user.id, 'REJECT_EDIT',
               'Rejected staged edit', edit_id=staged.edit_id)
    db.session.commit()
    return jsonify(staged_edit_to_dict(staged)), 200
