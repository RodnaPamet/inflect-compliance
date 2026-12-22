/**
 * The GitHub Actions files of this repository, parsed.
 *
 * The population comes from `repoRelativeFiles()`, so a second checkout under
 * a worktree directory is never read as part of the repository.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import * as yaml from 'js-yaml';

import { REPO_ROOT, repoRelativeFiles } from './repo-files';

/** `write-all` and `read-all` are strings; every other form is a scope map. */
export type Permissions = string | Record<string, string>;

export interface WorkflowStep {
    name?: string;
    id?: string;
    uses?: string;
    run?: string;
    if?: unknown;
    with?: Record<string, unknown>;
    env?: Record<string, unknown>;
}

export interface WorkflowJob {
    if?: unknown;
    needs?: string | string[];
    uses?: string;
    permissions?: Permissions;
    outputs?: Record<string, string>;
    env?: Record<string, unknown>;
    steps?: WorkflowStep[];
}

export interface Workflow {
    on?: unknown;
    permissions?: Permissions;
    env?: Record<string, unknown>;
    jobs?: Record<string, WorkflowJob>;
}

export interface WorkflowFile {
    /** Repo-relative path. */
    file: string;
    /** The basename, for short failure messages. */
    name: string;
    workflow: Workflow;
}

export interface CompositeAction {
    /** Repo-relative path of the `action.yml`. */
    file: string;
    /** How a workflow names it: `./.github/actions/<dir>`. */
    reference: string;
    steps: WorkflowStep[];
}

function read(rel: string): unknown {
    return yaml.load(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'));
}

/** Every workflow file, parsed. */
export function workflowFiles(): WorkflowFile[] {
    return repoRelativeFiles()
        .filter((rel) => rel.startsWith('.github/workflows/') && /\.ya?ml$/.test(rel))
        .map((rel) => ({ file: rel, name: path.basename(rel), workflow: read(rel) as Workflow }));
}

/** Every composite action this repository defines, parsed. */
export function compositeActions(): CompositeAction[] {
    return repoRelativeFiles()
        .filter((rel) => rel.startsWith('.github/actions/') && /\/action\.ya?ml$/.test(rel))
        .map((rel) => {
            const action = read(rel) as { runs?: { steps?: WorkflowStep[] } };
            return {
                file: rel,
                reference: `./${path.dirname(rel)}`,
                steps: action.runs?.steps ?? [],
            };
        });
}

export function stepLabel(step: WorkflowStep, index: number): string {
    return `step ${index} ("${step.name ?? step.uses ?? 'unnamed'}")`;
}
