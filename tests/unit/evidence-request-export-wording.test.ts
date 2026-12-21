/**
 * Infleqt Audit 4Un: the spreadsheet's status words are the list's own, in
 * both languages, so a status reads the same on screen and in the file.
 */
import { requestExportWording } from '@/lib/audit-evidence-requests/export-wording';

describe('the export wording', () => {
    it.each(['en', 'bg'] as const)('uses the list’s status words in %s', (locale) => {
        const messages = require(`../../messages/${locale}.json`) as {
            audits: { evidenceRequests: { status: Record<string, string> } };
        };
        expect(requestExportWording(locale).status).toEqual(messages.audits.evidenceRequests.status);
    });

    it('words every column in both languages', () => {
        const keys = (o: object) => Object.keys(o).sort();
        const en = requestExportWording('en');
        const bg = requestExportWording('bg');
        expect(keys(bg.columns)).toEqual(keys(en.columns));
        for (const value of Object.values(bg.columns)) expect(value.trim()).not.toBe('');
    });
});
