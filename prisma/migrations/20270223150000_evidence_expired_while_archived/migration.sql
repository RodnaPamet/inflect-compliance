-- Infleqt Audit, owner decision 24. The retention sweep also lapses a client's
-- file somebody had archived by hand; this says so, so that a longer period, or
-- none, ends the lapse and leaves the record archived. Read only beside
-- "expiredAt". Additive, with a constant default: no row is rewritten.
ALTER TABLE "Evidence" ADD COLUMN "expiredWhileArchived" BOOLEAN NOT NULL DEFAULT false;
