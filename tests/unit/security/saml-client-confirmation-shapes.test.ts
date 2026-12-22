/**
 * The SAML client's checks on shapes a real IdP rarely sends: relay state from
 * before request binding, a request cache asked about another request, an
 * assertion missing pieces of its subject confirmation, algorithm declarations
 * written with single quotes or without an Algorithm attribute, and an
 * instance with no configured IdP issuer.
 */
import type { SAML } from '@node-saml/node-saml';

import {
    buildSamlInstance,
    decodeSamlRelayState,
    encodeSamlRelayState,
    newSamlRequestBinding,
    validateSamlResponse,
    type SamlRelayState,
} from '@/lib/security/saml-client';
import type { SamlConfig } from '@/app-layer/schemas/sso-config.schemas';

const CALLBACK_URL = 'https://app.example.com/api/auth/sso/saml/callback';
const IDP_ENTITY = 'https://idp.example.com/entity';
const REQUEST = newSamlRequestBinding(new Date('2026-12-01T10:00:00Z'));
const EXPECTED = { callbackUrl: CALLBACK_URL, requestId: REQUEST.id };
const BEARER = 'urn:oasis:names:tc:SAML:2.0:cm:bearer';

const SIG_256 = 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256';
const DIGEST_256 = 'http://www.w3.org/2001/04/xmlenc#sha256';

function body(xml: string): string {
    return Buffer.from(xml, 'utf8').toString('base64');
}

const GOOD_BODY = body(
    `<x><ds:SignatureMethod Algorithm="${SIG_256}"/><ds:DigestMethod Algorithm="${DIGEST_256}"/></x>`,
);

type PostResponseResult = Awaited<ReturnType<SAML['validatePostResponseAsync']>>;

function stubSaml(assertion: unknown): SAML {
    return stubSamlFor(assertion, IDP_ENTITY);
}

function stubSamlFor(assertion: unknown, idpIssuer: string | undefined): SAML {
    const result: PostResponseResult = {
        profile: {
            issuer: IDP_ENTITY,
            nameID: 'maria@example.com',
            nameIDFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
            getAssertion: () => assertion as Record<string, unknown>,
        },
        loggedOut: false,
    };
    return {
        validatePostResponseAsync: jest.fn(async () => result),
        options: { idpIssuer },
    } as unknown as SAML;
}

function stubSamlWithoutGetAssertion(): SAML {
    const result: PostResponseResult = {
        profile: {
            issuer: IDP_ENTITY,
            nameID: 'maria@example.com',
            nameIDFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
        },
        loggedOut: false,
    };
    return {
        validatePostResponseAsync: jest.fn(async () => result),
        options: { idpIssuer: IDP_ENTITY },
    } as unknown as SAML;
}

function assertionWith(confirmation: unknown): unknown {
    return { Assertion: { Subject: [{ SubjectConfirmation: [confirmation] }] } };
}

const future = (): string => new Date(Date.now() + 60 * 60_000).toISOString();

const NO_CONFIRMATION = 'SAML assertion has no bearer confirmation for this request at this callback';

describe('decodeSamlRelayState', () => {
    it('refuses relay state sealed before request binding existed', () => {
        const legacy = Buffer.from(
            JSON.stringify({ tenantSlug: 'acme', providerId: 'idp-1' }),
        ).toString('base64url');
        expect(decodeSamlRelayState(legacy)).toBeNull();
    });

    it('round-trips a relay state that carries its request', () => {
        const state: SamlRelayState = { tenantSlug: 'acme', providerId: 'idp-1', request: REQUEST };
        expect(decodeSamlRelayState(encodeSamlRelayState(state))).toEqual(state);
    });
});

describe('the request cache built into an instance', () => {
    const config = {
        entityId: IDP_ENTITY,
        ssoUrl: 'https://idp.example.com/sso',
        certificate: 'MIICzjCCAbagAwIBAgIJAKFakeCertForUnitTestsOnly',
    } as unknown as SamlConfig;

    function cacheOf(): {
        saveAsync: (k: string, v: string) => Promise<unknown>;
        getAsync: (k: string) => Promise<string | null>;
    } {
        const saml = buildSamlInstance(config, CALLBACK_URL, 'https://app.example.com/sp', REQUEST);
        return (saml.options as unknown as {
            cacheProvider: {
                saveAsync: (k: string, v: string) => Promise<unknown>;
                getAsync: (k: string) => Promise<string | null>;
            };
        }).cacheProvider;
    }

    it("saves and returns only this flow's request", async () => {
        const cache = cacheOf();
        await expect(cache.saveAsync(REQUEST.id, 'v')).resolves.toEqual({
            value: 'v',
            createdAt: Date.parse(REQUEST.issuedAt),
        });
        await expect(cache.getAsync(REQUEST.id)).resolves.toBe(REQUEST.issuedAt);
    });

    it('knows nothing of another request', async () => {
        const cache = cacheOf();
        await expect(cache.saveAsync('_another', 'v')).resolves.toBeNull();
        await expect(cache.getAsync('_another')).resolves.toBeNull();
    });
});

describe('validateSamlResponse — confirmation shapes', () => {
    it('refuses a profile that exposes no assertion', async () => {
        await expect(
            validateSamlResponse(stubSamlWithoutGetAssertion(), GOOD_BODY, EXPECTED),
        ).rejects.toThrow(NO_CONFIRMATION);
    });

    it('refuses a confirmation that carries no attributes at all', async () => {
        const saml = stubSaml(assertionWith({ SubjectConfirmationData: [{ $: {} }] }));
        await expect(validateSamlResponse(saml, GOOD_BODY, EXPECTED)).rejects.toThrow(NO_CONFIRMATION);
    });

    it('refuses a bearer confirmation with no confirmation data', async () => {
        const saml = stubSaml(assertionWith({ $: { Method: BEARER } }));
        await expect(validateSamlResponse(saml, GOOD_BODY, EXPECTED)).rejects.toThrow(NO_CONFIRMATION);
    });

    it('refuses a bearer confirmation whose data has no attributes', async () => {
        const saml = stubSaml(assertionWith({ $: { Method: BEARER }, SubjectConfirmationData: [{}] }));
        await expect(validateSamlResponse(saml, GOOD_BODY, EXPECTED)).rejects.toThrow(NO_CONFIRMATION);
    });

    it('accepts a confirmation given as a single object rather than a list', async () => {
        const saml = stubSaml({
            Assertion: {
                Subject: {
                    SubjectConfirmation: {
                        $: { Method: BEARER },
                        SubjectConfirmationData: {
                            $: { Recipient: CALLBACK_URL, InResponseTo: REQUEST.id, NotOnOrAfter: future() },
                        },
                    },
                },
            },
        });
        await expect(validateSamlResponse(saml, GOOD_BODY, EXPECTED)).resolves.toMatchObject({
            nameId: 'maria@example.com',
            email: 'maria@example.com',
        });
    });
});

describe('validateSamlResponse — issuer backstop', () => {
    it('refuses every assertion when the instance has no configured IdP issuer', async () => {
        const saml = stubSamlFor(assertionWith({}), undefined);
        await expect(validateSamlResponse(saml, GOOD_BODY, EXPECTED)).rejects.toThrow(
            'SAML assertion was issued by an unexpected identity provider',
        );
    });
});

describe('validateSamlResponse — algorithm declarations', () => {
    it("reads a single-quoted Algorithm attribute and judges it like a double-quoted one", async () => {
        const saml = stubSaml(assertionWith({}));
        const single = body(
            `<x><SignatureMethod Algorithm='${SIG_256}'/><DigestMethod Algorithm='${DIGEST_256}'/></x>`,
        );
        // Both declarations pass, so the refusal comes from the confirmation check.
        await expect(validateSamlResponse(saml, single, EXPECTED)).rejects.toThrow(NO_CONFIRMATION);
    });

    it('refuses a declaration with no Algorithm attribute, naming none', async () => {
        const saml = stubSaml(assertionWith({}));
        const bare = body(`<x><SignatureMethod /><DigestMethod Algorithm="${DIGEST_256}"/></x>`);
        await expect(validateSamlResponse(saml, bare, EXPECTED)).rejects.toThrow(
            'SAML response uses a refused SignatureMethod: none named',
        );
        expect(saml.validatePostResponseAsync).not.toHaveBeenCalled();
    });
});
