/**
 * Describes an error for a log line: its class name, plus its code when it has one (for example `Error(ECONNREFUSED)`).
 * The message is left out on purpose, because a message can quote user input.
 */
export function describeError(error: unknown): string {
    if (!(error instanceof Error)) {
        return 'unknown error';
    }

    const { code } = error as { code?: unknown };
    return typeof code === 'string' || typeof code === 'number' ? `${error.name}(${code})` : error.name;
}
