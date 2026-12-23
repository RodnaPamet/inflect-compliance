/**
 * Per-provider validation of tenant-admin `configJson`, at the write boundary.
 *
 * ## Why this exists
 *
 * `configJson` was stored verbatim. No zod schema, no host allowlist, no type
 * check — a tenant admin submitted a JSON object and providers later read
 * arbitrary fields out of it and sent them to the network. That produced a
 * repeatable class of defect: Workday's `host` reached a token POST carrying
 * client credentials in a Basic header AND a roster read carrying a live Bearer
 * token; Okta's `orgUrl` reached four credentialed calls; Active Directory's
 * `url` was an LDAPS bind target sitting next to a config-controlled switch that
 * disabled certificate verification.
 *
 * Each was fixed at its call site. This is the boundary that stops the next one
 * being written in the first place.
 *
 * ## Allow-shaped, not deny-shaped
 *
 * Every declared field must carry a rule saying what it IS. A deny-list is the
 * wrong instrument here: ServiceNow's `sysparm_query` accepts `javascript:` and
 * `gs.`, evaluated server-side with the integration user's rights, and refusing
 * those two prefixes holds exactly until someone finds the third. Declaring
 * "this field is a ServiceNow encoded query" is a statement that stays true.
 *
 * ## Write-time only — and that is a real limit, not an oversight
 *
 * Everything here is a property of the STRING: its shape, its scheme, whether
 * its host is in a vendor allowlist. Where a name currently POINTS is a property
 * of the moment, not of the config, so it cannot be settled here. Active
 * Directory's `allowSelfSignedTls` is the worked example: validating at write
 * time that the host resolves into RFC1918 is true when written and says nothing
 * when the socket opens, and an AD deployment has exactly the DNS control needed
 * to make it stop being true. That check lives at the connect site
 * (`providers/active-directory/index.ts`), and must stay there.
 */
import { badRequest } from '@/lib/errors/types';
import {
    ANTHROPIC_API_HOSTS,
    assertAllowedHost,
    OKTA_HOSTS,
    ORANGEHRM_HOSTS,
    SERVICENOW_HOSTS,
    WORKDAY_HOSTS,
    type HostAllowlist,
} from './allowed-host';
import { checkWebhookUrl } from '@/app-layer/automation/webhook-safety';

export type ConfigFieldRule =
    /** No reach: an identifier, a threshold, a display toggle. */
    | { kind: 'inert' }
    /** A host that must belong to a known vendor. */
    | { kind: 'vendorOrigin'; allow: HostAllowlist }
    /**
     * A host that is CUSTOMER infrastructure, so no vendor allowlist can apply.
     * Only the scheme is settleable at write time.
     */
    | { kind: 'internalOrigin'; scheme: string }
    /**
     * A host on the PUBLIC internet that is the customer's own system — an MCP
     * server an operator runs for one of their legacy applications (Step 1c).
     *
     * Distinct from both siblings, and the distinction is the point. Not a
     * `vendorOrigin`, because no allowlist can name it: the host belongs to the
     * customer and every customer's is different. Not an `internalOrigin`, because
     * that kind settles only the scheme — right for an `ldaps:` bind inside the
     * customer's own network, wrong here, where we dial out across the public
     * internet to whatever was typed.
     *
     * So this kind requires `https:` AND runs `checkWebhookUrl`, refusing a
     * literal private, loopback, link-local or metadata address and the blocked
     * names. What it cannot settle at write time is DNS: a name resolving to
     * 169.254.169.254 looks like any other name. `safeFetch` re-resolves and
     * re-checks at USE time, which is the half that closes rebinding.
     */
    | { kind: 'publicOrigin' }
    /**
     * A REFERENCE TO A REGISTERED A2A PEER (#3679) — the peer's id, whose
     * pinned agent card names the host a task is sent to.
     *
     * It carries no host itself, and it decides one all the same: the
     * `a2a-peer` connection's stored credential is the one THAT peer issued,
     * so repointing `peerId` at another peer while keeping the secret would
     * hand one organisation's credential to another's endpoint. That is the
     * redirect `redirectsStoredCredential` exists to refuse, so this kind is an
     * ORIGIN kind and sits in `ORIGIN_KINDS` below.
     */
    | { kind: 'peerReference' }
    /**
     * One LABEL of the vendor's own hostname (`{subdomain}.bamboohr.com`). The
     * vendor is fixed in code; the label says which customer of the vendor the
     * stored credential is sent to, so it is an origin kind like the others.
     * `check` keeps it to a single label.
     */
    | { kind: 'vendorSubdomain'; check: (value: string) => string | null }
    /**
     * WHICH customer of the vendor the credential is presented to, named by an
     * account or directory id in the request rather than in the hostname
     * (`https://{host}/ccx/oauth2/{tenant}/token`,
     * `https://login.microsoftonline.com/{tenantId}/…`). It carries no host and
     * decides the same thing a `vendorSubdomain` does, so it is an origin kind
     * too. `check` bounds its shape where the vendor's is known.
     */
    | { kind: 'vendorTenant'; check?: (value: string) => string | null }
    /** A filter that must remain a filter. */
    | { kind: 'boundedQuery'; check: (value: string) => string | null };

/**
 * The rule kinds that say WHERE a stored credential goes, as a value: a host,
 * or whose account at a vendor's one host.
 *
 * `originFieldsFor` filtered on two kinds spelled out inline, directly beneath a
 * docstring promising that "a third origin kind added to `ConfigFieldRule` is
 * covered here the day it is added". It would not have been: adding `publicOrigin`
 * to the union above would have left that filter matching two names and the new
 * kind silently outside the credential-redirect check — the exact hole the
 * function exists to close, opened by the comment saying it could not be.
 *
 * Declared once, so the promise is now true.
 */
const ORIGIN_KINDS = new Set<ConfigFieldRule['kind']>([
    'vendorOrigin',
    'internalOrigin',
    'publicOrigin',
    'peerReference',
    'vendorSubdomain',
    'vendorTenant',
]);

/**
 * An Anthropic workspace ID: `wrkspc_` and the id's own letters and digits.
 * Exported so the provider re-checks the same shape at use time, for a Test
 * whose configuration was never saved.
 */
export const ANTHROPIC_WORKSPACE_ID_SHAPE = /^wrkspc_[A-Za-z0-9]{1,128}$/;

/** An Entra tenant or application id. */
export const ENTRA_GUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One delegated scope on an application ID URI: `api://<id or host>/<name>`,
 * no spaces, no query, nothing a second scope could hide in. The Work IQ
 * sign-in scope (Agent 365 Step 5) is the one field read through it.
 */
export const WORK_IQ_USER_SCOPE_SHAPE = /^api:\/\/[A-Za-z0-9.-]{1,128}\/[A-Za-z0-9._-]{1,64}$/;

/**
 * ServiceNow encoded queries are evaluated SERVER-SIDE with the integration
 * user's rights — usually broader than the admin typing them into our UI. So a
 * config field is a script-execution primitive against the customer's own
 * instance, and no amount of host validation touches that class.
 */
function serviceNowQuery(value: string): string | null {
    const lowered = value.toLowerCase();
    if (lowered.includes('javascript:') || lowered.includes('gs.')) {
        return 'must not contain server-side script (javascript: or gs.)';
    }
    return null;
}

/**
 * Every field a provider declares as a CONFIG field must appear here — and no
 * field it declares as a SECRET field may.
 *
 * `tests/guards/config-field-classification.test.ts` cross-walks this against
 * each registered provider's `configSchema.configFields`, so a new field cannot
 * be added without someone deciding what it is. That cross-walk is the point:
 * a hand-maintained list that nothing checks is the failure mode this replaces.
 *
 * ## Why a secretField must never carry a rule here (#2837)
 *
 * The two halves of `ConnectionConfigSchema` are two different storage
 * decisions, not two ways of describing one bag. `secretFields` are encrypted
 * into `secretEncrypted` and never returned by the API. `configFields` land in
 * `configJson`, which is a plain unencrypted Json column, is selected by
 * `listIntegrationConnections`, and is served by `GET /admin/integrations`
 * under a payload carrying `secretStatus: '••••••••'` — a mask that describes
 * the SECRETS bag and says nothing about this one.
 *
 * So a rule here for a secret-declared key is an accept-list entry that admits
 * a credential into the clear. It is not what the provider intends, it is not
 * where the provider READS the value from (every credential read below goes
 * through the merged `{ ...configJson, ...decryptedSecrets }` bag or through
 * `secrets.<key>` directly), and nothing downstream rejects or warns.
 *
 * Ten such entries existed and were removed: active-directory `bindDN` /
 * `bindPassword`, entra-id `clientSecret`, github `token` / `webhookSecret`,
 * google-workspace `serviceAccountJson`, okta `apiToken`, orangehrm
 * `clientSecret`, servicenow `password`, workday `clientSecret` — plus
 * sharepoint `accessToken`, which is the same defect on the one provider the
 * guard's cross-walk cannot see (SharePoint is not a registry provider, so it
 * declares no `secretFields` for the guard to compare against; the token is
 * injected into the client at construction time from the decrypted secret and
 * was never a member of `SharePointConfigJson`).
 *
 * The asymmetry that proves this was drift rather than design: AD pinned
 * `bindDN` and `bindPassword` here while its other two secret fields,
 * `writeBindDN` and `writeBindPassword`, never had rules at all — and AD's own
 * `validateConnection` reads `secrets.bindDN`, never `config.bindDN`.
 *
 * Removing a rule is a behaviour change: `validateProviderConfig` now throws
 * `badRequest('Unknown configuration field for <provider>: <key>')` for these
 * keys. Nothing live sends them. The admin form's `formConfig` is keyed off
 * `configSchema.configFields` alone and its `formSecrets` off `secretFields`,
 * so the only way one of these could reach `configJson` on a save is a stored
 * row already holding it — `handleEdit` round-trips `conn.configJson` back out
 * — and production holds none.
 */
export const CONFIG_FIELD_RULES: Record<string, Record<string, ConfigFieldRule>> = {
    'active-directory': {
        url: { kind: 'internalOrigin', scheme: 'ldaps:' },
        baseDN: { kind: 'inert' },
        // Inert as a STRING — it reaches no host and carries no query — but
        // not inert in consequence: it decides where a created account lands.
        // What makes it safe is a CONNECT-TIME fact the validator cannot
        // check, exactly like `allowSelfSignedTls` above: the provisioner
        // refuses any OU outside the connection's own base DN
        // (`provisioner.ts`, the containment check `assignGroup` already had).
        // Declared here so an operator can set it at all — an undeclared key
        // is rejected outright by `validateProviderConfig`.
        createOU: { kind: 'inert' },
        adminGroups: { kind: 'inert' },
        // Deliberately inert HERE. The flag is dangerous, but the condition that
        // makes it safe (the host resolving into private space) is a
        // connect-time fact; see the module docblock.
        allowSelfSignedTls: { kind: 'inert' },
        dormantDays: { kind: 'inert' },
        maxAdmins: { kind: 'inert' },
        // Inert as a STRING — it reaches no host and carries no query — and the
        // same caveat the Entra `writesEnabled` entry carries applies: inert is
        // a statement about the value's REACH, not about its consequence. This
        // is the per-connection statement that a human asserts this directory
        // may be written to at all, and until #2841 Active Directory had no
        // such statement: the tenant-level `identityLeaverMode` stood in for
        // one, which meant a read-only AD connection gained standing disable
        // authority the moment anyone moved that tenant to AUTOMATIC.
        // `providers/active-directory/write-direction.ts` holds the rest.
        writesEnabled: { kind: 'inert' },
    },
    okta: {
        orgUrl: { kind: 'vendorOrigin', allow: OKTA_HOSTS },
        dormantDays: { kind: 'inert' },
        enrichPerUser: { kind: 'inert' },
        maxAdmins: { kind: 'inert' },
    },
    workday: {
        host: { kind: 'vendorOrigin', allow: WORKDAY_HOSTS },
        tenant: { kind: 'vendorTenant' },
        clientId: { kind: 'inert' },
        reportPath: { kind: 'inert' },
    },
    /**
     * OrangeHRM (#2548), keyed by its PROVIDER
     * ID because that is what `validateProviderConfig` is called with.
     *
     * Worth saying out loud next to the `hris` entry below, which is keyed by
     * DIRECTORY name while BambooHR's provider id is `bamboohr` — so that entry
     * matches nothing and BambooHR's `subdomain` reaches `configJson`
     * unvalidated today. Not fixed here: changing which provider ids this table
     * covers is a write-boundary change of its own, and a key whose rules have
     * never run is very likely to reject config that already exists.
     */
    orangehrm: {
        baseUrl: { kind: 'vendorOrigin', allow: ORANGEHRM_HOSTS },
        clientId: { kind: 'inert' },
        // Inert as a STRING — it reaches no host and carries no query — and the
        // same caveat the Entra `writesEnabled` entry carries applies: inert is
        // a statement about the value's REACH, not about its consequence. This
        // is the per-connection statement that a human asserts this credential
        // may write into their HR system of record, and it is the only thing
        // between a stored OAuth client and the JML write-back preflight
        // touching it at all. `providers/hris/write-back.ts` holds the rest.
        writeBackEnabled: { kind: 'inert' },
    },
    // Step 1c. The endpoint is the CUSTOMER'S own MCP server, so no vendor
    // allowlist can name it — `publicOrigin` is the kind that says "a public host
    // we cannot enumerate": https enforced and `checkWebhookUrl` run at save time,
    // with `safeFetch` re-resolving at use time. Being an origin kind also puts it
    // in `ORIGIN_KINDS`, so `redirectsStoredCredential` refuses an endpoint change
    // that keeps the stored bearer token.
    'legacy-mcp': {
        endpointUrl: { kind: 'publicOrigin' },
        applicationName: { kind: 'inert' },
        // Two STRUCTURED keys, both `inert` because neither reaches a host nor
        // carries a query — and both declared here because this map is an
        // allowlist, not a description: `validateProviderConfig` THROWS on a key
        // it cannot find, so an undeclared key is a write path that 400s.
        //
        // `legacyUsernameConvention` is Step 4a's, and leaving it out is exactly
        // the regression `usecases/legacy-username-convention.ts` predicted in
        // prose — "when Step 1c registers `legacy-mcp` with rules, this key has to
        // be declared there or this call starts throwing". Step 1c registered the
        // provider and did not declare it, so adopting a convention 400'd for the
        // only provider the feature exists for. The comment was right and nothing
        // executed it; `tests/unit/legacy-access-mapping.test.ts` now does.
        //
        // Neither is validated HERE: `parseConvention` and `StoredMappingSchema`
        // own their shapes, and a second opinion in this file is how the two come
        // to disagree. `inert` means "no reach", not "unchecked".
        legacyUsernameConvention: { kind: 'inert' },
        legacyAccessMapping: { kind: 'inert' },
    },
    servicenow: {
        instance: { kind: 'vendorOrigin', allow: SERVICENOW_HOSTS },
        table: { kind: 'inert' },
        username: { kind: 'inert' },
        windowDays: { kind: 'inert' },
        sysparm_query: { kind: 'boundedQuery', check: serviceNowQuery },
    },
    'entra-id': {
        tenantId: { kind: 'vendorTenant' },
        clientId: { kind: 'inert' },
        // Inert as a STRING — it reaches no host and carries no query. It is
        // nonetheless the most consequential field on this connection: the
        // Entra writer refuses to construct unless it is exactly `true`, so
        // this is what keeps a tenant that consented Graph write permissions
        // for some other purpose from being silently upgraded into one whose
        // leaver runs can disable any account in the directory.
        writesEnabled: { kind: 'inert' },
        // The JOINER's opt-in, and a SEPARATE one on purpose. Entra's consent
        // list cannot separate the directions — every permission sufficient to
        // CREATE a user is also sufficient to DISABLE one, and a
        // client-credentials token asks for `.default`, which returns whatever
        // an administrator already consented rather than what this call needs.
        // So the per-connection flag is the only place the separation can be
        // stated, which is why there are two of them and why neither is read
        // through a dynamic key. Spelled once in
        // `write-direction.ENTRA_JOINER_WRITES_FIELD`; this declaration and the
        // provider's `configSchema` are the two places that must agree with it,
        // because `validateProviderConfig` rejects an undeclared key outright.
        joinerWritesEnabled: { kind: 'inert' },
        enrichMfa: { kind: 'inert' },
        enrichFederation: { kind: 'inert' },
        dormantDays: { kind: 'inert' },
        maxAdmins: { kind: 'inert' },
    },
    'google-workspace': {
        domain: { kind: 'inert' },
        adminEmail: { kind: 'inert' },
        enrichSso: { kind: 'inert' },
        enrichOrgUnits: { kind: 'inert' },
        dormantDays: { kind: 'inert' },
        maxAdmins: { kind: 'inert' },
    },
    /**
     * BambooHR — keyed `bamboohr`, which is the PROVIDER ID.
     *
     * It was keyed `hris` from the day it was written until #2837, and
     * `validateProviderConfig` is called with a provider id, so the entry
     * matched nothing and its rules never ran once. That is not a cosmetic
     * mismatch: the `subdomain` check below is an INJECTION GUARD, and for the
     * whole time it was unreachable a value carrying a dot or a slash went
     * into `configJson` unchallenged.
     *
     * `apiKey` is deliberately NOT listed. It is declared in the provider's
     * `secretFields`, so it belongs in the encrypted secrets bag, and an entry
     * here would do the opposite of protect it: `configJson` is stored in the
     * clear and returned by the admin API, so permitting the key is what lets
     * a credential land there. Leaving it out means `validateProviderConfig`
     * rejects `apiKey` in configJson outright — which is the correct answer to
     * a caller trying to put one there.
     */
    bamboohr: {
        // BambooHR interpolates this into {subdomain}.bamboohr.com, so a value
        // carrying a dot or slash escapes the intended host. It also names WHOSE
        // BambooHR the stored API key goes to, which is why it is an origin kind.
        subdomain: { kind: 'vendorSubdomain', check: (v) => (/^[a-z0-9-]+$/i.test(v) ? null : 'must be a bare subdomain (letters, digits, hyphens)') },
    },
    sharepoint: {
        // SharePoint has no configSchema descriptor — it is not a registry
        // provider — so these come from SharePointConfigJson rather than from
        // declared configFields. All Microsoft-side identifiers; the host is
        // never taken from config (graph.microsoft.com is a constant).
        aadTenantId: { kind: 'inert' },
        allowedSiteIds: { kind: 'inert' },
        defaultDriveId: { kind: 'inert' },
        // Written by the delta-import path, not by an admin: opaque
        // continuation tokens returned by Graph. Declared because the write is
        // a merge over the whole object, so an undeclared key here would make
        // that path fail validation.
        deltaTokens: { kind: 'inert' },
    },
    github: {
        owner: { kind: 'inert' },
        repo: { kind: 'inert' },
        branch: { kind: 'inert' },
    },
    // ── The posture family (#3629) ──────────────────────────────────────────
    //
    // These three declared config fields and had NO entry here, so
    // `validateProviderConfig` returned their whole `configJson` untouched —
    // including keys no schema declares. Classified from the LIVE registry, not
    // from reading the provider sources: the source has `options: ['soc2',
    // 'cis']` nested inside the first field, and a regex over it reports one
    // field where the registry reports three.
    //
    // All but Azure's directory id, which says whose sign-in the client secret
    // is sent to, are `inert` by this type's own definition — an identifier, a
    // threshold, a display toggle. `benchmark` is the one worth saying out loud:
    // it selects a Powerpipe benchmark id, and an unexpected value reaches
    // `execFile('powerpipe', ['benchmark', 'run', id, …])` as a single argv
    // element. That is not a shell, so an odd value is a failed run that reports
    // ERROR, not an injection. The reason to classify it anyway is the other
    // half: with no entry, an UNKNOWN key was accepted and stored.
    'aws-posture': {
        benchmark: { kind: 'inert' },
        region: { kind: 'inert' },
        accountId: { kind: 'inert' },
    },
    'azure-posture': {
        benchmark: { kind: 'inert' },
        tenantId: { kind: 'vendorTenant' },
        subscriptionId: { kind: 'inert' },
    },
    'gcp-posture': {
        benchmark: { kind: 'inert' },
        projectId: { kind: 'inert' },
    },
    'mcp-server': {
        // Where a granted agent's tool calls are SENT, so the one field here
        // that carries reach. No vendor allowlist can apply — an MCP server is
        // the customer's own or a third party's, and pinning it to hosts we
        // know today would make the provider useless for the next one — so the
        // scheme is what is settleable at write time, exactly as for the LDAPS
        // bind target. Everything else the endpoint refuses is checked at
        // CONNECT time by `safeFetch`, which the provider routes through:
        // private and link-local addresses are rejected and redirects are not
        // followed, neither of which a string check at write time can settle.
        url: { kind: 'internalOrigin', scheme: 'https:' },
        // Both are GUIDs naming an Entra directory and an app registration.
        // Inert as strings and inert in consequence: they select which tenant
        // and client a token is minted for, and a token minted for the wrong
        // one simply fails to authorize.
        tenantId: { kind: 'inert' },
        clientId: { kind: 'inert' },
        // THE OAUTH AUDIENCE (#3467), and inert despite looking like a URL.
        //
        // That resemblance is the thing to be careful about, so it is stated:
        // a scope such as `https://mcp.svc.cloud.microsoft/.default` is never
        // fetched, never resolved and never interpolated into a URL. It goes
        // into the FORM BODY of the POST to Entra's token endpoint, whose own
        // URL is built from `tenantId` alone — and that one is GUID-checked in
        // `token.ts` before a request is made. So `internalOrigin` would be the
        // wrong rule twice over: it would reject the `api://…` audiences Entra
        // also issues, and it would imply this field decides where a request
        // goes, which it does not.
        //
        // Inert in consequence as well as in shape: a token minted for the
        // wrong audience simply fails to authorize — measured, as
        // `401 InvalidAuthenticationToken — Invalid audience`.
        scope: { kind: 'inert' },
        // NOTE what is absent: `authorization`, `clientSecret` and
        // `refreshToken` are `secretFields` on the descriptor and must never
        // gain a rule here — a credential in `configJson` is returned by the
        // admin API, and the classification guard fails CI if one appears.
    },
    // Step 5a of docs/claude-managed-agents-design.md: the customer's own
    // Anthropic workspace. `apiKey` is a secretField and has no rule here.
    'anthropic-workspace': {
        // THE HOST, and the reason this provider has a host field at all. No
        // surface offers it for typing: the card never sends it, and the
        // provider dials `api.anthropic.com` when it is absent. It is declared
        // so that a configuration naming ANY other host is refused at save with
        // the vendor's own sentence rather than accepted, and so that it is an
        // origin field: `redirectsStoredCredential` would refuse a change that
        // kept the stored key, were the allowlist ever to name a second host.
        apiHost: { kind: 'vendorOrigin', allow: ANTHROPIC_API_HOSTS },
        // Not a secret (it is printed in the customer's Console), but it IS sent
        // as the `anthropic-workspace-id` header on every request, so its shape
        // is held here: a value carrying anything but the id's own characters
        // never reaches a header.
        workspaceId: {
            kind: 'boundedQuery',
            check: (v) => (ANTHROPIC_WORKSPACE_ID_SHAPE.test(v.trim()) ? null : 'must be a workspace ID (wrkspc_…)'),
        },
        // Decision 4 (owner, 2026-10-30): whether a run's session is kept in the
        // customer's workspace after it settles. Off unless ticked. Inert in
        // reach: it names no host and carries no query.
        keepSessions: { kind: 'inert' },
    },
    // Step 1 of docs/microsoft-agent-365-integration-design.md: the customer's
    // own agent identity blueprint. `clientSecret` is a secretField and has no
    // rule here. No field names a host: the token endpoint is a constant.
    'microsoft-agent-365': {
        // Interpolated into the token URL's PATH, so only a GUID is accepted.
        tenantId: {
            kind: 'vendorTenant',
            check: (v) => (ENTRA_GUID_SHAPE.test(v.trim()) ? null : 'must be a directory (tenant) ID (a GUID)'),
        },
        // Sent in the token request's form body; a GUID too, so the form never
        // carries anything else.
        clientId: {
            kind: 'boundedQuery',
            check: (v) => (ENTRA_GUID_SHAPE.test(v.trim()) ? null : 'must be an application (client) ID (a GUID)'),
        },
        // Step 5 (Work IQ): the customer's own sign-in app, optional. Sent as
        // the authorize request's client_id; a GUID or nothing.
        workIqClientId: {
            kind: 'boundedQuery',
            check: (v) =>
                v.trim() === '' || ENTRA_GUID_SHAPE.test(v.trim()) ? null : 'must be an application (client) ID (a GUID)',
        },
        // The scope the sign-in app requests for the blueprint: one
        // `api://…/<name>` token, or empty for the default.
        workIqUserScope: {
            kind: 'boundedQuery',
            check: (v) =>
                v.trim() === '' || WORK_IQ_USER_SCOPE_SHAPE.test(v.trim())
                    ? null
                    : 'must be one scope of the form api://<application ID URI>/<scope name>',
        },
    },
    'a2a-peer': {
        // WHICH peer the connection sends to (#3679). An origin kind: see
        // `peerReference` above. `authorization` is a secretField and has no
        // rule here, for the reason the MCP server's note gives.
        peerId: { kind: 'peerReference' },
    },
};

/**
 * Validate a provider's configJson, or throw 400.
 *
 * An UNKNOWN provider is allowed through unchanged rather than rejected: the
 * registry is populated from provider descriptors, and failing closed on a
 * provider that has not been classified yet would break connection creation for
 * it. The classification guard is what makes that safe — it fails CI when a
 * registered provider is missing, so "unknown" cannot quietly become "unchecked"
 * for anything that actually ships.
 */
/**
 * The config fields that decide WHERE a stored credential gets sent.
 *
 * The origin kinds mark exactly these — the vendor API's host, one label of it,
 * the customer account named at it, the LDAPS bind target, a customer-run MCP
 * server and a registered A2A peer — so the set is derived from
 * {@link ORIGIN_KINDS} rather than restated.
 *
 * This used to promise that a third origin kind would be "covered here the day it
 * is added", while filtering on two kinds spelled out inline. Adding
 * `publicOrigin` proved that false, so the kinds live in one `Set` both this
 * function and a reader can see. A claim about derivation is worth only as much as
 * the derivation.
 */
export function originFieldsFor(provider: string): string[] {
    const rules = CONFIG_FIELD_RULES[provider] ?? {};
    return Object.entries(rules)
        .filter(([, rule]) => ORIGIN_KINDS.has(rule.kind))
        .map(([field]) => field);
}

/**
 * Did this update REDIRECT a stored credential at a different host, or at a
 * different customer's account on the same one?
 *
 * ═══ THE ATTACK THIS CLOSES ═══
 *
 * Connection updates preserve `secretEncrypted` whenever the caller sends no
 * `secrets` key — which is correct and necessary, because the admin UI never
 * receives the stored secret back and so cannot resend it. But `configJson` IS
 * replaced wholesale on the same request. So an `admin.manage` holder could
 * change ONLY the destination host and keep the credential:
 *
 *   PUT { id, provider: 'servicenow', configJson: { instance: 'attacker.service-now.com' } }
 *
 * and the `*​/15` automation runner would then send
 * `Basic base64(user:password)` — the tenant's real ServiceNow integration
 * credential — to a host the attacker controls. A free personal developer
 * instance satisfies the allowlist, so the host allowlist does not stop it:
 * the allowlist answers "is this the vendor?", never "is this YOUR tenant of
 * the vendor?".
 *
 * Not ServiceNow-specific, and deliberately not written as though it were.
 * Every provider whose credential is addressed by a config field has the same
 * shape — Workday `host`, Okta `orgUrl`, OrangeHRM `baseUrl`, Active Directory
 * `url` — and each of those sends a client secret, an API token, or a bind
 * password to whatever that field names.
 */
export function redirectsStoredCredential(
    provider: string,
    previousConfig: Record<string, unknown>,
    nextConfig: Record<string, unknown>,
): string | null {
    for (const field of originFieldsFor(provider)) {
        const before = String(previousConfig[field] ?? '').trim().toLowerCase();
        const after = String(nextConfig[field] ?? '').trim().toLowerCase();
        // An ABSENT field in the update is not a redirect — it is "unchanged".
        if (!after || before === after) continue;
        return field;
    }
    return null;
}

/**
 * The SECRETS bag, validated the way `configJson` already is (#2843 finding 16).
 *
 * ═══ THE BYPASS THIS CLOSES ═══
 *
 * `validateProviderConfig` throws `Unknown configuration field` on a key a
 * provider does not declare. The secrets bag had no validation at all — it went
 * straight to `sealTenantSecret(tenantId, JSON.stringify(...))` — and `mergeConnection`
 * returns `{ ...config, ...secrets }`, so a secret SHADOWS a config field of
 * the same name.
 *
 * Those two facts compose into a way around the config validator. The AD write
 * gate reads its opt-in off the merged view
 * (`writer.ts:509` → `adDirectionWriteRefusal(connection, 'leaver')`, where
 * `connection` is `mergeConnection(...)` at `identity-writer-factory.ts:471`),
 * so `secrets: { writesEnabled: true }` grants offboarding write authority over
 * a customer's directory without ever passing the validator that exists to stop
 * exactly that.
 *
 * ═══ TWO RULES, AND THE FIRST IS THE LOAD-BEARING ONE ═══
 *
 * 1. A secrets key may never be a CONFIG field name. This is unconditional —
 *    it holds for a provider with no declared secrets at all — because the
 *    shadowing is a property of the merge, not of the provider.
 *
 * 2. For a provider that declares `secretFields`, an undeclared key is refused,
 *    mirroring rule 1 of the config path.
 *
 * The fields are passed IN rather than read from the registry here: importing
 * the registry into this module would pull the whole provider bootstrap into
 * its graph, and the one caller has already resolved the provider.
 */
export function validateProviderSecrets(
    providerId: string,
    secrets: unknown,
    declared: { configFields: readonly { key: string }[]; secretFields: readonly { key: string }[] },
): Record<string, unknown> {
    if (secrets == null) return {};
    if (typeof secrets !== 'object' || Array.isArray(secrets)) {
        throw badRequest('Invalid secrets: must be a plain object');
    }
    const bag = secrets as Record<string, unknown>;

    const configKeys = new Set(declared.configFields.map((f) => f.key));
    for (const key of Object.keys(bag)) {
        if (configKeys.has(key)) {
            throw badRequest(
                `"${key}" is a configuration field for ${providerId} and cannot be sent as a ` +
                    'secret. A secret of the same name overrides the configured value, which ' +
                    'would place it beyond the validation every configuration field passes.',
            );
        }
    }

    // Only when the provider says what its secrets ARE. A provider that
    // declares none is not asserting that anything goes — it has not been
    // described yet — so rule 1 still applies and this one stays quiet rather
    // than refusing every secret it has.
    if (declared.secretFields.length > 0) {
        const allowed = new Set(declared.secretFields.map((f) => f.key));
        for (const key of Object.keys(bag)) {
            if (!allowed.has(key)) {
                throw badRequest(`Unknown secret field for ${providerId}: ${key}`);
            }
        }
    }

    return bag;
}

export function validateProviderConfig(
    providerId: string,
    configJson: unknown,
): Record<string, unknown> {
    if (configJson == null) return {};
    if (typeof configJson !== 'object' || Array.isArray(configJson)) {
        throw badRequest('Invalid configJson: must be a plain object');
    }
    const config = configJson as Record<string, unknown>;
    const rules = CONFIG_FIELD_RULES[providerId];
    // An unclassified provider's config passes through, and the TEST that pins
    // this behaviour carries the argument for it (#3629). The argument has one
    // load-bearing half -- "the classification guard is what stops that becoming
    // a silent hole for anything that actually ships" -- and that half was FALSE
    // while `PROVIDERS_WITHOUT_RULES` exempted the three cloud-posture
    // providers. Classifying them and emptying that baseline is what makes the
    // sentence true, which is why the fix is there and not a throw here.
    if (!rules) return config;

    for (const [key, raw] of Object.entries(config)) {
        const rule = rules[key];
        if (!rule) {
            throw badRequest(`Unknown configuration field for ${providerId}: ${key}`);
        }
        if (raw == null || raw === '') continue;

        if (rule.kind === 'vendorOrigin') {
            try {
                assertAllowedHost(String(raw), rule.allow);
            } catch (err) {
                throw badRequest(err instanceof Error ? err.message : `Invalid ${key}`);
            }
        } else if (rule.kind === 'internalOrigin') {
            const value = String(raw).trim();
            let parsed: URL;
            try {
                parsed = new URL(value);
            } catch {
                throw badRequest(`Invalid ${key}: not a URL`);
            }
            if (parsed.protocol !== rule.scheme) {
                throw badRequest(`Invalid ${key}: must use ${rule.scheme}//`);
            }
            if (parsed.username || parsed.password) {
                throw badRequest(`Invalid ${key}: must not carry credentials`);
            }
        } else if (rule.kind === 'publicOrigin') {
            const value = String(raw).trim();
            // `checkWebhookUrl` already refuses a non-https scheme, a blocked name
            // and a literal private address. Reusing it rather than re-deriving
            // those rules keeps ONE answer to "is this URL safe to dial" — a second
            // implementation here is how the save-time check and the fetch-time
            // check come to disagree, and a disagreement between them is a URL that
            // saves and then reaches somewhere it should not.
            const verdict = checkWebhookUrl(value);
            if (!verdict.ok) {
                throw badRequest(`Invalid ${key}: ${verdict.reason ?? 'not an allowed URL'}`);
            }
            if (new URL(value).username || new URL(value).password) {
                throw badRequest(`Invalid ${key}: must not carry credentials`);
            }
        } else if (rule.kind === 'peerReference') {
            // The shape only. Whether the id names a peer in THIS tenant is
            // decided at every send, by admission, which reads the register
            // under the tenant's own row-level security.
            if (!/^[a-z0-9]{8,64}$/.test(String(raw).trim())) {
                throw badRequest(`Invalid ${key}: not a peer id`);
            }
        } else if (rule.kind === 'boundedQuery' || rule.kind === 'vendorSubdomain' || rule.kind === 'vendorTenant') {
            const problem = rule.check?.(String(raw));
            if (problem) throw badRequest(`Invalid ${key}: ${problem}`);
        }
    }
    return config;
}
