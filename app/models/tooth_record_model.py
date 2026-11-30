from app.db import db

class ToothRecord(db.Model):
    __tablename__ = 'tooth_records'

    record_id = db.Column(db.Integer, primary_key=True)
    patient_id = db.Column(db.Integer, db.ForeignKey('patients.patient_id'), nullable=False)
    tooth_number = db.Column(db.Integer, nullable=True)
    gum_decay = db.Column(db.Numeric(3, 1), nullable=True)
    symptom_notes = db.Column(db.Text, nullable=True)
    symptom_codes = db.Column(db.ARRAY(db.String), nullable=True)
    user_id = db.Column(db.Integer, db.ForeignKey('users.id'), nullable=False)
    edit_id = db.Column(db.Integer, db.ForeignKey('staged_edits.edit_id'), unique=True, nullable=True)
    start_date = db.Column(db.DateTime, nullable=False, default=db.func.current_timestamp())
    # Set explicitly when a record is archived; never auto-set on UPDATE.
    change_date = db.Column(db.DateTime, nullable=True)

    patient = db.relationship('Patient', backref=db.backref('tooth_records'))
    author = db.relationship('User', foreign_keys=[user_id], backref=db.backref('created_tooth_records'))
    staged_edit = db.relationship('StagedEdit', foreign_keys=[edit_id], backref=db.backref('tooth_record'))

    def __repr__(self):
        return f'<ToothRecord {self.tooth_number} for Patient {self.patient_id}>'

    def is_current(self):
        return self.change_date is None

    def is_wholemouth(self):
        return self.tooth_number is None
