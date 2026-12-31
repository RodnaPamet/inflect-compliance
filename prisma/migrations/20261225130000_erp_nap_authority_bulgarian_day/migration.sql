-- A НАП authority's first and last day are Bulgarian calendar days. The guards
-- read `current_date`, the server's UTC day, so an authority stayed usable for
-- two or three hours after its last day ended in Sofia, and could not be used
-- for as long on its first morning.
--
-- `erp_nap_today()` is that day, one definition for every guard that reads an
-- authority. Each guard keeps its stored body; only the day it asks changes.
-- A later migration that replaces one of them writes `erp_nap_today()`.
CREATE OR REPLACE FUNCTION erp_nap_today() RETURNS date
LANGUAGE sql STABLE AS $$
    SELECT (now() AT TIME ZONE 'Europe/Sofia')::date;
$$;

DO $migrate$
DECLARE
    f record;
BEGIN
    FOR f IN
        SELECT p.oid, p.proname FROM pg_proc p
         WHERE p.pronamespace = current_schema()::regnamespace
           AND p.prosrc LIKE '%ERP_NAP_AUTHORITY_NOT_LIVE%'
           AND p.prosrc LIKE '%current_date%'
         ORDER BY p.proname
    LOOP
        EXECUTE replace(pg_get_functiondef(f.oid), 'current_date', 'erp_nap_today()');
    END LOOP;
END
$migrate$;
