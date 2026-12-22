type JsonObject = Record<string, unknown>;

interface ListShape {
    base: JsonObject;
    key: string;
    items: unknown[];
}

// Find the list to trim. A top-level array is wrapped under `items`.
// For an object, the longest array field is trimmed.
const toListShape = (value: unknown): ListShape | undefined => {
    if (Array.isArray(value)) return { base: {}, key: 'items', items: value };
    if (value === null || typeof value !== 'object') return undefined;

    const entries = Object.entries(value as JsonObject).filter(([, field]) => Array.isArray(field));
    if (entries.length === 0) return undefined;

    const [key, items] = entries.reduce((longest, entry) => ((entry[1] as unknown[]).length > (longest[1] as unknown[]).length ? entry : longest));
    return { base: value as JsonObject, key, items: items as unknown[] };
};

// Largest n in [0, max] where fits(n) is true. Assumes fits turns false as n grows.
const largestFitting = (max: number, fits: (n: number) => boolean): number => {
    let low = 0;
    let high = max;
    while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (fits(middle)) {
            low = middle;
        } else {
            high = middle - 1;
        }
    }
    return low;
};

// Keeps whole list items so the JSON stays valid and under the limit.
// The result says it was truncated, so the model knows the list is partial.
const fitList = (shape: ListShape, limit: number): string | undefined => {
    const build = (take: number): string => JSON.stringify({ ...shape.base, [shape.key]: shape.items.slice(0, take), truncated: true });

    const count = largestFitting(shape.items.length, (n) => build(n).length <= limit);
    return build(count).length <= limit ? build(count) : undefined;
};

// Last resort when no list can be trimmed: a valid JSON preview of the text.
const fitPreview = (full: string, limit: number): string => {
    const build = (length: number): string => JSON.stringify({ truncated: true, preview: full.slice(0, length) });

    return build(largestFitting(full.length, (n) => build(n).length <= limit));
};

/**
 * Serialize a tool result to JSON no longer than `limit` characters.
 * Drops whole list items rather than cutting the text, so the output stays valid JSON.
 */
export function capToolResult(value: unknown, limit: number): string {
    const full = JSON.stringify(value);
    if (full.length <= limit) return full;

    const shape = toListShape(value);
    const listed = shape ? fitList(shape, limit) : undefined;
    return listed ?? fitPreview(full, limit);
}
