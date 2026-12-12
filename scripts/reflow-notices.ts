// Joins the hard-wrapped lines of a paragraph into one line (CLIENT-038), so
// the notices wrap to the width of the screen they are shown on instead of at
// the 80 columns they were written for. Kept apart from notices.ts so the
// tests can import it without running the generator.

const SEPARATOR = /^\s*([=\-_*#~+])\1{2,}\s*$/;
const FENCE = /^\s*(```|~~~)/;
const INDENTED = /^( {2,}|\t)/;
const TABLE = /^\s*(\||\+[-=])/;
const COPYRIGHT = /^\s*(Copyright\s+(\(c\)|©|\d|\[)|\(c\)\s|©)/i;
// "-", "*", "•", "1.", "2)", "(a)", "(iv)", "a)" at the start of a line.
const LIST_ITEM = /^\s*([-*•]|\d+[.)]|\(\w{1,4}\)|[a-z]\))\s/;
const CODE_LIKE = /([;{}(]|\\)\s*$|^\s*(\/\/|#|\$|>)/;
const HEADER = /^(License|Source|Version|Website|Used by):/;

/**
 * Joins consecutive lines of one paragraph with a single space. Blank lines,
 * rules, list items, copyright lines, headers, indented or code-like lines
 * table rows and any line after one that ends in a colon each stay on their
 * own line. A fenced block with a language tag, or one that looks like code,
 * is kept as it is; a bare fence around prose (a license quoted in markdown)
 * is reflowed like the text around it. Consecutive indented lines with the
 * same indent are one paragraph unless they look like code, so Apache-2.0's
 * indented body is joined.
 */
export function reflowNotices(text: string): string {
  const out: string[] = [];
  // The line being built, if the next ordinary line may be joined to it.
  let open: string | undefined;
  let inFence = false;
  let verbatim = false;
  const flush = () => {
    if (open !== undefined) out.push(open);
    open = undefined;
  };
  const standalone = (line: string) => {
    flush();
    out.push(line);
  };
  let item = false; // whether `open` is a list item

  const input = text.split('\n');
  const indentOf = (line: string) => /^\s*/.exec(line)![0];
  for (let i = 0; i < input.length; i++) {
    const line = input[i];
    if (FENCE.test(line)) {
      standalone(line);
      if (!inFence) {
        // Look at the block to decide whether it is code.
        let end = i + 1;
        while (end < input.length && !FENCE.test(input[end])) end++;
        const body = input.slice(i + 1, end);
        verbatim =
          /^\s*(```|~~~)\s*\S/.test(line) ||
          body.some((l) => INDENTED.test(l) || CODE_LIKE.test(l));
      }
      inFence = !inFence;
      item = false;
    } else if (inFence && verbatim) {
      out.push(line);
    } else if (!line.trim()) {
      standalone('');
    } else if (SEPARATOR.test(line) || TABLE.test(line) || COPYRIGHT.test(line)) {
      standalone(line);
    } else if (item && open !== undefined && INDENTED.test(line) && !LIST_ITEM.test(line)) {
      // A wrapped list item continues on a deeper indent.
      open += ' ' + line.trim();
    } else if (LIST_ITEM.test(line) || HEADER.test(line)) {
      flush();
      open = line;
      item = true;
    } else if (
      INDENTED.test(line) &&
      !line.startsWith('\t') &&
      !CODE_LIKE.test(line) &&
      open !== undefined &&
      !item &&
      INDENTED.test(open) &&
      indentOf(open) === indentOf(line)
    ) {
      open += ' ' + line.trim();
    } else if (INDENTED.test(line)) {
      standalone(line);
      if (!line.startsWith('\t') && !CODE_LIKE.test(line) && !line.trimEnd().endsWith(':')) {
        // Later lines at the same indent may continue it.
        open = out.pop();
        item = false;
      }
    } else if (open !== undefined) {
      open += ' ' + line.trim();
    } else {
      open = line;
      item = false;
    }
    if (open !== undefined && open.trimEnd().endsWith(':')) {
      flush();
      item = false;
    }
  }
  flush();
  return out.join('\n');
}
