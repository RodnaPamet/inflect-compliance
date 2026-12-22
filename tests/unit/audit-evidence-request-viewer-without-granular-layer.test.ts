/**
 * An evidence-request viewer whose context carries no granular permission
 * layer (or one missing the audits / evidence domains) is neither a requestee
 * nor a reader of any request: those rules read only the granular keys, and a
 * missing key grants nothing.
 */
import { isRequestee, maySeeEvidenceRequest, type EvidenceRequestViewer } from '@/lib/audit-evidence-requests/rules';

type AppPermissions = NonNullable<EvidenceRequestViewer['appPermissions']>;

const coarse = { canRead: true, canWrite: true };

describe('evidence-request rules without a granular layer', () => {
    const noLayer: EvidenceRequestViewer = { userId: 'u-elena', permissions: coarse, appPermissions: null };
    const noDomains: EvidenceRequestViewer = {
        userId: 'u-elena',
        permissions: coarse,
        appPermissions: {} as unknown as AppPermissions,
    };

    it('is never a requestee, even when the request is asked of the viewer', () => {
        expect(isRequestee(noLayer, { requesteeIds: ['u-elena'] })).toBe(false);
        expect(isRequestee(noDomains, { requesteeIds: ['u-elena'] })).toBe(false);
    });

    it('sees no request at any status', () => {
        expect(maySeeEvidenceRequest(noLayer, 'OPEN')).toBe(false);
        expect(maySeeEvidenceRequest(noDomains, 'ACCEPTED')).toBe(false);
    });
});
