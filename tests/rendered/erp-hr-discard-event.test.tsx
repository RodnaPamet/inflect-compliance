/**
 * Discarding a register event (Inflect Business P22). Discarding an
 * amendment's event does not undo the amendment, so the dialog must say so.
 */
import * as React from 'react';
import { render } from '@testing-library/react';

jest.mock('next-intl', () => {
    const t = (key: string) => key;
    return { useTranslations: () => t, useLocale: () => 'en' };
});
jest.mock('next/navigation', () => ({ useRouter: () => ({ back: jest.fn(), push: jest.fn(), refresh: jest.fn() }) }));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

import { DiscardEventModal } from '@/app/t/[tenantSlug]/(app)/erp/hr/[employmentId]/EmploymentActModals';

type Event = React.ComponentProps<typeof DiscardEventModal>['event'];

it.each([
    ['HIRE', 'erp.hr.discardEvent.description'],
    ['AMENDMENT', 'erp.hr.discardEvent.amendmentDescription'],
    ['TERMINATION', 'erp.hr.discardEvent.terminationDescription'],
])('says what discarding a %s event leaves behind', (eventKind, text) => {
    const event = { id: 'e1', version: 1, eventKind, can: { cancel: true } } as unknown as Event;
    render(<DiscardEventModal event={event} onDone={jest.fn()} onReread={jest.fn()} onClose={jest.fn()} />);
    expect(document.querySelector('[role=dialog]')!.textContent).toContain(text);
});
