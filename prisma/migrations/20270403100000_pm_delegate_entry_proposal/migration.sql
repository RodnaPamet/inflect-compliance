-- H7: the server names each proposal of an agent in its session, once, as it is
-- queued, and whatever carries the proposal out asks which session that was.
--
-- Not unique. Until now an agent with a key of its own could name one proposal
-- twice, those entries stay (they are write-once), and a release from before this
-- one still writes for some minutes. That a proposal is named once from here on is
-- kept by the session's row, which whoever adds an entry holds first
-- (`DelegateRepository.namedIn`).
CREATE INDEX "DelegateEntry_proposal" ON "pm"."DelegateEntry"("tenantId", "proposalId")
 WHERE "proposalId" IS NOT NULL;
