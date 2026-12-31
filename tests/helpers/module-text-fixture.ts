/**
 * The modules' texts as if a model had passed them (Islestone module 6.6b), in
 * one directory of the test's own that stands in for each module's
 * (`MODEL_TEXT_DIRECTORIES`, `src/lib/modules/model-texts.ts`).
 *
 * The committed sets are copied, and a record carries the answers written by hand
 * in `tests/fixtures/module-text-evaluation-answers.json`: the real gate counts
 * them as it would a model's. No model gave them, and nothing here is a record.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { EVALUATION_RECORD_FILE } from '@/lib/agentic/flue/skills/mount-gate';
import { toolRunnerModelFor } from '@/lib/agentic/tool-runner/client';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { MODEL_TEXT_DIRECTORIES, modelTextDirectory, MODEL_TEXT_SET_FILE } from '@/lib/modules/model-texts';

import fixture from '../fixtures/module-text-evaluation-answers.json';

export const TEXT_ANSWERS = fixture.answers as Readonly<Record<string, Readonly<Record<string, { readonly right: string; readonly wrong: string }>>>>;

/** A record's answers for one text: the right ones, or the likely wrong ones. */
export const textAnswers = (name: string, side: 'right' | 'wrong' = 'right') => Object.entries(TEXT_ANSWERS[name]!).map(([caseId, a]) => ({ caseId, answer: a[side] }));

const directories = MODEL_TEXT_DIRECTORIES as Partial<Record<GrantedModuleId, string>>;

/** Stand a copy of every set, with no record, in for the modules' directories, until `restore`. */
export function moduleTextDirectory() {
    const shipped = { ...directories };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'module-texts-'));
    for (const name of Object.keys(TEXT_ANSWERS)) {
        fs.mkdirSync(path.join(dir, name));
        fs.copyFileSync(path.join(modelTextDirectory(name)!, MODEL_TEXT_SET_FILE), path.join(dir, name, MODEL_TEXT_SET_FILE));
    }
    for (const owner of Object.keys(shipped) as GrantedModuleId[]) directories[owner] = dir;
    return {
        dir,
        /** The committed set with these answers for its record. */
        record(name: string, answers = textAnswers(name), revision = toolRunnerModelFor('balanced')): void {
            const set = JSON.parse(fs.readFileSync(path.join(dir, name, MODEL_TEXT_SET_FILE), 'utf8')) as unknown;
            const made = { set, model: { provider: 'anthropic', revision }, ranAt: '2026-12-26T12:00:00.000Z', answers };
            fs.writeFileSync(path.join(dir, name, EVALUATION_RECORD_FILE), JSON.stringify(made));
        },
        restore(): void {
            Object.assign(directories, shipped);
            fs.rmSync(dir, { recursive: true, force: true });
        },
    };
}
