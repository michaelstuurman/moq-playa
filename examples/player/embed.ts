/**
 * The page inside another page's frame: `?embed=1` leaves only the picture
 * with its own controls. The header (brand, Settings) and the log below the
 * picture are not shown; the log is still written, and `?pagelog=1` beside
 * `embed=1` shows it again for a diagnosis. The embedding page can also show
 * and hide the log while the page plays, with a message (`pagelogMessage`):
 * a button there needs no reload here. Without `embed` the page is as it
 * always was, and `pagelog` means nothing.
 *
 * No `window` access: the page passes `location.search` and puts the classes
 * on its body, where the style sheet of index.html reads them.
 */
export function embedClasses(search: string): string[] {
    const query = new URLSearchParams(search);
    if (query.get('embed') !== '1') return [];
    return query.get('pagelog') === '1' ? ['embed', 'pagelog'] : ['embed'];
}

/**
 * What a `message` event asks of the log: true to show it, false to hide it,
 * undefined when the message is not this one. Only the embedding page itself
 * is heard, and only when it is of our own origin: `{ playa: 'pagelog', show }`
 * with a boolean. Anything else, from anyone else, is left alone.
 */
export function pagelogMessage(
    event: { origin: string; source: unknown; data: unknown },
    ownOrigin: string,
    parent: unknown,
): boolean | undefined {
    if (event.origin !== ownOrigin || parent === null || parent === undefined || event.source !== parent) return undefined;
    const data = event.data as { playa?: unknown; show?: unknown } | null;
    if (typeof data !== 'object' || data === null || data.playa !== 'pagelog' || typeof data.show !== 'boolean') return undefined;
    return data.show;
}
