// ponytail: Prisma ids are cuids (25 chars, starts with "c"). The prompt asks the model not to show them; this strips any that slip through.
const INTERNAL_ID_PATTERN = /[ \t]*\(?(?:\b[Ii][Dd][Ss]?[ \t]*[:=#]?[ \t]*)?\bc[a-z0-9]{24}\b(?:[ \t]*\))?/g;

/** Removes internal ids from model text, then trims it. */
export function sanitizeReplyText(text: string): string {
    return text.replace(INTERNAL_ID_PATTERN, '').trim();
}
