-- Decision replay moved to existing audit storage; its key/fingerprint/response must stay durable just as the old receipt did.
CREATE FUNCTION billing_protect_reconciliation_decision_replay() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD."eventType"='billing.reconciliation.decided' THEN
  RAISE EXCEPTION 'Billing reconciliation decision replay is immutable';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER "AuditEvent_reconciliation_decision_replay_immutable"
 BEFORE UPDATE OR DELETE ON "AuditEvent"
 FOR EACH ROW EXECUTE FUNCTION billing_protect_reconciliation_decision_replay();
