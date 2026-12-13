-- Inflect Business P02.H: an email about a module's record names the module.
--
-- The outbox processor sends a queued email only while the workspace still
-- holds every module it names, so an assignment email for a CRM or ERP task
-- queued before a grant was withdrawn, or before the workspace opted out, is
-- never sent. Every existing row and every email about the legacy product or
-- Platform names none. A constant default: no table rewrite.
ALTER TABLE "NotificationOutbox"
    ADD COLUMN "sourceModules" "GrantedModule"[] NOT NULL DEFAULT ARRAY[]::"GrantedModule"[];
