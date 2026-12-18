# 2026-12-18 — The Bulgarian dictionary in the postgres-pgvector image (P7, the image)

**Commit:** pull request P7 of `docs/inflect-business/islestone-module.md`

## Design

Owner decision 813 keeps this repository's PostgreSQL 16 Alpine image and adds
Islestone's Bulgarian dictionary to it, so the PM module's text search runs on the
same database as everything else. The image gains one layer: the two dictionary
files are copied in, checked against the hashes `deploy/postgres/dictionary.json`
records (`sha256sum -c`), and installed into `$SHAREDIR/tsearch_data`. Their
licence, copyright statement and statement of change go under
`/usr/share/doc/postgres-pgvector/bgoffice-bulgarian/`. `smoke.sh` proves the
layer works on the image it builds: it creates the three extensions the module's
indexes use and a throwaway configuration mapped as the module's will be, and
compares the stems of seven fixtures.

## Files

| File | Role |
|---|---|
| `deploy/postgres/tsearch_data/*` | The dictionary, its licence, copyright and README (from Islestone, unchanged) |
| `deploy/postgres/dictionary.json` | The record of the source, the licence and the hashes |
| `deploy/postgres/Dockerfile`, `deploy/postgres/smoke.sh` | The install layer and its proof |
| `tests/guards/postgres-dictionary-pinned.test.ts` | Files ↔ record ↔ `docs/attributions.md` ↔ Dockerfile ↔ NOTICE |
| `tests/guards/postgres-pgvector-image.test.ts` | The instruction set and the smoke checks |
| `docs/attributions.md`, `NOTICE`, `.gitattributes` | The licence record, the notice, byte-exact checkout |

## Decisions

- **The licence record is `docs/attributions.md`.** This repository has no ADR for
  third-party licence exceptions (Islestone's was ADR 0007 E10), and the licence
  gate reads npm packages only, so the guard holds the record to the attributions
  section instead.
- **The image creates no text-search object.** A dictionary or configuration made
  in a migration needs the files on the server, and CI and production read the
  published `16-alpine` image until it is republished and production's Postgres is
  recreated on it. Decision 841 puts the configuration in A11, after the image is republished and production's Postgres runs it.
- **`btree_gin` and `btree_gist` need no build step.** They are contrib modules the
  official image already carries; the smoke test creates them so the image is
  proven to serve the module's indexes.
