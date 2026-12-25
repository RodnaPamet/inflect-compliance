/**
 * Every line this process would write to its log while it listens, at every
 * level. Read where the lines leave, at Pino's own stream and not at `logger`: a
 * line of a child logger, or one a library writes through the same instance, is
 * caught too, after redaction. The lines are kept here and not printed.
 */
import pino from 'pino';

import { pinoInstance } from '@/lib/observability/logger';

export class LogLines {
    readonly lines: string[] = [];
    private readonly level = pinoInstance.level;
    private spy: jest.SpyInstance | null = null;

    listen(): void {
        const stream = (pinoInstance as unknown as Record<symbol, { write(line: string): unknown }>)[pino.symbols.streamSym]!;
        this.spy = jest.spyOn(stream, 'write').mockImplementation((line) => this.lines.push(line));
        // Tests run quieter than a deployment, which may be set to any level.
        pinoInstance.level = 'trace';
    }
    stop(): void {
        pinoInstance.level = this.level;
        this.spy?.mockRestore();
    }
}
