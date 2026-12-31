// GitHub links, shared by the build and the browser.
export type Resolved = {
  sha: string;
  /** `file|find` to line number. */
  code: Record<string, number>;
  specs: Record<string, { file: string; line: number; title: string }>;
};

export const REPO = 'https://github.com/virtue-initiative/virtue-initiative';

export const blob = (sha: string, file: string, line?: number) =>
  `${REPO}/blob/${sha}/${file}${line ? `#L${line}` : ''}`;

/** The symbol in a declaration: `pub fn plan(` is `plan`. */
export function symbolOf(find: string): string {
  const impl = /^impl (\w+) for (\w+)/.exec(find);
  if (impl) return `${impl[2]}: ${impl[1]}`;
  const named = /(?:fn|struct|trait|function|enum|const) (\w+)/.exec(find);
  return named ? named[1] : find.replace(/[,(]+$/, '');
}
