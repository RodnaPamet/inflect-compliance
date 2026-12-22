-- Islestone module A11a: the PM module's text-search configuration
-- `pm.pm_bg_en` (module map; Islestone's sub-phase 2.7f, migration
-- `20261207120000_search_configuration`, same licensor; its ADR 0008 D2 and
-- owner decisions 126 and 145 to 147; this map's decisions 813 and 841).
--
--   1. `btree_gin`, a contrib extension the image carries: it lets a GIN index
--      lead with the scalar `tenantId`. `pg_trgm` and `btree_gist` are there.
--   2. The Bulgarian Hunspell dictionary `pm.bulgarian_hunspell`: PostgreSQL's
--      `ispell` template over `bulgarian.dict` and `bulgarian.affix`, which
--      only this repository's Postgres image carries
--      (deploy/postgres/Dockerfile, P7).
--   3. The configuration: a copy of `english` (Latin words through
--      `english_stem`, with its stop list), whose other-letter words (Cyrillic,
--      accented Latin) go through the Bulgarian dictionary, then `simple`, so
--      a word the dictionary does not know is indexed as typed.
--   4. The fixtures: a fixed list of Bulgarian inflections and English words
--      must stem to their lemmas, or the migration fails.
--
-- FAIL CLOSED (decision 841). On a server without the two files step 2 raises
-- and names the operator's step, so the deploy stops before anything reads the
-- configuration. Nothing here, or anywhere, falls back to `simple` or
-- `english`.
--
-- The fixture list is `SEARCH_CONFIGURATION_FIXTURES` in
-- src/lib/modules/pm/contract/search-configuration.ts too (the startup and readiness checks);
-- tests/unit/pm/search-configuration.test.ts holds the two equal.
--
-- Additive: the previous image reads none of it. Rollback:
-- `DROP TEXT SEARCH CONFIGURATION "pm"."pm_bg_en";` and
-- `DROP TEXT SEARCH DICTIONARY "pm"."bulgarian_hunspell";`.

-- ─── 1) The extension ─────────────────────────────────────────────

CREATE EXTENSION IF NOT EXISTS btree_gin;

-- ─── 2) The dictionary ────────────────────────────────────────────

DO $$
BEGIN
    CREATE TEXT SEARCH DICTIONARY "pm"."bulgarian_hunspell" (
        TEMPLATE = ispell,
        DictFile = bulgarian,
        AffFile = bulgarian
    );
EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'pm.pm_bg_en: the Bulgarian dictionary could not be loaded (%). This Postgres does not run the image that carries bulgarian.dict and bulgarian.affix in $SHAREDIR/tsearch_data (deploy/postgres/Dockerfile, ghcr.io/rodnapamet/postgres-pgvector:16-alpine). Move the database onto it first: run the VM apply actions postgres-refresh-preflight and postgres-refresh (docs/deployment.md, "postgres: the image carries pgvector"), then deploy again.', SQLERRM
        USING ERRCODE = 'undefined_file';
END
$$;

-- ─── 3) The configuration ─────────────────────────────────────────

CREATE TEXT SEARCH CONFIGURATION "pm"."pm_bg_en" (COPY = pg_catalog.english);
ALTER TEXT SEARCH CONFIGURATION "pm"."pm_bg_en"
    ALTER MAPPING FOR word, hword, hword_part WITH "pm"."bulgarian_hunspell", simple;

-- ─── 4) The fixtures ──────────────────────────────────────────────

DO $$
DECLARE
    f record;
    got text;
BEGIN
    FOR f IN SELECT * FROM (VALUES
        ('книгите', 'книга'),
        ('задачата', 'задача'),
        ('задачи', 'задача'),
        ('проектите', 'проект'),
        ('коментарите', 'коментар'),
        ('потребителите', 'потребител'),
        ('сроковете', 'срок'),
        ('срокът', 'срок'),
        ('въпросите', 'въпрос'),
        ('отговорът', 'отговор'),
        ('работихме', 'работя'),
        ('държавата', 'държава'),
        ('Задачата', 'задача'),
        ('running', 'run'),
        ('tests', 'test'),
        ('fixing', 'fix'),
        ('щъркелоподобни', 'щъркелоподобни')
    ) AS t(input, lexeme)
    LOOP
        got := array_to_string(tsvector_to_array(to_tsvector('pm.pm_bg_en', f.input)), ' ');
        IF got IS DISTINCT FROM f.lexeme THEN
            RAISE EXCEPTION 'pm.pm_bg_en: "%" stems to "%", expected "%". The Bulgarian dictionary in this image is not the pinned one (deploy/postgres/dictionary.json).', f.input, got, f.lexeme
                USING ERRCODE = 'data_exception';
        END IF;
    END LOOP;
END
$$;
