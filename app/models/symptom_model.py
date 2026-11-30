from app.db import db

class Symptom(db.Model):
    __tablename__ = 'symptoms'

    shorthand = db.Column(db.String(50), primary_key=True)
    formal_name = db.Column(db.String(255), nullable=False)
    description = db.Column(db.Text, nullable=False)

    def __repr__(self):
        return f'<Symptom {self.shorthand}>'
