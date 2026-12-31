-- Launch gate H7: a rule that hands a work item to an agent starts a run that is
-- paid for, so an hour counts those apart from the other executions, under the
-- same two keys after `agents:`. Every key that is there now stays one, and the
-- counts are kept two days, so checking them again takes no time.

ALTER TABLE "pm"."TenantAutomationUsage" DROP CONSTRAINT "TenantAutomationUsage_scope_shape";
ALTER TABLE "pm"."TenantAutomationUsage" ADD CONSTRAINT "TenantAutomationUsage_scope_shape" CHECK ("scope" ~ '^(agents:)?(workspace|rule:[a-z0-9]{1,64})$');
