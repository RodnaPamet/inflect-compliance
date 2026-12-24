-- An invitation's token is stored as its SHA-256, never as itself
-- (src/lib/auth/invite-token.ts). The code that ships with this migration
-- hashes the token of a link before it looks the invitation up, so the rows
-- already stored are converted here and every outstanding link keeps working.
--
-- The value changes and the column does not: "token" keeps its name, its type
-- and its two indexes, so the previous release still reads and writes these
-- tables. It looks a link up by the raw token, so while it runs it does not find
-- a link converted here (it answers "not found" and uses nothing up). Prisma
-- calls the column "tokenHash" (@map), which is what a reader should take it for.
--
-- A minted token is 43 base64url characters and a hash is 64 hexadecimal ones,
-- so the WHERE clause picks exactly the rows not yet converted and running the
-- statements again changes nothing.

UPDATE "TenantInvite"
SET "token" = encode(sha256(convert_to("token", 'UTF8')), 'hex')
WHERE "token" !~ '^[0-9a-f]{64}$';

UPDATE "OrgInvite"
SET "token" = encode(sha256(convert_to("token", 'UTF8')), 'hex')
WHERE "token" !~ '^[0-9a-f]{64}$';
