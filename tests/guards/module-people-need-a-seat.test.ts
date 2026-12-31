/**
 * CRM and ERP give no work to somebody without a seat (#6939).
 *
 * Where an organization buys a module by the seat, the module gate refuses everybody
 * else. A place that chooses a person by membership and keys alone still names them: the
 * owner of a deal, the approver of a payment, who answers for a filing. So every CRM and
 * ERP source that reads memberships asks for a seat as well
 * (`src/lib/server/module-seat-people.ts`), or stands below with the reason it need not.
 *
 * What each place then does: the integration suites, by `tests/helpers/module-seats.ts`.
 */
import * as fs from 'node:fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const READS_MEMBERS = /\btenantMembership\s*\.\s*(?:find|count|groupBy|aggregate)/;
const ASKS_FOR_A_SEAT = /\b(?:assertSeatsInTx|seatedOf)\(/;

/** Read memberships and give nobody work in the module. */
const NEEDS_NO_SEAT: Readonly<Record<string, string>> = {
    'src/app-layer/usecases/erp/cash-boxes.ts': 'who keeps a cash box holds the money, and is barred from counting and approving it here',
    'src/app-layer/usecases/erp/hr/employments.ts': 'links an employment to the account of the employee, whatever modules they use',
    'src/app-layer/usecases/erp/hr/own.ts': 'finds the address of the person who asks',
    'src/app-layer/usecases/erp/hr/records.ts': 'reads names',
    'src/app-layer/usecases/erp/owner-export.ts': 'names the people of the records an Owner takes away',
};

const readers = repoFiles({ under: 'src/app-layer', extensions: ['.ts'] })
    .map(repoRelative)
    .filter((f) => /\/(?:crm|erp)\//.test(f))
    .map((file) => ({ file, code: codeOf(fs.readFileSync(file, 'utf8')) }))
    .filter(({ code }) => READS_MEMBERS.test(code));

it('finds the places that read memberships', () => {
    expect(readers.length).toBeGreaterThanOrEqual(20);
});

it('asks for a seat wherever it chooses a person', () => {
    const silent = readers.filter(({ file, code }) => !ASKS_FOR_A_SEAT.test(code) && !(file in NEEDS_NO_SEAT)).map(({ file }) => file);
    expect(silent).toEqual([]);
});

it('keeps no reason for a place that is gone, or that asks', () => {
    const reading = new Map(readers.map(({ file, code }) => [file, code]));
    const stale = Object.keys(NEEDS_NO_SEAT).filter((file) => !reading.has(file) || ASKS_FOR_A_SEAT.test(reading.get(file) as string));
    expect(stale).toEqual([]);
});
