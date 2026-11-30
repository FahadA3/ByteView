from flask import Blueprint, jsonify

from app.auth import require_auth
from app.db import db
from app.models import Symptom

bp = Blueprint('symptoms', __name__, url_prefix='/symtpoms')


@bp.route('', methods=['GET'])
@require_auth
def list_symptoms():
    symptoms = Symptom.query.order_by(Symptom.shorthand).all()
    return jsonify([
        {
            'shorthand': s.shorthand,
            'formal_name': s.formal_name,
            'description': s.description,
        } for s in symptoms
    ])


@bp.route('/<string:shorthand>', methods=['GET'])
@require_auth
def get_symptoms(shorthand):
    symptom = Symptom.query.get_or_404(shorthand)
    return jsonify({
        'shorthand': symptom.shorthand,
        'formal_name': symptom.formal_name,
        'description': symptom.description,
    })
