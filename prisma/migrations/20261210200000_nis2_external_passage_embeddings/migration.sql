-- NIS2 external assessment, step 2a (#6288, epic #6286): passage embeddings.
--
-- Each readable passage of an external assessment is embedded once, by the
-- deployment's own embedding service, so the evaluation can pick the passages
-- closest to each NIS2 question (owner decision, 2026-12-10). A passage is
-- written once and never edited, so its vector lives on its own row: two
-- nullable columns, filled by the extraction job and by the evaluation's
-- catch-up, through raw SQL only.
--
-- The extension already exists: migration 20261115190000_knowledge_vector_store
-- created it. `embedding` is the untyped `vector`, as KnowledgeChunkEmbedding's
-- is, so a change of configured model needs no migration; retrieval compares
-- only vectors of the configured model. No index: a search reads one
-- assessment's passages (at most a few thousand rows), exactly.
--
-- Additive and nullable: a running container that predates it never names the
-- columns, and Prisma never selects an Unsupported column.

ALTER TABLE "Nis2ExternalAssessmentChunk"
    ADD COLUMN "embeddingModel" TEXT,
    ADD COLUMN "embedding" vector;

ALTER TABLE "Nis2ExternalAssessmentChunk" ADD CONSTRAINT "Nis2ExternalAssessmentChunk_embedding_pair"
    CHECK (("embeddingModel" IS NULL) = ("embedding" IS NULL));

ALTER TABLE "Nis2ExternalAssessmentChunk" ADD CONSTRAINT "Nis2ExternalAssessmentChunk_embeddingModel_check"
    CHECK ("embeddingModel" IS NULL OR length("embeddingModel") BETWEEN 1 AND 200);
