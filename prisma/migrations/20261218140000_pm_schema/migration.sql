-- The PM module's Postgres schema (owner decision 808; the Islestone module
-- map, section 4, pull request P6).
--
-- `prisma/schema/base.prisma` now names two schemas, `public` and `pm`, and
-- every declaration of GRC, Audit, CRM, ERP and Platform says
-- `@@schema("public")`, which changes nothing in the database. The module's
-- tables, enums, functions, triggers and text-search objects will live in
-- `pm`: its own namespace, so its names never collide with this repository's
-- (`pm."WorkItemType"` beside `public."WorkItemType"`), and its objects stay
-- apart for purge, backup and review.
--
-- Empty until the module's first model (A1). `app_user` gets USAGE so a
-- request, which runs as `app_user`, can reach a `pm` table once a migration
-- grants it the table; each table's own migration grants it and enables
-- row-level security, as in `public`. Nobody's `search_path` changes: module
-- SQL names `pm` objects with their schema (map, section 4).
--
-- Rollback: `DROP SCHEMA "pm";` while it is empty.

CREATE SCHEMA IF NOT EXISTS "pm";

GRANT USAGE ON SCHEMA "pm" TO app_user;
