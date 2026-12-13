-- Microsoft Agent 365 telemetry, Step 3b (#6338): the exporter sweeps the
-- outbox ACROSS tenants by what is due (status = 'PENDING', nextAttemptAt <=
-- now, oldest first). The tenantId-leading index serves an operator re-run of
-- one tenant; this one serves the system sweep.
CREATE INDEX "Agent365TelemetryExport_status_nextAttemptAt_idx"
    ON "Agent365TelemetryExport"("status", "nextAttemptAt");
