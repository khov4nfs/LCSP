const LINE_BOUNDARY_CODES: ReadonlySet<number> = new Set([
  0x0a, // \n
  0x0b, // \v
  0x0c, // \f
  0x1c,
  0x1d,
  0x1e,
  0x85,
  0x2028,
  0x2029,
]);
const CARRIAGE_RETURN = 0x0d;
const LINE_FEED = 0x0a;

/**
 * Business purpose: Reproduce the exact line numbering the Python agents used when they hashed an evidence excerpt, so the server can re-locate the same excerpt in a newer commit and prove it unchanged.
 * Business rules:
 * - Mirrors Python `str.splitlines()` without `keepends`: boundaries are LF, CR, CRLF, VT, FF, the file, group and record separators (U+001C to U+001E), NEL (U+0085), U+2028 and U+2029.
 * - A final boundary does not create a trailing empty element and the empty string yields no lines.
 * - Any divergence would silently shift excerpt hashes, so this function must not be improved or simplified.
 * Execution flow:
 * 1. Walk the text once, tracking the start of the current line.
 * 2. On a boundary character, emit the slice before it; a CR directly followed by LF consumes both as one boundary.
 * 3. After the walk, emit the remaining text only when it is non-empty.
 * Failure cases:
 * - None: every string is accepted and returns an array.
 * Side effects:
 * - Pure function: no persistence, I/O or mutation of the input.
 */
export function pythonSplitlines(text: string): string[] {
  const lines: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === CARRIAGE_RETURN) {
      lines.push(text.slice(start, index));
      if (text.charCodeAt(index + 1) === LINE_FEED) index += 1;
      start = index + 1;
    } else if (LINE_BOUNDARY_CODES.has(code)) {
      lines.push(text.slice(start, index));
      start = index + 1;
    }
  }
  if (start < text.length) lines.push(text.slice(start));
  return lines;
}
