from datetime import datetime, timezone


def record_model_trace(db, patient_id, model, trace_id):
    db.model_traces.insert(
        patient_id=patient_id,
        model=model,
        trace_id=trace_id,
        incident_id=None,
        created_at=datetime.now(timezone.utc),
    )


def attach_to_incident(db, incident_id, trace_ids):
    for trace_id in trace_ids:
        db.model_traces.update(trace_id, incident_id=incident_id)
