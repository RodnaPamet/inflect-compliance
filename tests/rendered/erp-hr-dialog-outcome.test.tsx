/**
 * What an employment dialog says back (Inflect Business P22): the answer sits
 * under the form, so in a long form it must be brought into view, every time.
 */
import * as React from 'react';
import { act, fireEvent, render } from '@testing-library/react';

jest.mock('next-intl', () => {
    const t = (key: string) => key;
    return { useTranslations: () => t, useLocale: () => 'en' };
});
jest.mock('next/navigation', () => ({ useRouter: () => ({ back: jest.fn(), push: jest.fn(), refresh: jest.fn() }) }));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

import { HrDialog, type HrDialogProps } from '@/app/t/[tenantSlug]/(app)/erp/hr/HrDialog';

const refused = (reason: string | null, status = 409) => async () => ({ ok: false as const, status, message: 'Somebody else has to approve it.', reason, details: null });

const brought: Element[] = [];
const original = Element.prototype.scrollIntoView;
beforeEach(() => {
    brought.length = 0;
    Element.prototype.scrollIntoView = function (this: Element) {
        brought.push(this);
    };
});
afterAll(() => {
    Element.prototype.scrollIntoView = original;
});

function open(send: HrDialogProps['send']) {
    render(
        <HrDialog id="d" title="Amend contract" submitLabel="Amend" version={3} send={send} onDone={jest.fn()} onReread={jest.fn()} onClose={jest.fn()}>
            <p>a long form</p>
        </HrDialog>,
    );
}
async function submit() {
    await act(async () => {
        fireEvent.click(document.getElementById('d-submit')!);
        await new Promise((r) => setTimeout(r, 0));
    });
}

describe('the answer to an employment dialog', () => {
    it.each<[string, string, HrDialogProps['send']]>([
        ['what is missing in the form', 'd-error', () => 'Choose a person.'],
        ['a refusal', 'd-error', refused('ERP_HR_APPROVER_PREPARED_IT')],
        ['a record changed meanwhile', 'd-stale', refused('ERP_STALE_VERSION')],
        ['no answer at all', 'd-no-answer', refused(null, 0)],
    ])('brings %s into view', async (_what, id, send) => {
        open(send);
        expect(brought).toHaveLength(0);
        await submit();
        const notice = document.getElementById(id);
        expect(notice).not.toBeNull();
        expect(brought.some((el) => el.contains(notice))).toBe(true);
    });

    it('brings it back when the same thing is still missing', async () => {
        open(() => 'Choose a person.');
        await submit();
        await submit();
        expect(brought).toHaveLength(2);
    });
});
