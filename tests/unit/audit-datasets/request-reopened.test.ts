/**
 * What is said of a request reopened after its file was imported (F3 order 1): from the
 * stamps of the two rows alone, so each thing they cannot show is left unsaid here.
 */
import { createTranslator } from 'next-intl';

import { decidedSince, reopenedSaid, requestReopened, type ImportedFrom } from '@/lib/audit-datasets/request-reopened';
import bg from '../../../messages/bg.json';
import en from '../../../messages/en.json';

const at = (time: string) => new Date(`2026-03-05T${time}:00.000Z`);
const FILE = 'a'.repeat(64);
const imported = (status: string, decidedAt: Date | null, cancelledAt: Date | null = null): ImportedFrom => ({
    createdAt: at('10:00'),
    sourceFileSha256: FILE,
    request: { id: 'r-1', number: 3, title: 'Stock list', status, decidedAt, cancelledAt },
});
const file = (time: string, sha256: string | null = 'b'.repeat(64)) => ({ createdAt: at(time), sha256 });
const state = (...of: Parameters<typeof requestReopened>) => requestReopened(...of)?.state ?? null;

describe('whether a request was reopened after the import', () => {
    it('is silent while the last decision is the acceptance the file was imported under', () => {
        expect(state(imported('ACCEPTED', at('09:00')), [])).toBeNull();
        // At the very same moment nothing shows which came first, so nothing is claimed.
        expect(decidedSince(imported('RETURNED', at('10:00')))).toBe(false);
        expect(state(imported('RETURNED', at('10:00')), [])).toBeNull();
        expect(state(imported('ACCEPTED', null), [file('11:00')])).toBeNull();
    });

    it.each(['OPEN', 'SUBMITTED', 'RETURNED'])('says when it last went back to the client while it is %s', (status) => {
        expect(requestReopened(imported(status, at('11:00')), [file('12:00')])).toEqual({ request: { id: 'r-1', number: 3, title: 'Stock list' }, state: 'SENT_BACK', on: '2026-03-05T11:00:00.000Z', added: 0 });
    });

    it('says when it was cancelled, by its own time', () => {
        expect(requestReopened(imported('CANCELLED', at('11:00'), at('12:00')), [])).toMatchObject({ state: 'CANCELLED', on: '2026-03-05T12:00:00.000Z' });
    });

    it('once it is accepted again, speaks only of what else the client sent since the import', () => {
        const again = imported('ACCEPTED', at('13:00'));
        expect(state(again, [])).toBeNull();
        expect(state(again, [file('09:00')])).toBeNull();
        expect(state(again, [file('12:00', FILE)])).toBeNull();
        // A link has no hash, and neither has a file that was since deleted: neither can be told to be the same.
        expect(requestReopened(again, [file('09:00'), file('12:00', FILE), file('12:00', null), file('12:30')])).toMatchObject({ state: 'ACCEPTED_AGAIN', on: '2026-03-05T13:00:00.000Z', added: 2 });
    });
});

describe('the words', () => {
    const words = (locale: 'en' | 'bg') => createTranslator({ locale, messages: locale === 'en' ? en : bg, namespace: 'auditDatasets' }) as unknown as Parameters<typeof reopenedSaid>[1];
    const day = (iso: string) => iso.slice(0, 10);
    const cases = {
        SENT_BACK: requestReopened(imported('RETURNED', at('11:00')), [])!,
        CANCELLED: requestReopened(imported('CANCELLED', at('11:00'), at('12:00')), [])!,
        ACCEPTED_AGAIN: requestReopened(imported('ACCEPTED', at('13:00')), [file('12:00')])!,
    };

    it.each(Object.entries(cases))('%s names the request and the day, in both languages', (_state, said) => {
        for (const locale of ['en', 'bg'] as const) {
            const text = reopenedSaid(said, words(locale), day);
            expect(text).toContain('R-3 (Stock list)');
            expect(text).toContain('2026-03-05');
            expect(text).not.toMatch(/[{}]|reopened\./);
        }
    });

    it('counts what was added', () => {
        const two = { ...cases.ACCEPTED_AGAIN, added: 2 };
        expect(reopenedSaid(cases.ACCEPTED_AGAIN, words('en'), day)).toContain('1 file or link.');
        expect(reopenedSaid(two, words('en'), day)).toContain('2 files or links.');
        expect(reopenedSaid(cases.ACCEPTED_AGAIN, words('bg'), day)).toContain('1 файл или връзка.');
        expect(reopenedSaid(two, words('bg'), day)).toContain('2 файла или връзки.');
    });
});
