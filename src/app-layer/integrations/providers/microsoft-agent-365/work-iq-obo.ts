/**
 * The agent on-behalf-of exchange for Work IQ (Agent 365 Step 5b1,
 * docs/microsoft-agent-365-integration-design.md).
 *
 * Work IQ accepts only a delegated token: the member is the subject, the agent
 * identity the actor. Entra issues one in two hops:
 *
 *   1. The blueprint, with its secret, gets a token-exchange token whose
 *      `fmi_path` names the agent identity (shared with the exporter).
 *   2. The agent identity presents that as its client assertion and the
 *      member's own sign-in token (5a, audience the blueprint) as the
 *      on-behalf-of assertion, and asks for the Work IQ resource.
 *
 * The issued token is refused before use unless it is delegated (`scp`), for
 * Work IQ, for THIS member (`oid` equal to the token the run holds), issued to
 * THIS agent identity and in THIS tenant. A token we did not ask for is never
 * the one sent.
 *
 * @module app-layer/integrations/providers/microsoft-agent-365/work-iq-obo
 */
import { ENTRA_GUID_SHAPE } from '../../config-schema';
import {
    JWT_BEARER_ASSERTION_TYPE,
    entraTokenRequest,
    readIssuedClaims,
    requestBlueprintExchangeToken,
    tokenEndpointFor,
    type TransientFailure,
} from './entra-token-exchange';

/** Work IQ's Application ID URI: the prefix of every Work IQ permission scope. */
export const WORK_IQ_RESOURCE = 'api://workiq.svc.cloud.microsoft';

/** Work IQ's resource application id (Microsoft Learn, Work IQ permissions). */
export const WORK_IQ_APP_ID = 'fdcc1f02-fc51-4226-8753-f668596af7f7';

/** What the second hop asks for: every Work IQ scope the tenant consented to. */
export const WORK_IQ_OBO_SCOPE = `${WORK_IQ_RESOURCE}/.default`;

/** The audiences an issued Work IQ token may carry: the URI, or the bare id Entra writes in v2 tokens. */
const WORK_IQ_AUDIENCES: ReadonlySet<string> = new Set([WORK_IQ_RESOURCE, WORK_IQ_APP_ID]);

const OBO_GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:jwt-bearer';

export type WorkIqOboRefusal =
    | 'BLUEPRINT_TOKEN_REFUSED'
    | 'ON_BEHALF_OF_REFUSED'
    | 'TOKEN_NOT_DELEGATED'
    | 'TOKEN_NOT_FOR_WORK_IQ'
    | 'TOKEN_NOT_FOR_THIS_MEMBER'
    | 'TOKEN_NOT_FOR_THIS_AGENT'
    | 'UNEXPECTED_RESPONSE';

export type WorkIqOboResult =
    | { ok: true; token: string }
    | { ok: false; transient: TransientFailure }
    | { ok: false; refusal: WorkIqOboRefusal };

/**
 * Exchange the member's sign-in token for a Work IQ token the agent identity
 * acts with. `memberObjectId` is the `oid` 5a stored beside the token, which
 * 5a already held to the member's own account.
 */
export async function requestWorkIqOboToken(input: {
    entraTenantId: string;
    blueprintAppId: string;
    clientSecret: string;
    agentAppId: string;
    memberAccessToken: string;
    memberObjectId: string;
}): Promise<WorkIqOboResult> {
    const url = tokenEndpointFor(input.entraTenantId);
    if (
        !url
        || !ENTRA_GUID_SHAPE.test(input.blueprintAppId)
        || !ENTRA_GUID_SHAPE.test(input.agentAppId)
        || !ENTRA_GUID_SHAPE.test(input.memberObjectId)
        || !input.memberAccessToken
    ) {
        return { ok: false, refusal: 'UNEXPECTED_RESPONSE' };
    }

    const first = await requestBlueprintExchangeToken({
        tokenUrl: url,
        blueprintAppId: input.blueprintAppId,
        clientSecret: input.clientSecret,
        agentAppId: input.agentAppId,
    });
    if (!first.ok) return 'transient' in first ? first : { ok: false, refusal: 'BLUEPRINT_TOKEN_REFUSED' };

    const second = await entraTokenRequest(url, {
        grant_type: OBO_GRANT_TYPE,
        client_id: input.agentAppId,
        client_assertion_type: JWT_BEARER_ASSERTION_TYPE,
        client_assertion: first.token,
        assertion: input.memberAccessToken,
        requested_token_use: 'on_behalf_of',
        scope: WORK_IQ_OBO_SCOPE,
    });
    if (!second.ok) return 'transient' in second ? second : { ok: false, refusal: 'ON_BEHALF_OF_REFUSED' };

    return checkWorkIqToken(second.token, input);
}

function checkWorkIqToken(
    token: string,
    expected: { entraTenantId: string; agentAppId: string; memberObjectId: string },
): WorkIqOboResult {
    const claims = readIssuedClaims(token);
    if (!claims) return { ok: false, refusal: 'UNEXPECTED_RESPONSE' };
    if (!claims.scp || !claims.oid) return { ok: false, refusal: 'TOKEN_NOT_DELEGATED' };
    if (!claims.aud || !WORK_IQ_AUDIENCES.has(claims.aud.toLowerCase())) {
        return { ok: false, refusal: 'TOKEN_NOT_FOR_WORK_IQ' };
    }
    if (claims.oid.toLowerCase() !== expected.memberObjectId.toLowerCase()) {
        return { ok: false, refusal: 'TOKEN_NOT_FOR_THIS_MEMBER' };
    }
    if (
        claims.appId?.toLowerCase() !== expected.agentAppId.toLowerCase()
        || claims.tid?.toLowerCase() !== expected.entraTenantId.toLowerCase()
    ) {
        return { ok: false, refusal: 'TOKEN_NOT_FOR_THIS_AGENT' };
    }
    return { ok: true, token };
}
