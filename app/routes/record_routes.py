from datetime import datetime

from flask import Blueprint, request, jsonify, g

from app.auth import require_auth, require_role
from app.db import db
from app.models import Patient, ToothRecord, StagedEdit, Symptom
from app.utils import record_to_dict, staged_edit_to_dict, log_audit
from app.encryption import encrypt

bp = Blueprint('record', __name__, url_prefix='/record')


def _valid_symptom_codes(codes):
    if codes is None:
        return True
    if not isinstance(codes, list):
        return False
    valid = {s.shorthand for s in Symptom.query.all()}
    return all(isinstance(c, str) and c in valid for c in codes)


@bp.route('/<int:patient_id>', methods=['GET'])
@require_auth
@require_role('Dentist', 'Dental Assistant')
def get_record(patient_id):
    Patient.query.get_or_404(patient_id)
    records = (ToothRecord.query
               .filter_by(patient_id=patient_id, change_date=None)
               .order_by(ToothRecord.tooth_number.asc().nullsfirst())
               .all())
    return jsonify([record_to_dict(r) for r in records])


@bp.route('/<int:patient_id>/staged', methods=['GET'])
@require_auth
@require_role('Dentist', 'Dental Assistant')
def get_staged_edits(patient_id):
    Patient.query.get_or_404(patient_id)
    edits = (StagedEdit.query
             .filter_by(patient_id=patient_id)
             .order_by(StagedEdit.timestamp.asc())
             .all())
    return jsonify([staged_edit_to_dict(e) for e in edits])


@bp.route('/<int:patient_id>/symptoms', methods=['POST'])
@require_auth
@require_role('Dentist', 'Dental Assistant')
def add_symptom(patient_id):
    patient = Patient.query.get_or_404(patient_id)
    data = request.get_json(silent=True) or {}

    # tooth_number: None/omitted => whole mouth
    tooth_number = data.get('tooth_number', None)
    if tooth_number is not None:
        try:
            tooth_number = int(tooth_number)
        except (TypeError, ValueError):
            return jsonify(error='invalid tooth_number'), 400
        if not (1 <= tooth_number <= 32):
            return jsonify(error='tooth_number must be 1-32 or null'), 400

    gum_decay = data.get('gum_decay', None)
    if gum_decay is not None:
        try:
            gum_decay = float(gum_decay)
        except (TypeError, ValueError):
            return jsonify(error='invalid gum_decay'), 400
        if not (0.0 <= gum_decay <= 10.0):
            return jsonify(error='gum_decay must be 0.0-10.0'), 400

    symptom_notes = data.get('symptom_notes', None)
    if symptom_notes is not None and not isinstance(symptom_notes, str):
        return jsonify(error='invalid symptom_notes'), 400

    symptom_codes = data.get('symptom_codes', None)
    if symptom_codes is not None and not _valid_symptom_codes(symptom_codes):
        return jsonify(error='invalid symptom_codes'), 400

    if gum_decay is None and not symptom_notes and not symptom_codes:
        return jsonify(error='at least one of gum_decay, symptom_notes, symptom_codes is required'), 400

    is_dentist = g.user.role == 'Dentist'

    if is_dentist:
        existing = (ToothRecord.query
                    .filter_by(patient_id=patient_id, tooth_number=tooth_number, change_date=None)
                    .first())

        if existing is not None:
            existing.change_date = datetime.utcnow()
            db.session.add(existing)
            log_audit(patient_id, g.user.id, 'ARCHIVE',
                       'Archived prior tooth record', record_id=existing.record_id)

        encrypted_notes = encrypt(symptom_notes) if symptom_notes else None
        new_record = ToothRecord(
            patient_id=patient_id,
            tooth_number=tooth_number,
            gum_decay=gum_decay,
            symptom_notes=encrypted_notes,
            symptom_codes=symptom_codes,
            user_id=g.user.id,
            start_date=datetime.utcnow(),
        )
        db.session.add(new_record)
        db.session.flush()
        action = 'CREATE' if existing is None else 'UPDATE'
        log_audit(patient_id, g.user.id, action,
                   'Created tooth record', record_id=new_record.record_id)

        db.session.commit()
        return jsonify(record_to_dict(new_record)), 201

    # Dental Assistant -> staged
    payload = {}
    if gum_decay is not None:
        payload['gum_decay'] = gum_decay
    if symptom_notes:
        payload['symptom_notes'] = encrypt(symptom_notes)
    if symptom_codes:
        payload['symptom_codes'] = symptom_codes
    if not payload:
        return jsonify(error='empty payload'), 400

    staged = StagedEdit(
        patient_id=patient_id,
        user_id=g.user.id,
        tooth_number=tooth_number,
        edit_payload=payload,
        status='Staged',
    )
    db.session.add(staged)
    db.session.flush()
    log_audit(patient_id, g.user.id, 'STAGE_EDIT',
               'Staged tooth record edit', edit_id=staged.edit_id)
    db.session.commit()
    return jsonify(staged_edit_to_dict(staged)), 201


@bp.route('/<int:patient_id>/tooth/<int:tooth_number>', methods=['GET'])
@require_auth
@require_role('Dentist', 'Dental Assistant')
def get_tooth(patient_id, tooth_number):
    if not (1 <= tooth_number <= 32):
        return jsonify(error='tooth_number must be 1-32'), 400
    Patient.query.get_or_404(patient_id)
    record = (ToothRecord.query
              .filter_by(patient_id=patient_id, tooth_number=tooth_number, change_date=None)
              .first())
    if record is None:
        return jsonify(error='no current record for this tooth'), 404
    return jsonify(record_to_dict(record))


@bp.route('/<int:patient_id>/tooth/<int:tooth_number>/history', methods=['GET'])
@require_auth
@require_role('Dentist', 'Dental Assistant')
def get_tooth_history(patient_id, tooth_number):
    if not (1 <= tooth_number <= 32):
        return jsonify(error='tooth_number must be 1-32'), 400
    Patient.query.get_or_404(patient_id)
    records = (ToothRecord.query
               .filter_by(patient_id=patient_id, tooth_number=tooth_number)
               .order_by(ToothRecord.start_date.asc())
               .all())
    return jsonify([record_to_dict(r) for r in records])
