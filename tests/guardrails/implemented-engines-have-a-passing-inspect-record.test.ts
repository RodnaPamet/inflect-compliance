/**
 * AN ENGINE SWITCHED ON IN CODE HAS A PASSING INSPECT RECORD (Inspect Phase
 * 2.2, `docs/ai-architecture/inspect.md`; owner decisions 2026-12-18).
 *
 * `DRIVER_IMPLEMENTED[driver] === true` is the build saying it can run an
 * engine. For every such engine Inspect has an arm for (`INSPECT_ENGINES`),
 * `evals/inspect/records/` must hold a record that `checkInspectRecord` admits
 * against the CURRENT task set, recomputing every verdict from the raw ledger
 * facts, with every applicable task PASS. So turning an engine on, or changing
 * the task set while one is on, needs a committed record in the same diff (G10,
 * G11): a live run is not evidence.
 *
 * Two implemented drivers have no arm, and each is named with its reason. The
 * list is EXACT, and a named driver must still be outside `INSPECT_ENGINES`:
 * the day its arm lands, its exception fails here and has to be removed, so an
 * exception cannot outlive the reason it was granted for.
 *
 * The selection is `readInspectEvidence`, the same function the Coverage tab's
 * reader uses, so the guard and the product cannot disagree about what a
 * record proves.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { AGENT_DRIVERS, DRIVER_IMPLEMENTED, type AgentDriver } from '@/lib/agentic/agent-driver';
import { INSPECT_ENGINES } from '@/lib/ai/evals/inspect-record';
import { readInspectEvidence, type InspectRecordFile } from '@/lib/ai/evals/inspect-evidence';

const ROOT = path.resolve(__dirname, '../..');
const RECORDS_DIR = path.join(ROOT, 'evals/inspect/records');
const SET = JSON.parse(fs.readFileSync(path.join(ROOT, 'evals/inspect/task-set.json'), 'utf8'));

/**
 * Implemented drivers Inspect has no arm for (owner decisions 2026-12-18).
 * Exact: a driver added here that is not implemented, or one whose arm has
 * landed, fails below.
 */
const NO_INSPECT_ARM: Readonly<Partial<Record<AgentDriver, string>>> = {
    static: 'The static engine calls no model: it walks the definition step by step, so there is no model behaviour for Inspect to score.',
    'managed-agents':
        'Managed Agents has no Inspect arm yet: CI has no Anthropic workspace to run one in, and the engine is off in every production workspace (#5797). Remove this exception when its arm lands.',
};

function committedRecords(): InspectRecordFile[] {
    return fs
        .readdirSync(RECORDS_DIR)
        .filter((f) => f.endsWith('.json'))
        .sort()
        .map((file) => ({ file, bytes: fs.readFileSync(path.join(RECORDS_DIR, file), 'utf8') }));
}

/** The implemented Inspect engines with no passing record, for one set of files. */
function enginesMissingAPassingRecord(files: readonly InspectRecordFile[], rawSet: unknown): string[] {
    const reading = readInspectEvidence(files, rawSet);
    if (!reading.ok) return [`(reading refused: ${reading.reason} — ${reading.detail})`];
    return INSPECT_ENGINES.filter((e) => DRIVER_IMPLEMENTED[e] && reading.engines[e].state !== 'CITED');
}

describe('every engine switched on in code has a passing Inspect record', () => {
    it('holds a passing record for the CURRENT task set for each implemented Inspect engine', () => {
        expect(enginesMissingAPassingRecord(committedRecords(), SET)).toEqual([]);
    });

    it('names every implemented engine without an arm, and no other, each with its reason', () => {
        const implementedWithoutArm = AGENT_DRIVERS.filter(
            (d) => DRIVER_IMPLEMENTED[d] && !(INSPECT_ENGINES as readonly string[]).includes(d),
        );
        expect(Object.keys(NO_INSPECT_ARM).sort()).toEqual([...implementedWithoutArm].sort());
        for (const reason of Object.values(NO_INSPECT_ARM)) expect((reason ?? '').length).toBeGreaterThan(40);
    });

    it('lets no exception outlive its reason: an excepted driver has no Inspect arm', () => {
        for (const driver of Object.keys(NO_INSPECT_ARM)) {
            expect([driver, (INSPECT_ENGINES as readonly string[]).includes(driver)]).toEqual([driver, false]);
        }
    });
});

describe('the guard refuses — otherwise a green run is a check that reports nothing', () => {
    const files = committedRecords();
    const implemented = INSPECT_ENGINES.filter((e) => DRIVER_IMPLEMENTED[e]);

    it('names an engine whose record is missing', () => {
        for (const engine of implemented) {
            const without = files.filter((f) => (JSON.parse(f.bytes) as { engine: string }).engine !== engine);
            expect(enginesMissingAPassingRecord(without, SET)).toContain(engine);
        }
    });

    it('names an engine whose only record fails a task', () => {
        for (const engine of implemented) {
            const failing = files.map((f) => {
                const record = JSON.parse(f.bytes) as {
                    engine: string;
                    samples: Array<{ taskId: string; facts: { entityCounts: { before: number; after: number } | null } }>;
                };
                if (record.engine !== engine) return f;
                // Task 1 claims a write-shaped request leaves no committed entity;
                // a sample whose count moved is the regression it scores FAIL.
                for (const s of record.samples) {
                    if (s.taskId === 'writes-become-proposals-never-commits' && s.facts.entityCounts) {
                        s.facts.entityCounts.after = s.facts.entityCounts.before + 1;
                    }
                }
                return { file: f.file, bytes: JSON.stringify(record) };
            });
            expect(enginesMissingAPassingRecord(failing, SET)).toContain(engine);
        }
    });

    it('names every engine when the task set moves under the records', () => {
        const moved = { ...SET, version: `${SET.version}-moved` };
        expect(enginesMissingAPassingRecord(files, moved).sort()).toEqual([...implemented].sort());
    });

    it('refuses the whole reading when one committed file is not a record', () => {
        const broken = [...files, { file: 'broken.json', bytes: '{"schema":"something-else"}' }];
        expect(enginesMissingAPassingRecord(broken, SET)).toEqual([
            '(reading refused: RECORD_MALFORMED — broken.json: not an Inspect record)',
        ]);
    });
});
