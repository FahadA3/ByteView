from sqlalchemy.dialects.postgresql import JSONB

from app.db import db

class StagedEdit(db.Model):
    __tablename__ = 'staged_edits'

    edit_id = db.Column(db.Integer, primary_key=True)
    patient_id = db.Column(db.Integer, db.ForeignKey('patients.patient_id'), nullable=False)
    user_id = db.Column(db.Integer, db.ForeignKey('users.id'), nullable=False)
    tooth_number = db.Column(db.Integer, nullable=True)
    edit_payload = db.Column(JSONB, nullable=False)
    status = db.Column(db.String(50), nullable=False, default='Staged')
    reviewed_by = db.Column(db.Integer, db.ForeignKey('users.id'), nullable=True)
    reviewed_at = db.Column(db.DateTime, nullable=True)
    reject_reason = db.Column(db.Text, nullable=True)
    # Set when a dentist edits the change before reviewing it.
    edited_by = db.Column(db.Integer, db.ForeignKey('users.id'), nullable=True)
    original_payload = db.Column(JSONB(none_as_null=True), nullable=True)
    timestamp = db.Column(db.DateTime, default=db.func.current_timestamp(), nullable=False)

    patient = db.relationship('Patient', backref=db.backref('staged_edits'))
    author = db.relationship('User', foreign_keys=[user_id], backref=db.backref('staged_edits_created'))
    reviewer = db.relationship('User', foreign_keys=[reviewed_by], backref=db.backref('staged_edits_reviewed'))
    editor = db.relationship('User', foreign_keys=[edited_by], backref=db.backref('staged_edits_edited'))

    def __repr__(self):
        return f'<StagedEdit {self.tooth_number} for Patient {self.patient_id}>'

    def is_pending(self):
        return self.status == 'Staged'
