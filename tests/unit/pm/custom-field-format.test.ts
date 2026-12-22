/**
 * How a PM custom-field value reads in a list cell and a lane (Islestone
 * module A5c): option names in option order, a member's name, a checkbox's
 * word, a date in the reader's language on the day it was stored, the number
 * unchanged, and nothing for no value.
 */
import { customFieldLaneKey, customFieldText } from '@/components/pm/work-items/fields/custom-field-format';

const options = [
    { id: 'o-a', name: 'Alpha', archived: false, color: null },
    { id: 'o-b', name: 'Beta', archived: false, color: null },
];
const name = (id: string) => (id === 'u-ana' ? 'Ana Petrova' : null);

describe('customFieldText', () => {
    it('names options in option order, people by name and a checkbox by its word', () => {
        expect(customFieldText({ type: 'SELECT', options }, 'o-b', name, 'Yes')).toBe('Beta');
        expect(customFieldText({ type: 'MULTI_SELECT', options }, ['o-b', 'o-a'], name, 'Yes')).toBe('Alpha, Beta');
        expect(customFieldText({ type: 'PERSON', options: [] }, 'u-ana', name, 'Yes')).toBe('Ana Petrova');
        expect(customFieldText({ type: 'PERSON', options: [] }, 'u-gone', name, 'Yes')).toBe('');
        expect(customFieldText({ type: 'CHECKBOX', options: [] }, true, name, 'Yes')).toBe('Yes');
    });

    it('writes a date for a reader without moving its day, keeps a number as stored, and shows nothing for no value or an unknown option', () => {
        expect(customFieldText({ type: 'DATE', options: [] }, '2026-12-24', name, 'Yes')).toBe('24 Dec 2026');
        expect(customFieldText({ type: 'NUMBER', options: [] }, 3.5, name, 'Yes')).toBe('3.5');
        expect(customFieldText({ type: 'TEXT', options: [] }, undefined, name, 'Yes')).toBe('');
        expect(customFieldText({ type: 'SELECT', options }, 'o-gone', name, 'Yes')).toBe('');
    });

    it("puts a multi-select in its first option's lane, in option order", () => {
        expect(customFieldLaneKey({ type: 'MULTI_SELECT', options }, ['o-b', 'o-a'])).toBe('o-a');
        expect(customFieldLaneKey({ type: 'SELECT', options }, undefined)).toBe('');
    });
});
