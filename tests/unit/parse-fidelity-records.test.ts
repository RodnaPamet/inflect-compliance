/**
 * Every committed parse-fidelity record (document parsing Phase 3.2,
 * `evals/parse/records/`) is re-read on every pull request: it passes the
 * record check (strict schema, no stored figure, counts that agree with
 * themselves), every figure is recomputed from its counts, and its file name
 * is the one its own content gives (`parseRecordFileName`). A record is
 * committed only through a reviewed pull request from the nightly's artifact,
 * never written by the job (G11).
 */
import * as fs from 'fs';
import * as path from 'path';

import { checkParseFidelityRecord, parseRecordFileName, PARSE_RECORDS_DIR } from '@/lib/ai/evals/parse-record';

const DIR = path.resolve(__dirname, '../..', PARSE_RECORDS_DIR);
const files = fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((f) => f !== '.gitkeep' && f !== 'README.md') : [];

describe('committed parse-fidelity records', () => {
    it('are JSON files only', () => {
        expect(files.filter((f) => !f.endsWith('.json'))).toEqual([]);
    });

    for (const file of files.filter((f) => f.endsWith('.json'))) {
        it(`${file} passes the check and is named by its content`, () => {
            const check = checkParseFidelityRecord(JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8')));
            if (!check.ok) throw new Error(`${file}: ${check.reason}: ${check.detail}`);
            expect(parseRecordFileName(check.record)).toBe(file);
        });
    }
});
