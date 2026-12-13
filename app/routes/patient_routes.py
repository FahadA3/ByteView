from datetime import date

from flask import Blueprint, request, jsonify, g

from app.auth import require_auth, require_role
from app.db import db
from app.models import Patient, ToothRecord
from app.utils import patient_to_dict, record_to_dict, log_audit
from app.encryption import encrypt, hash_name

bp = Blueprint('patients', __name__, url_prefix='/patients')

CLINICAL_ROLES = ('Dentist', 'Dental Assistant')


@bp.route('/search', methods=['GET'])
@require_auth
@require_role(*CLINICAL_ROLES)
def search():
    query = Patient.query
    args = request.args

    if args.get('patient_id'):
        try:
            query = query.filter(Patient.patient_id == int(args.get('patient_id')))
        except (TypeError, ValueError):
            return jsonify(error='invalid patient_id'), 400
    if args.get('dob'):
        try:
            query = query.filter(Patient.dob == date.fromisoformat(args.get('dob')))
        except ValueError:
            return jsonify(error='invalid dob'), 400
    if args.get('first_name'):
        query = query.filter(Patient.first_name_hash == hash_name(args.get('first_name')))
    if args.get('last_name'):
        query = query.filter(Patient.last_name_hash == hash_name(args.get('last_name')))

    patients = query.order_by(Patient.patient_id).limit(200).all()
    return jsonify([patient_to_dict(p) for p in patients])


@bp.route('/register', methods=['POST'])
@require_auth
@require_role('Dental Assistant')
def register():
    data = request.get_json(silent=True) or {}
    first_name = data.get('first_name')
    last_name = data.get('last_name')
    dob_raw = data.get('dob')

    if not first_name or not last_name or not dob_raw:
        return jsonify(error='first_name, last_name, and dob are required'), 400
    try:
        dob = date.fromisoformat(dob_raw)
    except (TypeError, ValueError):
        return jsonify(error='invalid dob (expected YYYY-MM-DD)'), 400

    patient = Patient(
        first_name=encrypt(first_name),
        last_name=encrypt(last_name),
        first_name_hash=hash_name(first_name),
        last_name_hash=hash_name(last_name),
        dob=dob,
        phone=encrypt(data.get('phone')) if data.get('phone') else None,
        email=encrypt(data.get('email')) if data.get('email') else None,
    )
    db.session.add(patient)
    db.session.flush()
    log_audit(patient.patient_id, g.user.id, 'CREATE', 'Registered patient')
    db.session.commit()
    return jsonify(patient_to_dict(patient)), 201


@bp.route('/<int:patient_id>', methods=['GET'])
@require_auth
@require_role(*CLINICAL_ROLES)
def get_patient(patient_id):
    patient = Patient.query.get_or_404(patient_id)
    return jsonify(patient_to_dict(patient))


@bp.route('/<int:patient_id>', methods=['PUT'])
@require_auth
@require_role(*CLINICAL_ROLES)
def update_patient(patient_id):
    patient = Patient.query.get_or_404(patient_id)
    data = request.get_json(silent=True) or {}

    # Activation status is Dentist-only (same rule as /deactivate).
    if 'is_active' in data and g.user.role != 'Dentist':
        return jsonify(error='only a Dentist can change is_active'), 403

    changed = []
    if 'first_name' in data and data['first_name']:
        patient.first_name = encrypt(data['first_name'])
        patient.first_name_hash = hash_name(data['first_name'])
        changed.append('first_name')
    if 'last_name' in data and data['last_name']:
        patient.last_name = encrypt(data['last_name'])
        patient.last_name_hash = hash_name(data['last_name'])
        changed.append('last_name')
    if 'dob' in data and data['dob']:
        try:
            patient.dob = date.fromisoformat(data['dob'])
        except (TypeError, ValueError):
            return jsonify(error='invalid dob (expected YYYY-MM-DD)'), 400
        changed.append('dob')
    if 'phone' in data:
        patient.phone = encrypt(data['phone']) if data['phone'] else None
        changed.append('phone')
    if 'email' in data:
        patient.email = encrypt(data['email']) if data['email'] else None
        changed.append('email')
    if 'is_active' in data:
        patient.is_active = bool(data['is_active'])
        changed.append('is_active')

    if changed:
        # Field names only -- never PHI values.
        log_audit(patient.patient_id, g.user.id, 'UPDATE',
                  'Updated patient fields: ' + ', '.join(changed))
    db.session.commit()
    return jsonify(patient_to_dict(patient))


@bp.route('/<int:patient_id>/deactivate', methods=['POST'])
@require_auth
@require_role('Dentist')
def deactivate_patient(patient_id):
    patient = Patient.query.get_or_404(patient_id)
    patient.is_active = False
    log_audit(patient.patient_id, g.user.id, 'ARCHIVE', 'Deactivated patient')
    db.session.commit()
    return jsonify(patient_to_dict(patient))


@bp.route('/<int:patient_id>/history', methods=['GET'])
@require_auth
@require_role(*CLINICAL_ROLES)
def view_history(patient_id):
    Patient.query.get_or_404(patient_id)
    records = (ToothRecord.query
               .filter_by(patient_id=patient_id)
               .order_by(ToothRecord.start_date.asc())
               .all())
    return jsonify([record_to_dict(r) for r in records])
