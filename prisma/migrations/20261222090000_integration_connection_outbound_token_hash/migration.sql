-- The digest of the token Inflect issued for a connection that calls one of our
-- own outbound endpoints. Additive and nullable: a build that predates it never
-- reads or writes it. No backfill, because a stored credential does not say
-- whether Inflect issued it; an owner issues one on the connection.
ALTER TABLE "IntegrationConnection" ADD COLUMN "outboundTokenHash" TEXT;
