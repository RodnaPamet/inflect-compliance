-- Service-organisation report types on VendorDocument (#6017), deploy 1 of 2.
--
-- ISA 402 has a user auditor rely on a service organisation's report: SOC 1
-- (Type 1 or Type 2), or ISAE 3402 outside the US, and the bridge letter that
-- covers the gap between the report's period and the user's year end. This
-- deploy only ADDS the three values: every reader of VendorDocument.type
-- handles them, and no writer accepts them until deploy 2
-- (`SERVICE_ORGANISATION_REPORT_TYPES_RECORDABLE` in
-- src/lib/vendor-document-types.ts). So no running container ever reads a row
-- carrying a value its Prisma client was not generated with.
--
-- ADD VALUE, never RENAME or DROP: an added value breaks no cast an old
-- container emits. Appended; nothing orders by this enum.
--
-- Alone in its migration: a value added by ADD VALUE cannot be used in the
-- same transaction that adds it.
ALTER TYPE "VendorDocumentType" ADD VALUE IF NOT EXISTS 'SOC1_TYPE1';
ALTER TYPE "VendorDocumentType" ADD VALUE IF NOT EXISTS 'SOC1_TYPE2';
ALTER TYPE "VendorDocumentType" ADD VALUE IF NOT EXISTS 'BRIDGE_LETTER';
