-- Who of these people holds a seat of a module, within the number an organization buys
-- (Islestone module 8.1d). A module bought by the seat is closed to a person without
-- one, so whoever would name them, ask them or write to them in it asks here first.
--
-- FORWARD-ONLY and additive: one function. The build before this one never calls it.
--
-- SECURITY DEFINER, as `organization_module_seat_count` is: a seat's place in the row
-- counts the seats before it whose holders are ACTIVE in ANY live workspace of the
-- organization, and app_user reads the memberships of its own workspace only. It writes
-- nothing and answers only ids the caller handed in. An app_user caller is answered
-- about the workspace in its context and no other.
CREATE OR REPLACE FUNCTION organization_module_seated_people(p_tenant TEXT, p_module TEXT, p_seats INTEGER, p_people TEXT[])
RETURNS SETOF TEXT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_org TEXT;
BEGIN
    IF p_tenant IS NULL OR p_module IS NULL OR p_seats IS NULL OR p_people IS NULL THEN
        RAISE EXCEPTION 'MODULE_SEATED_PEOPLE_ARGUMENTS: a workspace, a module, a number of seats and the people are required';
    END IF;
    IF current_setting('role', true) = 'app_user'
       AND p_tenant IS DISTINCT FROM nullif(current_setting('app.tenant_id', true), '') THEN
        RAISE EXCEPTION 'MODULE_SEATED_PEOPLE_NOT_THIS_WORKSPACE: only the workspace in context is answered about';
    END IF;
    SELECT t."organizationId" INTO v_org FROM "Tenant" t WHERE t."id" = p_tenant AND t."deletedAt" IS NULL;

    -- Earliest claimed first, the seat's id breaking a tie. A seat whose holder is no
    -- ACTIVE member any more, or is one only in a role that reaches no module by a seat,
    -- takes no place: the sweep of `organization_module_seat_count` frees the same ones.
    RETURN QUERY
        SELECT held."userId"
          FROM (SELECT s."userId", row_number() OVER (ORDER BY s."claimedAt", s."id") AS place
                  FROM "OrganizationModuleSeat" s
                 WHERE s."organizationId" = v_org AND s."module" = p_module::"GrantedModule" AND s."state" = 'CLAIMED'
                   AND EXISTS (
                       SELECT 1 FROM "TenantMembership" m JOIN "Tenant" t ON t."id" = m."tenantId"
                        WHERE m."userId" = s."userId" AND m."status" = 'ACTIVE'
                          AND m."role" NOT IN ('EXTERNAL_AUDITOR', 'CLIENT', 'PROJECT_GUEST')
                          AND t."organizationId" = v_org AND t."deletedAt" IS NULL)) held
         WHERE held.place <= p_seats AND held."userId" = ANY(p_people);
END;
$$;

REVOKE ALL ON FUNCTION organization_module_seated_people(TEXT, TEXT, INTEGER, TEXT[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION organization_module_seated_people(TEXT, TEXT, INTEGER, TEXT[]) TO app_user;
