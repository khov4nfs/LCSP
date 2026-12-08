def active_hold(db, patient_id):
    for hold in db.legal_holds.for_subject(patient_id):
        if hold.released_at is None:
            return hold
    return None
