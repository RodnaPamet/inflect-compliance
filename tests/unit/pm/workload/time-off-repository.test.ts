/**
 * Time off's type is held apart (Islestone module A21a; Islestone's
 * `tests/unit/repositories/time-off-repository-predicates.test.ts`, same
 * licensor; its owner decision 287): only `TimeOffRepository.listDays` selects
 * it, and only when its caller says the reader may see it. The method bodies
 * are read from source, so a new read that selects the type fails here. And
 * every write pads the code to one width: no ciphertext tells one from another
 * by its length.
 */
import * as fs from 'node:fs';

import { timeOffDaySelect } from '@/app-layer/repositories/pm/TimeOffRepository';
import { TIME_OFF_TYPE_WIDTH, TIME_OFF_TYPES, padTimeOffType, unpadTimeOffType } from '@/lib/pm/workload/time-off';

import { codeOf } from '../../../helpers/source-blocks';

const SRC = codeOf(fs.readFileSync('src/app-layer/repositories/pm/TimeOffRepository.ts', 'utf8'));

describe('the time-off repository holds the type apart', () => {
    it('never selects the type in its shared select list', () => {
        expect(Object.keys(timeOffDaySelect)).toEqual(['id', 'userId', 'day', 'minutes', 'version', 'updatedByUserId']);
    });

    it('selects the type in exactly one place, behind withType', () => {
        expect(SRC.match(/offType:\s*true/g) ?? []).toHaveLength(1);
        const at = SRC.indexOf('offType: true');
        expect(SRC.lastIndexOf('if (!withType)', at)).toBeGreaterThan(SRC.lastIndexOf('static async listDays', at));
        expect(SRC.lastIndexOf('static async listDays', at)).toBeGreaterThan(-1);
    });

    it('pads every write and trims every read', () => {
        expect(SRC.match(/offType: padTimeOffType\(/g) ?? []).toHaveLength(2);
        expect(SRC).toContain('unpadTimeOffType(offType)');
    });

    it('writes by batch calls alone, which the audit extension records with no value', () => {
        expect((SRC.match(/db\.timeOff\.(\w+)/g) ?? []).filter((call) => !/\.(findMany|createMany|updateMany|deleteMany)$/.test(call))).toEqual([]);
    });
});

describe('the padding', () => {
    it('gives every code one width, VACATION exactly it, and reads each back', () => {
        expect(TIME_OFF_TYPES.map((t) => padTimeOffType(t).length)).toEqual(TIME_OFF_TYPES.map(() => TIME_OFF_TYPE_WIDTH));
        expect(TIME_OFF_TYPES.map((t) => unpadTimeOffType(padTimeOffType(t)))).toEqual([...TIME_OFF_TYPES]);
        expect('VACATION').toHaveLength(TIME_OFF_TYPE_WIDTH);
        expect(unpadTimeOffType('nonsense')).toBe('OTHER');
    });
});
