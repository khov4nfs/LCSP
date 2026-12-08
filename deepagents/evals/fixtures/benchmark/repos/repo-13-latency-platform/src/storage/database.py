class Table:
    def __init__(self, name, connection):
        self.name = name
        self.connection = connection

    def delete(self, row_id):
        self.connection.execute(f"DELETE FROM {self.name} WHERE id = ?", (row_id,))

    def delete_for(self, patient_id):
        self.connection.execute(f"DELETE FROM {self.name} WHERE patient_id = ?", (patient_id,))

    def anonymise(self, patient_id):
        self.connection.execute(f"UPDATE {self.name} SET patient_id = NULL WHERE patient_id = ?", (patient_id,))

    def older_than(self, cutoff):
        query = f"SELECT * FROM {self.name} WHERE created_at < ?"
        return self.connection.execute(query, (cutoff,)).fetchall()


class Database:
    TABLES = (
        "patients", "consents", "appointments", "triage_records", "clinic_links",
        "legal_holds", "incidents", "audit_events", "model_traces",
    )

    def __init__(self, connection):
        for name in self.TABLES:
            setattr(self, name, Table(name, connection))
