/**
 * Agent code execution, Step 5: what a code run's file IS, and how a
 * `run_code` step reads back for the run page.
 */
import {
    inlineImageType,
    mimeTypeOfName,
    namesInlineImage,
} from '@/lib/agentic/code-execution/code-file-kind';
import {
    CODE_STEP_OUTPUT_KEY,
    codeStepOf,
    codeStepOutputOf,
    filesOfCodeStep,
    type RunCodeFileSummary,
} from '@/lib/agentic/code-execution/code-step-view';
import { readProposedEvidence } from '@/lib/agentic/code-execution/proposed-evidence';

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]);
const GIF = new TextEncoder().encode('GIF89a....');
const WEBP = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

describe('a code file is shown inline only as a verified raster image', () => {
    it.each([
        ['chart.png', PNG, 'image/png'],
        ['photo.JPG', JPEG, 'image/jpeg'],
        ['anim.gif', GIF, 'image/gif'],
        ['pic.webp', WEBP, 'image/webp'],
    ] as const)('%s with its own signature is inline', (name, bytes, type) => {
        expect(inlineImageType(name, bytes)).toBe(type);
        expect(namesInlineImage(name)).toBe(true);
    });

    it('a name that claims an image but carries other bytes is not inline', () => {
        expect(inlineImageType('chart.png', SVG)).toBeNull();
        expect(inlineImageType('chart.png', JPEG)).toBeNull();
        expect(inlineImageType('chart.png', new Uint8Array(0))).toBeNull();
    });

    it('SVG is never inline, whatever its bytes', () => {
        expect(mimeTypeOfName('chart.svg')).toBe('image/svg+xml');
        expect(namesInlineImage('chart.svg')).toBe(false);
        expect(inlineImageType('chart.svg', SVG)).toBeNull();
    });

    it('the type comes from a fixed table, anything else is octet-stream', () => {
        expect(mimeTypeOfName('data.csv')).toBe('text/csv');
        expect(mimeTypeOfName('out.html')).toBe('application/octet-stream');
        expect(mimeTypeOfName('noext')).toBe('application/octet-stream');
        expect(mimeTypeOfName('.png')).toBe('application/octet-stream');
        expect(mimeTypeOfName('trailing.')).toBe('application/octet-stream');
    });
});

const RESULT = {
    exitCode: 0,
    signal: null,
    stdout: 'total 42\n',
    stdoutTruncated: false,
    stderr: '',
    stderrTruncated: false,
    runnerRefused: false,
    files: [{ artefactId: 'a1', name: 'chart.png', size: 10, sha256: 'f'.repeat(64) }],
    filesTruncated: false,
    filesRefused: [{ reason: 'NAME' }],
    // A field the step does not record.
    sandboxLifetimeRemainingMs: 1234,
};

describe('a run_code step reads back as program, output and files', () => {
    const input = JSON.stringify({ language: 'python', code: 'print(42)', inputs: [{ name: 'risks', toolUseId: 't1' }] });

    it('records only the fields the page shows', () => {
        const out = codeStepOutputOf(RESULT);
        expect(out).toEqual({
            exitCode: 0,
            signal: null,
            stdout: 'total 42\n',
            stdoutTruncated: false,
            stderr: '',
            stderrTruncated: false,
            runnerRefused: false,
            files: RESULT.files,
            filesTruncated: false,
            filesRefusedCount: 1,
        });
        expect(out).not.toHaveProperty('sandboxLifetimeRemainingMs');
    });

    it('parses what the engine records', () => {
        const output = JSON.stringify({ [CODE_STEP_OUTPUT_KEY]: codeStepOutputOf(RESULT) });
        const view = codeStepOf(input, output);
        expect(view.language).toBe('python');
        expect(view.code).toBe('print(42)');
        expect(view.inputs).toEqual([{ name: 'risks', toolUseId: 't1' }]);
        expect(view.output?.stdout).toBe('total 42\n');
        expect(view.output?.files).toHaveLength(1);
    });

    it('an unreadable payload is null, never a guess', () => {
        expect(codeStepOf('not json', '{')).toEqual({ language: null, code: null, inputs: [], output: null });
        expect(codeStepOf(input, null).output).toBeNull();
        expect(codeStepOf(input, JSON.stringify({ codeResult: { exitCode: 'zero' } })).output).toBeNull();
        expect(
            codeStepOf(input, JSON.stringify({ codeResult: { ...codeStepOutputOf(RESULT), files: [{ name: 'x' }] } })).output,
        ).toBeNull();
    });

    it("a step's files are the ones its output names, or those stored at it before Step 5", () => {
        const run: RunCodeFileSummary[] = [
            { artefactId: 'a1', stepSeq: 3, name: 'chart.png', size: 10, sha256: 'f'.repeat(64), display: 'IMAGE' },
            { artefactId: 'a2', stepSeq: 5, name: 'data.csv', size: 4, sha256: 'e'.repeat(64), display: 'DOWNLOAD' },
        ];
        // Step 7 recorded output naming a1, held from an earlier call.
        expect(filesOfCodeStep(7, codeStepOutputOf(RESULT), run).map((f) => f.artefactId)).toEqual(['a1']);
        // Step 5 has no recorded output: the files stored at it.
        expect(filesOfCodeStep(5, null, run).map((f) => f.artefactId)).toEqual(['a2']);
        // A file the run list does not hold is still shown from the output.
        expect(filesOfCodeStep(7, codeStepOutputOf(RESULT), [])[0]).toMatchObject({ artefactId: 'a1', display: 'IMAGE' });
    });
});

describe('an EVIDENCE payload reads strictly', () => {
    const ok = {
        runId: 'r1',
        artefactId: 'a1',
        fileName: 'chart.png',
        byteSize: 10,
        sha256: 'f'.repeat(64),
        title: 'Q3 chart',
        description: null,
        controlIds: [],
    };
    it('reads a well-formed payload', () => {
        expect(readProposedEvidence(JSON.stringify(ok))).toEqual(ok);
    });
    it('refuses an extra member, a bad hash, and junk', () => {
        expect(readProposedEvidence(JSON.stringify({ ...ok, content: 'bytes' }))).toBeNull();
        expect(readProposedEvidence(JSON.stringify({ ...ok, sha256: 'xyz' }))).toBeNull();
        expect(readProposedEvidence('nope')).toBeNull();
    });
});
