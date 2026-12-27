/**
 * Which stored files may be served: every one but a file an earlier virus
 * check found infected (owner decision, 2026-12-26).
 */
import { isDownloadAllowed, getBlockedReason } from '../../src/lib/storage/av-scan';

describe('isDownloadAllowed', () => {
    const originalMode = process.env.AV_SCAN_MODE;
    afterEach(() => {
        if (originalMode === undefined) delete process.env.AV_SCAN_MODE;
        else process.env.AV_SCAN_MODE = originalMode;
    });

    // The retired variable may still be set on a deployment: it decides nothing.
    describe.each(['strict', 'permissive', 'disabled', undefined])('with AV_SCAN_MODE=%s', (mode) => {
        beforeEach(() => {
            if (mode === undefined) delete process.env.AV_SCAN_MODE;
            else process.env.AV_SCAN_MODE = mode;
        });

        it.each(['PENDING', 'CLEAN', 'SKIPPED'])('serves a %s file', (status) => {
            expect(isDownloadAllowed(status)).toBe(true);
        });

        it('refuses an INFECTED file', () => {
            expect(isDownloadAllowed('INFECTED')).toBe(false);
        });
    });
});

describe('getBlockedReason', () => {
    it('says the file was found infected', () => {
        expect(getBlockedReason()).toContain('infected');
    });
});
