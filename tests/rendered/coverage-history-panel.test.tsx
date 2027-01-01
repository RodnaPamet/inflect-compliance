/**
 * "Coverage on two dates" on a framework's Coverage tab, with the real message
 * catalogues in both languages:
 *
 *   - switched off, or before the server has answered, there is nothing;
 *   - a comparison is asked for only once there are two days in order;
 *   - a date with no figures reads "Not assessed", never nought, and a cut read
 *     shows no figure at all;
 *   - each change says what happened, with a link to what still exists.
 */
import * as React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';

import { ApiClientError } from '@/lib/api-client';
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

let locale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => {
    const text = (namespace: string, key: string) => {
        const found = `${namespace}.${key}`.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], locale === 'en' ? en : bg);
        if (typeof found !== 'string') throw new Error(`no message ${namespace}.${key} (${locale})`);
        return found;
    };
    const fill = (message: string, values: Record<string, unknown> = {}) =>
        message.replace(/\{(\w+)(, number)?\}/g, (_m, name, number) => (number ? (values[name] as number).toLocaleString('en-US') : String(values[name])));
    return {
        useLocale: () => locale,
        useTranslations: (namespace: string) =>
            Object.assign((key: string, values?: Record<string, unknown>) => fill(text(namespace, key), values), {
                rich: (key: string, values: Record<string, () => React.ReactNode>) =>
                    text(namespace, key).split(/<(\w+)><\/\1>/).map((part, k) => (k % 2 ? <span key={k}>{values[part]()}</span> : part)),
            }),
    };
});
jest.mock('@/lib/content-i18n/use-content-text', () => ({ useContentText: () => (s: string) => s }));
jest.mock('@/components/ui/date-picker/date-picker', () => ({
    DatePicker: ({ id, value, onChange, disabledDays }: { id: string; value: Date | null; onChange: (d: Date | null) => void; disabledDays: { before?: Date; after?: Date }[] }) => (
        <input
            id={id}
            data-first={disabledDays[0].before?.toISOString().slice(0, 10)}
            data-last={disabledDays[1].after?.toISOString().slice(0, 10)}
            value={value ? value.toISOString().slice(0, 10) : ''}
            onChange={(e) => onChange(new Date(`${e.target.value}T00:00:00.000Z`))}
        />
    ),
}));

const answers = new Map<string, { data?: unknown; error?: Error }>();
const asked: string[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string) => {
        asked.push(path);
        return { isLoading: !answers.has(path), mutate: jest.fn(), ...answers.get(path) };
    },
}));

import { CoverageHistoryPanel } from '@/components/frameworks/CoverageHistoryPanel';

const PATH = '/frameworks/ISO%2027001?action=history';
const base = { enabled: true, framework: { key: 'ISO 27001', name: 'ISO/IEC 27001' }, startsOn: '2027-01-02', today: '2027-01-20', comparison: null };
const COMPARED = `${PATH}&from=2027-01-05&to=2027-01-20`;
const figures = (over: object) => ({ total: 10, covered: 0, evidenced: null, partiallyCovered: 1, reviewNeeded: 0, notCovered: 9, ...over });
const control = { controlId: 'c1', control: { code: 'AC-1', name: 'Access reviews' }, controlWithheld: false };
const state = (over: object = {}) => ({ covered: true, evidenced: true, reach: 'DIRECT', ...over });
const change = {
    requirementId: 'r1', code: 'A.5.1', title: 'Policies', direction: 'DOWN', before: state(), after: state({ evidenced: false }),
    controlsAdded: [], controlsRemoved: [], applicabilityChanged: [], evidenceGained: [], evidenceLost: [], routes: [],
};
const compared = (over: object) => ({
    data: { ...base, comparison: { from: '2027-01-05', to: '2027-01-20', status: 'COMPARED', evidence: 'SHOWN', before: figures({ covered: 4, evidenced: 3, notCovered: 5 }), after: null, changes: [], ...over } },
});
const show = () => render(<CoverageHistoryPanel tenantSlug="acme" frameworkKey="ISO 27001" />);
const choose = (from = '2027-01-05') => fireEvent.change(document.getElementById('coverage-history-from')!, { target: { value: from } });

beforeEach(() => {
    locale = 'en';
    answers.clear();
    asked.length = 0;
    answers.set(PATH, { data: base });
});

describe('coverage on two dates', () => {
    it.each([['switched off', { data: { enabled: false } }], ['no answer yet', {}], ['no answer at all', { error: new Error('down') }]])('%s: nothing', (_name, answer) => {
        answers.set(PATH, answer);
        expect(show().container).toBeEmptyDOMElement();
    });

    it('offers only the days there are, and asks for nothing until two are in order', () => {
        show();
        const from = document.getElementById('coverage-history-from')!;
        expect([from.dataset.first, from.dataset.last]).toEqual(['2027-01-02', '2027-01-20']);
        choose('2027-01-20');
        expect(screen.getByText(en.frameworks.detail.history.notInOrder)).toBeInTheDocument();
        expect(new Set(asked)).toEqual(new Set([PATH]));
        choose();
        expect(asked).toContain(COMPARED);
    });

    it('says so on the first day, when there are no two days yet', () => {
        answers.set(PATH, { data: { ...base, startsOn: '2027-01-20' } });
        show();
        expect(screen.getByText(en.frameworks.detail.history.nothingYetTitle)).toBeInTheDocument();
        expect(document.getElementById('coverage-history-from')).toBeNull();
    });

    it('a date with no figures is not assessed, never nought', () => {
        answers.set(COMPARED, compared({}));
        show();
        choose();
        const row = screen.getByTestId('coverage-history-covered');
        expect(row).toHaveTextContent('4 of 10');
        expect(row).toHaveTextContent('Not assessed');
        expect(row).not.toHaveTextContent('0 of');
    });

    describe.each(['en', 'bg'] as const)('what it may say (%s)', (language) => {
        const words = (language === 'en' ? en : bg).frameworks.detail.history;
        const compare = (over: object) => {
            locale = language;
            answers.set(COMPARED, compared(over));
            show();
            choose();
        };

        it('no change: nothing that decides the coverage, not that the two days are the same', () => {
            compare({});
            expect(screen.getByText(words.noChangeTitle)).toBeInTheDocument();
            expect(screen.getByText(words.noChangeDescription)).toBeInTheDocument();
            expect(screen.queryByText(words.evidenceWithheld)).toBeNull();
        });

        it('no change and evidence withheld: only that evidence is not shown, once', () => {
            compare({ evidence: 'WITHHELD' });
            expect(screen.queryByTestId('coverage-history-evidenced')).toBeNull();
            expect(screen.getByText(words.noChangeShownTitle)).toBeInTheDocument();
            expect(screen.getByText(words.evidenceWithheld)).toBeInTheDocument();
            for (const claim of [words.noChangeTitle, words.noChangeDescription]) expect(screen.queryByText(claim)).toBeNull();
        });

        it('changes and evidence withheld: says so above them', () => {
            compare({ evidence: 'WITHHELD', changes: [{ ...change, controlsAdded: [control] }] });
            expect(screen.getByText(words.evidenceWithheld)).toBeInTheDocument();
        });

        it('a control the role does not show is not called deleted, and has no link', () => {
            compare({ changes: [{ ...change, controlsAdded: [{ controlId: 'c9', control: null, controlWithheld: true }] }] });
            const item = screen.getByTestId('coverage-history-change-A.5.1');
            expect(item).toHaveTextContent(words.controlAdded.replace('<control></control>', words.withheldControl));
            expect(item).not.toHaveTextContent(words.deletedControl);
            expect(within(item).queryByRole('link')).toBeNull();
        });
    });

    it('a cut read shows its limit and no figure; nothing on either day says so', () => {
        answers.set(COMPARED, compared({ status: 'INCOMPLETE', read: 'mappings', cap: 2000 }));
        const { unmount } = show();
        choose();
        expect(screen.getByTestId('coverage-history-incomplete')).toHaveTextContent('2,000');
        expect(screen.queryByTestId('coverage-history-result')).toBeNull();
        unmount();
        answers.set(COMPARED, compared({ status: 'NOT_ASSESSED', before: null }));
        show();
        choose();
        expect(screen.getByTestId('coverage-history-not-assessed')).toBeInTheDocument();
    });

    it('a refusal is the server’s own sentence', () => {
        answers.set(COMPARED, { error: new ApiClientError('x', 'BAD_REQUEST', 400, undefined, undefined, 'One of the days has not come yet.') });
        show();
        choose();
        expect(screen.getByText('One of the days has not come yet.')).toBeInTheDocument();
    });

    it.each(['en', 'bg'] as const)('each change says what happened, with a link to what still exists (%s)', (language) => {
        locale = language;
        const words = (language === 'en' ? en : bg).frameworks.detail.history;
        const evidence = { ...control, evidenceId: 'e1', title: 'Q4 export' };
        answers.set(COMPARED, compared({
            changes: [{
                ...change,
                controlsAdded: [control],
                controlsRemoved: [{ ...control, cause: 'UNLINKED' }, { controlId: 'c2', control: null, controlWithheld: false, cause: 'CONTROL_DELETED' }],
                applicabilityChanged: [{ ...control, applicable: false }, { ...control, controlId: 'c3', applicable: true }],
                evidenceGained: [evidence],
                evidenceLost: (['DELETED', 'UNLINKED', 'EXPIRED', 'ARCHIVED', 'STATUS'] as const).map((cause, i) => ({ ...evidence, evidenceId: `l${i}`, title: cause === 'DELETED' ? null : 'Q4 export', cause })),
                routes: (['MAPPING', 'CONTROLS', 'BOTH'] as const).map((because, i) => ({ framework: { key: 'SOC2', name: 'SOC 2' }, code: `CC${i}`, title: 't', before: 'EQUAL', after: null, because, ...(i === 1 ? { linkedCodes: ['Art.23(1)', 'Art.23(2)'] } : {}) })),
            }],
        }));
        show();
        choose();
        const item = screen.getByTestId('coverage-history-change-A.5.1');
        expect(item).toHaveTextContent(`${words.standing.EVIDENCED} → ${words.standing.DIRECT}`);
        expect(within(item).getAllByRole('link', { name: 'AC-1 · Access reviews' })[0]).toHaveAttribute('href', '/t/acme/controls/c1');
        expect(within(item).getAllByRole('link', { name: 'Q4 export' })[0]).toHaveAttribute('href', '/t/acme/evidence?ev=l1');
        const lines = within(item).getAllByRole('listitem').map((li) => li.textContent);
        expect(lines).toHaveLength(14);
        expect(lines).toContain(words.controlRemoved.CONTROL_DELETED.replace('<control></control>', words.deletedControl));
        expect(lines[13]).toBe(words.route.BOTH.replace('{framework}', 'SOC 2').replace('{code}', 'CC2').replace('{before}', words.strength.EQUAL).replace('{after}', words.noRoute));
        // The articles the controls are on, where the mapping names another code.
        expect(lines.filter((line) => line!.endsWith(words.routeLinkedTo.replace('{codes}', 'Art.23(1), Art.23(2)')))).toEqual([lines[12]]);
        // Nothing is left untranslated or unfilled.
        expect(item.textContent).not.toMatch(/[<>{}]|frameworks\./);
    });
});
