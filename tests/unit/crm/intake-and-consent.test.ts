/**
 * CRM intake definitions and consent eligibility (Inflect Business P03.1b),
 * without a database: what a form may ask, what a submission may carry, and
 * which consent fact decides.
 */
import {
    canonicalIntakePayload,
    CrmIntakeDefinitionSchema,
    CrmIntakeSubmissionSchema,
    intakeDefinitionProblem,
    intakeSubmissionProblem,
    type StoredIntakeConsent,
    type StoredIntakeField,
} from '@/lib/crm/intake-definition';
import { consentEligibility, type ConsentFact } from '@/lib/crm/consent';

const def = (over: Record<string, unknown> = {}) =>
    CrmIntakeDefinitionSchema.parse({
        fields: [
            { field: 'personName', required: true },
            { field: 'email', required: true },
        ],
        consents: [{ key: 'newsletter', channel: 'EMAIL', label: 'Send me news.' }],
        sourceCode: 'web',
        ...over,
    });

describe('a form definition', () => {
    it('asks for a contact point, each field and purpose once, and a consent only on a channel it asks for', () => {
        expect(intakeDefinitionProblem(def())).toBeNull();
        expect(intakeDefinitionProblem(def({ fields: [{ field: 'personName', required: true }] }))).toBe('CRM_INTAKE_NEEDS_CONTACT');
        expect(
            intakeDefinitionProblem(
                def({
                    fields: [
                        { field: 'email', required: true },
                        { field: 'email', required: false },
                    ],
                }),
            ),
        ).toBe('CRM_INTAKE_FIELD_TWICE');
        expect(
            intakeDefinitionProblem(def({ consents: [{ key: 'calls', channel: 'PHONE', label: 'Call me.' }] })),
        ).toBe('CRM_INTAKE_CONSENT_CHANNEL_NOT_ASKED');
        expect(
            intakeDefinitionProblem(
                def({
                    consents: [
                        { key: 'news', channel: 'EMAIL', label: 'A' },
                        { key: 'news', channel: 'EMAIL', label: 'B' },
                    ],
                }),
            ),
        ).toBe('CRM_INTAKE_PURPOSE_TWICE');
        expect(
            intakeDefinitionProblem(def({ fields: [{ field: 'email', required: true }, { field: 'companyJurisdiction', required: false }] })),
        ).toBe('CRM_INTAKE_JURISDICTION_WITHOUT_NUMBER');
    });

    it('is strict: an unknown member, a sixth consent or a malformed code is refused', () => {
        expect(() => def({ tenantId: 't1' })).toThrow();
        expect(() => def({ sourceCode: 'Web Site' })).toThrow();
        expect(() =>
            def({ consents: Array.from({ length: 6 }, (_, i) => ({ key: `p${i}x`, channel: 'EMAIL', label: 'x' })) }),
        ).toThrow();
        expect(() => def({ consents: [{ key: 'News', channel: 'EMAIL', label: 'x' }] })).toThrow();
    });
});

describe('a submission', () => {
    const fields: StoredIntakeField[] = [
        { field: 'personName', required: true },
        { field: 'email', required: false },
        { field: 'phone', required: false },
    ];
    const consents: StoredIntakeConsent[] = [
        { key: 'newsletter', channel: 'EMAIL', label: 'News', labelHash: 'a'.repeat(64) },
        { key: 'calls', channel: 'PHONE', label: 'Calls', labelHash: 'b'.repeat(64) },
    ];
    const sub = (over: Record<string, unknown> = {}) =>
        CrmIntakeSubmissionSchema.parse({
            submissionKey: 'key-12345',
            formVersion: 1,
            fields: { personName: 'Ana', email: 'ana@example.test' },
            ...over,
        });

    it('refuses forged members at every level', () => {
        expect(() => sub({ tenantId: 't2' })).toThrow();
        expect(() => sub({ fields: { personName: 'Ana', email: 'a@b.cd', ownerUserId: 'u1' } })).toThrow();
        expect(() => sub({ consents: { newsletter: false } })).toThrow();
        expect(() => sub({ submissionKey: 'short' })).toThrow();
    });

    it('fits only the version it names', () => {
        expect(intakeSubmissionProblem(sub(), fields, consents)).toBeNull();
        expect(intakeSubmissionProblem(sub({ fields: { personName: 'Ana', email: 'a@b.cd', message: 'hi' } }), fields, consents)).toBe(
            'CRM_INTAKE_FIELD_NOT_ASKED',
        );
        expect(intakeSubmissionProblem(sub({ fields: { email: 'a@b.cd' } }), fields, consents)).toBe('CRM_INTAKE_FIELD_REQUIRED');
        expect(intakeSubmissionProblem(sub({ fields: { personName: 'Ana' } }), fields, consents)).toBe('CRM_INTAKE_NEEDS_CONTACT');
        expect(intakeSubmissionProblem(sub({ consents: { webinars: true } }), fields, consents)).toBe('CRM_INTAKE_CONSENT_NOT_OFFERED');
        expect(intakeSubmissionProblem(sub({ consents: { calls: true } }), fields, consents)).toBe('CRM_INTAKE_CONSENT_WITHOUT_CONTACT');
    });

    it('hashes the same content the same way whatever the order or padding, and the key is not part of it', () => {
        const a = sub({ fields: { email: 'ana@example.test', personName: ' Ana ' }, consents: { calls: true, newsletter: true } });
        const b = sub({
            submissionKey: 'another-key',
            fields: { personName: 'Ana', email: 'ana@example.test', phone: '' },
            consents: { newsletter: true, calls: true },
        });
        expect(canonicalIntakePayload(a)).toBe(canonicalIntakePayload(b));
        expect(canonicalIntakePayload(a)).not.toBe(canonicalIntakePayload(sub({ fields: { personName: 'Ana', email: 'x@example.test' } })));
    });
});

describe('consent eligibility', () => {
    const at = (iso: string) => new Date(iso);
    const fact = (id: string, purposeKey: string, kind: ConsentFact['kind'], iso: string): ConsentFact => ({
        id,
        purposeKey,
        kind,
        occurredAt: at(iso),
    });

    it('is no consent with no fact, and a withdrawal decides over a grant for the purpose', () => {
        expect(consentEligibility([], 'news')).toMatchObject({ eligible: false, reason: 'NO_CONSENT_RECORDED' });
        const granted = fact('1', 'news', 'GRANTED', '2026-01-01T00:00:00Z');
        expect(consentEligibility([granted], 'news')).toMatchObject({ eligible: true, decidedBy: granted });
        expect(consentEligibility([granted], 'calls')).toMatchObject({ eligible: false, reason: 'NO_CONSENT_RECORDED' });
        const withdrawn = fact('2', 'news', 'WITHDRAWN', '2026-02-01T00:00:00Z');
        expect(consentEligibility([withdrawn, granted], 'news')).toMatchObject({ eligible: false, reason: 'WITHDRAWN_FOR_PURPOSE' });
    });

    it('lets no grant, earlier or later, revive a withdrawal, and a withdrawal from every purpose covers each', () => {
        const older = fact('1', 'news', 'GRANTED', '2025-06-01T00:00:00Z');
        const every = fact('2', '*', 'WITHDRAWN', '2026-01-01T00:00:00Z');
        expect(consentEligibility([older, every], 'news')).toMatchObject({ eligible: false, reason: 'WITHDRAWN_FROM_EVERY_PURPOSE' });
        const renewed = fact('3', 'news', 'GRANTED', '2026-03-01T00:00:00Z');
        expect(consentEligibility([older, every, renewed], 'news')).toMatchObject({ eligible: false, decidedBy: every });
        // A grant naming `*` is not a grant of anything (the database refuses one too).
        expect(consentEligibility([fact('4', '*', 'GRANTED', '2026-04-01T00:00:00Z')], 'news').eligible).toBe(false);
    });

    it('lets a withdrawal win a tie at the same instant', () => {
        const g = fact('9', 'news', 'GRANTED', '2026-01-01T00:00:00Z');
        const w = fact('1', 'news', 'WITHDRAWN', '2026-01-01T00:00:00Z');
        expect(consentEligibility([g, w], 'news').eligible).toBe(false);
        expect(consentEligibility([w, g], 'news').eligible).toBe(false);
    });
});
