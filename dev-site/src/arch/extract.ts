// Finds the whole of a declaration in a formatted source file, with the comments above it.

export type Span = {
  /** Line numbers from 1, both included. */
  start: number;
  end: number;
};

// Comments (`//`, `/*`, `--`), and attributes: `#[..]` in Rust, `@..` in Swift and Kotlin and
// `[..]` in C#.
const ABOVE = /^\s*(\/\/|\/\*|\*|--|#[ \[]|@\w|\[[A-Z]\w*[\](])/;

const indent = (line: string) => line.length - line.trimStart().length;

/**
 * The files are formatted, so a declaration ends at the first closing bracket that is indented
 * like its first line and does not open something else, as `) -> Result {` does.
 */
export function extract(lines: string[], find: string): Span | undefined {
  let first = lines.findIndex((line) => line.includes(find));
  if (first < 0) return undefined;
  // `'/batch',` sits inside the call that starts on the line above.
  if (/^\s*['"]/.test(lines[first]) && lines[first - 1]?.endsWith('(')) first--;

  const depth = indent(lines[first]);
  let last = first;
  if (!/[;}]\s*$/.test(lines[first])) {
    last = lines.findIndex(
      (line, i) =>
        i > first && indent(line) === depth && /^\s*[})\]]/.test(line) && !/[{([]\s*$/.test(line),
    );
    if (last < 0) return undefined;
  }
  while (first > 0 && ABOVE.test(lines[first - 1])) first--;
  return { start: first + 1, end: last + 1 };
}
