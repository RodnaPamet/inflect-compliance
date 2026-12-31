-- Two more things a file sent in pieces may be for (Infleqt Audit 5): a
-- Client's file on an evidence request, and the audit firm's template file on
-- one. Both name the request, which "StoredUpload_target_named" already asks.
--
-- Widening only: every row the old list admits the new one admits, and the
-- version before this one treats an unknown purpose as not its own.
ALTER TABLE "StoredUpload"
    DROP CONSTRAINT "StoredUpload_purpose_known",
    ADD CONSTRAINT "StoredUpload_purpose_known"
        CHECK ("uploadPurpose" IN ('EVIDENCE_FILE', 'EVIDENCE_REPLACEMENT', 'CONTROL_EVIDENCE', 'NIS2_EXTERNAL_FILE',
            'CLIENT_REQUEST_FILE', 'REQUEST_TEMPLATE_FILE'));
