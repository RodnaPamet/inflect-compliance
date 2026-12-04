-- Document parsing Phase 2.2 (docs/ai-architecture/ragflow.md): where in its
-- source a knowledge chunk was cut from, so a citation can say "page 4,
-- table 2" rather than only naming the file.
--
--   page         the page the chunk starts on; NULL for a source with no
--                pages (a policy version's text, a plain-text file)
--   sectionPath  the chain of headings above the chunk, ` > `-joined.
--                Document text, so ENCRYPTED like `text` (Epic B manifest,
--                src/lib/security/encrypted-fields.ts); NULL before the first
--                heading and for every `paragraph@1` chunk
--   kind         'text' or 'table'. Every existing row is text, which is what
--                the default records; a table chunk is one table rendered as
--                Markdown.
--
-- Additive and nullable (or defaulted), so a container still running the
-- previous build reads and writes the table unchanged during a rolling
-- deploy. RLS is unchanged: the table's tenant_isolation and
-- superuser_bypass policies cover every column.

ALTER TABLE "KnowledgeChunk"
    ADD COLUMN "page" INTEGER,
    ADD COLUMN "sectionPath" TEXT,
    ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'text';

ALTER TABLE "KnowledgeChunk"
    ADD CONSTRAINT "KnowledgeChunk_kind_check" CHECK ("kind" IN ('text', 'table')),
    ADD CONSTRAINT "KnowledgeChunk_page_check" CHECK ("page" IS NULL OR "page" >= 1);
