/**
 * A link a person saves is an http(s) address with no password in it.
 *
 * Every such field shares `httpUrl()`. `z.string().url()` alone accepts any
 * scheme `new URL()` parses, and a saved link is shown to other members as
 * something to click.
 */
jest.mock('@/app-layer/context', () => ({ getTenantCtx: jest.fn(async () => ({ requestId: 'r', tenantId: 't' })) }));
jest.mock('@/app-layer/usecases/control', () => ({ createAutomatedTestRun: jest.fn(async () => ({ id: 'run-1' })) }));

import { NextRequest } from 'next/server';
import {
    CreatePolicyVersionSchema,
    CreateVendorDocumentSchema,
    CreateVendorSchema,
    LinkAssetEvidenceSchema,
    LinkEvidenceSchema,
    LinkRiskEvidenceSchema,
    LinkTaskEvidenceSchema,
    LinkTestEvidenceSchema,
    UpdateVendorSchema,
} from '@/lib/schemas';
import { NewVendorFormSchema } from '@/lib/schemas/vendor-form';
import { OidcConfigSchema, SamlConfigSchema, UpsertSsoConfigInput } from '@/app-layer/schemas/sso-config.schemas';
import { createAutomatedTestRun } from '@/app-layer/usecases/control';
import { POST as automationRun } from '@/app/api/t/[tenantSlug]/tests/plans/[planId]/automation-run/route';

const saml = (over: Record<string, unknown>) => ({
    name: 'Okta', type: 'SAML',
    config: { entityId: 'urn:okta', ssoUrl: 'https://idp.example/sso', certificate: 'MIIC', ...over },
});
const oidc = (over: Record<string, unknown>) => ({
    name: 'Okta', type: 'OIDC',
    config: { issuer: 'https://idp.example', clientId: 'c', clientSecret: 's', ...over },
});

/** Every field a person saves a link through: its name, and whether it accepts a value. */
const FIELDS: Array<[string, (url: string) => boolean]> = [
    ['control evidence', (url) => LinkEvidenceSchema.safeParse({ kind: 'LINK', url }).success],
    ['policy version', (url) => CreatePolicyVersionSchema.safeParse({ contentType: 'EXTERNAL_LINK', externalUrl: url }).success],
    ['task evidence', (url) => LinkTaskEvidenceSchema.safeParse({ url }).success],
    ['risk evidence', (url) => LinkRiskEvidenceSchema.safeParse({ url }).success],
    ['asset evidence', (url) => LinkAssetEvidenceSchema.safeParse({ url }).success],
    ['test evidence', (url) => LinkTestEvidenceSchema.safeParse({ kind: 'LINK', url }).success],
    ['new vendor website', (url) => CreateVendorSchema.safeParse({ name: 'Acme', websiteUrl: url }).success],
    ['new vendor form', (url) => NewVendorFormSchema.safeParse({ name: 'Acme', criticality: 'LOW', websiteUrl: url }).success],
    ['vendor website', (url) => UpdateVendorSchema.safeParse({ websiteUrl: url }).success],
    ['vendor document', (url) => CreateVendorDocumentSchema.safeParse({ type: 'CONTRACT', externalUrl: url }).success],
    ['SAML sign-in address', (url) => UpsertSsoConfigInput.safeParse(saml({ ssoUrl: url })).success],
    ['OIDC issuer', (url) => UpsertSsoConfigInput.safeParse(oidc({ issuer: url })).success],
    ['OIDC discovery address', (url) => UpsertSsoConfigInput.safeParse(oidc({ discoveryUrl: url })).success],
];

describe.each(FIELDS)('%s', (_name, accepts) => {
    it.each([
        'https://example.com/a?b=1&c=2#d',
        'http://intranet/wiki',
        'http://10.0.0.4:8080/report',
        // An Azure DevOps clone address names its organisation this way.
        'https://acme@dev.azure.com/acme/_git/repo',
    ])('accepts %s', (url) => {
        expect(accepts(url)).toBe(true);
    });

    it.each([
        'javascript:void(0)',
        'data:text/html,hello',
        'file:///etc/hosts',
        'ftp://files.example.com/a.pdf',
        'https://reader:secret@files.example.com/a.pdf', // pragma: allowlist secret
        'not a url',
    ])('refuses %s', (url) => {
        expect(accepts(url)).toBe(false);
    });
});

describe('the sentence a refusal shows', () => {
    const reasonFor = (url: string) =>
        LinkTaskEvidenceSchema.safeParse({ url }).error?.issues.map((i) => i.message);

    it('says which addresses are accepted, once', () => {
        expect(reasonFor('ftp://files.example.com/a.pdf')).toEqual([
            'Must be a web address starting with http:// or https://',
        ]);
    });

    it('says a password is the problem when it is', () => {
        expect(reasonFor('https://reader:secret@files.example.com/a.pdf')).toEqual([ // pragma: allowlist secret
            'Must not contain a password',
        ]);
    });

    it('names the SSO field that was refused, once', () => {
        const issues = UpsertSsoConfigInput.safeParse(saml({ ssoUrl: 'ftp://idp.example' })).error?.issues;
        expect(issues?.map((i) => i.path.join('.'))).toEqual(['config.ssoUrl']);
        const notAnAddress = UpsertSsoConfigInput.safeParse(oidc({ issuer: 'nope' })).error?.issues;
        expect(notAnAddress?.map((i) => i.path.join('.'))).toEqual(['config.issuer']);
    });
});

describe('what was saved before the rule', () => {
    it('a stored SSO provider still reads: sign-in parses it with the stored-config schemas', () => {
        expect(SamlConfigSchema.safeParse(saml({ metadataUrl: 'file:///srv/metadata.xml' }).config).success).toBe(true);
        expect(OidcConfigSchema.safeParse(oidc({ discoveryUrl: 'https://a:b@idp.example/d' }).config).success).toBe(true); // pragma: allowlist secret
    });

    it('an SSO address that neither sign-in nor the form uses does not stop a save', () => {
        expect(UpsertSsoConfigInput.safeParse(saml({ metadataUrl: 'file:///srv/metadata.xml' })).success).toBe(true);
    });

    it('a vendor whose stored website would now be refused is still edited in its other fields', () => {
        expect(UpdateVendorSchema.safeParse({ name: 'Acme Ltd', status: 'ACTIVE' }).success).toBe(true);
    });
});

describe('a result posted by an automation', () => {
    const post = (url: string) =>
        automationRun(
            new NextRequest('https://app.example/api/t/acme/tests/plans/p1/automation-run', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ result: 'PASS', evidenceLinks: [{ kind: 'LINK', url }] }),
            }),
            { params: Promise.resolve({ tenantSlug: 'acme', planId: 'p1' }) },
        );

    it('records an http(s) evidence link', async () => {
        expect((await post('https://ci.example.com/runs/7')).status).toBe(201);
        expect(createAutomatedTestRun).toHaveBeenCalledTimes(1);
    });

    it('refuses any other scheme and records nothing', async () => {
        (createAutomatedTestRun as jest.Mock).mockClear();
        expect((await post('javascript:void(0)')).status).toBe(400);
        expect(createAutomatedTestRun).not.toHaveBeenCalled();
    });
});
