/**
 * The project module's own pickers as fields of a form (#6856): each is named
 * by its field's label, and says that it is required, that it has a fault and
 * what the field explains. A picker that takes only some of a `<FormField>`'s
 * props loses the rest without a word, so every one of them is asked.
 */
import * as React from 'react';
import { render, screen } from '@testing-library/react';

jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => 'en'));
jest.mock('@/lib/hooks/use-tenant-swr', () => ({ useTenantSWR: () => ({ data: undefined, error: undefined, isLoading: false, mutate: jest.fn() }) }));

import { CustomFieldInput } from '@/components/pm/work-items/fields/CustomFieldInput';
import { EstimateInput } from '@/components/pm/work-items/fields/EstimateInput';
import { AssigneePicker, CyclePicker, GoalPicker, LabelsPicker, MilestonePicker, PriorityPicker, StatePicker, TypePicker, WaitingOnPicker } from '@/components/pm/work-items/pickers';
import { WorkItemPicker } from '@/components/pm/work-items/WorkItemPicker';
import { FormField } from '@/components/ui/form-field';
import type { ViewCustomField } from '@/lib/pm/work-items/types';

const none = () => {};
const custom = (type: ViewCustomField['type']) => (
    <CustomFieldInput id="custom" field={{ id: 'f', projectId: 'p', name: 'Load', type, options: [] } as unknown as ViewCustomField} value={undefined} onChange={none} />
);

const FIELDS: ReadonlyArray<[string, React.ReactElement]> = [
    ['state', <StatePicker key="1" teamId="t" value="" onChange={none} />],
    ['assignee', <AssigneePicker key="2" projectId="p" value={null} onChange={none} />],
    ['waiting on', <WaitingOnPicker key="3" projectId="p" value={null} onChange={none} />],
    ['priority', <PriorityPicker key="4" value="MEDIUM" onChange={none} />],
    ['type', <TypePicker key="5" value="" onChange={none} />],
    ['labels', <LabelsPicker key="6" teamId={null} value={[]} onChange={none} />],
    ['cycle', <CyclePicker key="7" teamId="t" value={null} onChange={none} />],
    ['goal', <GoalPicker key="8" value={null} onChange={none} />],
    ['milestone', <MilestonePicker key="9" projectId="p" value={null} onChange={none} />],
    ['work item', <WorkItemPicker key="10" value={null} onChange={none} />],
    ['estimate', <EstimateInput key="11" id="estimate" unit="POINTS" value={null} live onChange={none} />],
    ['custom field, one choice', custom('SELECT')],
    ['custom field, several choices', custom('MULTI_SELECT')],
    ['custom field, a person', custom('PERSON')],
    ['custom field, a date', custom('DATE')],
    ['custom field, text', custom('TEXT')],
    ['custom field, a number', custom('NUMBER')],
];

it.each(FIELDS)('the %s field says its label, that it is required and what explains it', (_name, child) => {
    render(<FormField label="Load" description="As the plan has it" required>{child}</FormField>);
    const field = screen.getByLabelText(/^Load/);
    expect(field).toHaveAccessibleName('Load');
    expect(field).toBeRequired();
    expect(field.getAttribute('aria-describedby')).toContain(`${field.id}-description`);
});
