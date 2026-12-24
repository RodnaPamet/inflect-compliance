/**
 * The client half of `downloadEvidenceFile`'s record gates
 * (`src/lib/evidence-download-access.ts`): a page offers a download exactly
 * where the route would serve it.
 */
import { mayDownloadEvidenceFile } from '@/lib/evidence-download-access';

const reader = { canWrite: false, canDownload: true };
const editor = { canWrite: true, canDownload: true };

describe('mayDownloadEvidenceFile', () => {
    it('refuses archived evidence to everybody', () => {
        expect(mayDownloadEvidenceFile({ isArchived: true, controlLinkCount: 3 }, editor)).toBe(false);
    });

    it('refuses a role without the download grant, whatever its tier', () => {
        expect(mayDownloadEvidenceFile({ controlLinkCount: 3 }, { canWrite: true, canDownload: false })).toBe(false);
    });

    it('lets the write tier download unlinked evidence', () => {
        expect(mayDownloadEvidenceFile({ controlLinkCount: 0 }, editor)).toBe(true);
    });

    it('lets the read tier download evidence linked to a control or answering an evidence request (#6038)', () => {
        expect(mayDownloadEvidenceFile({ controlLinkCount: 1 }, reader)).toBe(true);
        expect(mayDownloadEvidenceFile({ controlLinkCount: 0, requestLinkCount: 1 }, reader)).toBe(true);
        expect(mayDownloadEvidenceFile({ controlLinkCount: 0, requestLinkCount: 0 }, reader)).toBe(false);
        expect(mayDownloadEvidenceFile({ controlLinkCount: 0 }, reader)).toBe(false);
    });
});
