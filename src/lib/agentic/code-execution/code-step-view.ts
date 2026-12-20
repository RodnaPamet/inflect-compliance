/**
 * A `run_code` step as the run page shows it (agent code execution, Step 5,
 * `docs/agent-code-execution-design.md`, "Step 5 — The run page").
 *
 * The Tool Runner records a tool call's ARGUMENTS on its step and, for every
 * other tool, never its result. `run_code` is the one exception: its step's
 * `outputJson` carries `{ codeResult }`, the result the guard let through to
 * the model (exit code, stdout, stderr, the files' names and hashes), so the
 * run page can show what the program printed. `WorkflowStep.outputJson` is
 * encrypted at rest (Epic B), and stdout and stderr are already capped at
 * 64 KiB each by the call.
 *
 * Pure and client-safe: no server import, so the run page's client component
 * and a rendered test can read it. A payload that does not parse reads as
 * `null`, never as a guess.
 *
 * @module lib/agentic/code-execution/code-step-view
 */

import { namesInlineImage } from './code-file-kind';

/** The tool's name, copied so a client module need not load the arm. */
export const RUN_CODE_STEP_TOOL = 'run_code';

/** The key the engine records the result under in the step's output. */
export const CODE_STEP_OUTPUT_KEY = 'codeResult';

/** One file the call read back, as the step records it. */
export interface CodeStepFile {
    readonly artefactId: string;
    readonly name: string;
    readonly size: number;
    readonly sha256: string;
}

/** What a `run_code` step records as its output. */
export interface CodeStepOutput {
    readonly exitCode: number | null;
    readonly signal: string | null;
    readonly stdout: string;
    readonly stdoutTruncated: boolean;
    readonly stderr: string;
    readonly stderrTruncated: boolean;
    /** The runner refused the program before running it (exit 125). */
    readonly runnerRefused: boolean;
    readonly files: readonly CodeStepFile[];
    /** The read-back stopped at a limit, so `/work/out` held more than this. */
    readonly filesTruncated: boolean;
    /** How many files the read-back refused (a bad name, a link). */
    readonly filesRefusedCount: number;
}

/** The arm's result, structurally: what `codeStepOutputOf` reads. */
interface RunCodeResultShape {
    readonly exitCode: number | null;
    readonly signal: string | null;
    readonly stdout: string;
    readonly stdoutTruncated: boolean;
    readonly stderr: string;
    readonly stderrTruncated: boolean;
    readonly runnerRefused: boolean;
    readonly files: ReadonlyArray<CodeStepFile>;
    readonly filesTruncated: boolean;
    readonly filesRefused: ReadonlyArray<unknown>;
}

/** The step's record of one call's result: the fields the page shows, nothing else. */
export function codeStepOutputOf(r: RunCodeResultShape): CodeStepOutput {
    return {
        exitCode: r.exitCode,
        signal: r.signal,
        stdout: r.stdout,
        stdoutTruncated: r.stdoutTruncated,
        stderr: r.stderr,
        stderrTruncated: r.stderrTruncated,
        runnerRefused: r.runnerRefused,
        files: r.files.map(({ artefactId, name, size, sha256 }) => ({ artefactId, name, size, sha256 })),
        filesTruncated: r.filesTruncated,
        filesRefusedCount: r.filesRefused.length,
    };
}

/** One input reference the program named. */
export interface CodeStepInput {
    readonly name: string;
    readonly toolUseId: string;
}

/** A `run_code` step, read from its two payloads. */
export interface CodeStepView {
    /** The language, or null when the input did not parse. */
    readonly language: string | null;
    /** The program text, or null when the input did not parse. */
    readonly code: string | null;
    readonly inputs: readonly CodeStepInput[];
    /** The recorded result, or null: a failed call, or a step recorded before Step 5. */
    readonly output: CodeStepOutput | null;
}

function parseObject(json: string | null): Record<string, unknown> | null {
    if (json === null) return null;
    try {
        const v: unknown = JSON.parse(json);
        return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
    } catch {
        return null;
    }
}

const isStr = (v: unknown): v is string => typeof v === 'string';
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const isIntOrNull = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isInteger(v));

function parseFile(v: unknown): CodeStepFile | null {
    if (v === null || typeof v !== 'object') return null;
    const f = v as Record<string, unknown>;
    if (!isStr(f.artefactId) || !isStr(f.name) || !isStr(f.sha256)) return null;
    if (typeof f.size !== 'number' || !Number.isInteger(f.size) || f.size < 0) return null;
    return { artefactId: f.artefactId, name: f.name, size: f.size, sha256: f.sha256 };
}

function parseOutput(v: unknown): CodeStepOutput | null {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
    const o = v as Record<string, unknown>;
    if (!isIntOrNull(o.exitCode) || !(o.signal === null || isStr(o.signal))) return null;
    if (!isStr(o.stdout) || !isBool(o.stdoutTruncated) || !isStr(o.stderr) || !isBool(o.stderrTruncated)) return null;
    if (!isBool(o.runnerRefused) || !isBool(o.filesTruncated) || !Array.isArray(o.files)) return null;
    const files: CodeStepFile[] = [];
    for (const raw of o.files) {
        const f = parseFile(raw);
        if (f === null) return null;
        files.push(f);
    }
    const refused = typeof o.filesRefusedCount === 'number' && o.filesRefusedCount >= 0 ? o.filesRefusedCount : 0;
    return {
        exitCode: o.exitCode,
        signal: o.signal,
        stdout: o.stdout,
        stdoutTruncated: o.stdoutTruncated,
        stderr: o.stderr,
        stderrTruncated: o.stderrTruncated,
        runnerRefused: o.runnerRefused,
        files,
        filesTruncated: o.filesTruncated,
        filesRefusedCount: refused,
    };
}

/**
 * Read a `run_code` step. Each part that does not parse is null (or empty for
 * the inputs); the page says so rather than showing a guess.
 */
export function codeStepOf(inputJson: string | null, outputJson: string | null): CodeStepView {
    const input = parseObject(inputJson);
    const output = parseObject(outputJson);
    const inputs: CodeStepInput[] = [];
    if (input && Array.isArray(input.inputs)) {
        for (const raw of input.inputs) {
            if (raw && typeof raw === 'object') {
                const r = raw as Record<string, unknown>;
                if (isStr(r.name) && isStr(r.toolUseId)) inputs.push({ name: r.name, toolUseId: r.toolUseId });
            }
        }
    }
    return {
        language: input && isStr(input.language) ? input.language : null,
        code: input && isStr(input.code) ? input.code : null,
        inputs,
        output: output ? parseOutput(output[CODE_STEP_OUTPUT_KEY]) : null,
    };
}

/** One file of a run, as the run page lists it. No bytes. */
export interface RunCodeFileSummary {
    readonly artefactId: string;
    /** The `run_code` step that read it back, or null for a call that named none. */
    readonly stepSeq: number | null;
    readonly name: string;
    readonly size: number;
    readonly sha256: string;
    /**
     * `IMAGE` when the name claims a PNG, JPEG, GIF or WebP; the file route
     * checks the bytes before serving it inline, and serves it as a download
     * otherwise.
     */
    readonly display: 'IMAGE' | 'DOWNLOAD';
}

/**
 * The files to show under one `run_code` step: the ones its recorded output
 * names (a file the run already held, from an earlier call, included), or,
 * for a step recorded before Step 5, the ones stored at that step.
 */
export function filesOfCodeStep(
    seq: number,
    output: CodeStepOutput | null,
    runFiles: readonly RunCodeFileSummary[],
): RunCodeFileSummary[] {
    if (output) {
        const byId = new Map(runFiles.map((f) => [f.artefactId, f]));
        return output.files.map(
            (f) =>
                byId.get(f.artefactId) ?? {
                    artefactId: f.artefactId,
                    stepSeq: seq,
                    name: f.name,
                    size: f.size,
                    sha256: f.sha256,
                    display: namesInlineImage(f.name) ? 'IMAGE' : 'DOWNLOAD',
                },
        );
    }
    return runFiles.filter((f) => f.stepSeq === seq);
}
