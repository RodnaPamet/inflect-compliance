/**
 * Infleqt Audit 3d (#6239, owner decision 71) — the one rule for who an
 * evidence request may be asked of.
 *
 *   • a Client may always be asked (2b);
 *   • in an audit firm's client workspace nobody else may, whatever their
 *     role can do;
 *   • elsewhere it is whoever can upload evidence, as before, a custom role
 *     included.
 */
import { mayAnswerEvidenceRequest } from '@/app-layer/usecases/evidence-requestee-eligibility';

const member = (role: string, customRole: { permissionsJson: unknown; baseRole: string } | null = null) =>
    ({ role, customRole }) as Parameters<typeof mayAnswerEvidenceRequest>[0];

describe('mayAnswerEvidenceRequest', () => {
    it('asks a Client in either edition', () => {
        expect(mayAnswerEvidenceRequest(member('CLIENT'), 'AUDIT')).toBe(true);
        expect(mayAnswerEvidenceRequest(member('CLIENT'), 'COMPLIANCE')).toBe(true);
    });

    it('asks nobody else in an audit firm workspace', () => {
        for (const role of ['OWNER', 'ADMIN', 'EDITOR', 'AUDITOR', 'READER', 'EXTERNAL_AUDITOR']) {
            expect(mayAnswerEvidenceRequest(member(role), 'AUDIT')).toBe(false);
        }
    });

    it('asks whoever can upload evidence in Inflect Compliance', () => {
        expect(mayAnswerEvidenceRequest(member('EDITOR'), 'COMPLIANCE')).toBe(true);
        expect(mayAnswerEvidenceRequest(member('READER'), 'COMPLIANCE')).toBe(false);
        expect(
            mayAnswerEvidenceRequest(
                member('READER', { baseRole: 'READER', permissionsJson: { evidence: { upload: true } } }),
                'COMPLIANCE',
            ),
        ).toBe(true);
    });
});
