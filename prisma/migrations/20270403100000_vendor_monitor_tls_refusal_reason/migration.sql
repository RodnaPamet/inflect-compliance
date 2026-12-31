-- Web Bot Auth 2.3: the vendor page can say a site opted out.
--
-- `VendorMonitor.tlsRefusalReason` keeps why the latest TLS-grade fetch was
-- REFUSED when the site's robots.txt said so (`ROBOTS`). Until now the reason
-- reached the metric and the audit row only, so the page called an opt-out and
-- a block at the door by the same sentence.
--
-- Additive and nullable: no backfill, because a past run's reason is not in the
-- row it left. The CHECK pins the vocabulary. It does not pair the reason with
-- the outcome: a container that predates the column writes `tlsFetchOutcome`
-- and leaves the reason alone, and a pairing CHECK would refuse its update
-- during a rolling deploy or after a rollback.
ALTER TABLE "VendorMonitor" ADD COLUMN "tlsRefusalReason" TEXT;

ALTER TABLE "VendorMonitor" ADD CONSTRAINT "VendorMonitor_tlsRefusalReason_known"
    CHECK ("tlsRefusalReason" IS NULL OR "tlsRefusalReason" IN ('ROBOTS'));
