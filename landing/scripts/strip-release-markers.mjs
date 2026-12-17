// LAND-015: after a release ships, removes the release markers it no longer needs from the
// help pages and blog posts: `release: V` frontmatter, `:::release{version="V"}` blocks (the
// text stays) and `:::until{version="V"}` blocks (the text goes), for every V up to the version
// given. Run it as `bun run strip-release-markers 0.1.11`.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareVersions, mustParse } from '../src/lib/release-gate.ts';

const OPEN = /^(\s*)(:{3,})(release|until)\{version="([^"]*)"\}\s*$/;

// Returns the new text of one file.
export function stripReleaseMarkers(text, upTo) {
  mustParse(upTo);
  const done = (version) => compareVersions(version, upTo) <= 0;
  const lines = text.split('\n');
  const out = [];
  // A stack of open blocks: whether each block's lines are kept, and whether it is one we remove
  // the fence of (a block of a later version stays whole, fences included).
  const stack = [];
  let inFrontmatter = false;
  // After a block goes, one of the blank lines around it goes too.
  let squeeze = false;
  const push = (line) => {
    if (squeeze && line.trim() === '' && out.length > 0 && out[out.length - 1].trim() === '') {
      return;
    }
    squeeze = false;
    out.push(line);
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i === 0 && line.trim() === '---') {
      inFrontmatter = true;
      out.push(line);
      continue;
    }
    if (inFrontmatter) {
      if (line.trim() === '---') inFrontmatter = false;
      const match = /^release:\s*["']?([^"'\s#]+)["']?\s*(#.*)?$/.exec(line);
      if (match && done(match[1])) continue;
      out.push(line);
      continue;
    }
    const keeping = stack.every((block) => block.keep);
    const open = OPEN.exec(line);
    if (open) {
      const [, , fence, kind, version] = open;
      const strip = done(version);
      stack.push({ fence, strip, keep: strip ? kind === 'release' : true });
      if (keeping && !strip) push(line);
      if (strip) squeeze = true;
      continue;
    }
    // Some other directive: keep it and its closing fence as they are.
    const other = /^\s*(:{3,})\w/.exec(line);
    if (other) {
      stack.push({ fence: other[1], strip: false, keep: true });
      if (keeping) push(line);
      continue;
    }
    const top = stack[stack.length - 1];
    if (top && new RegExp(`^\\s*${top.fence}\\s*$`).test(line)) {
      stack.pop();
      if (stack.every((block) => block.keep) && !top.strip) push(line);
      if (top.strip) squeeze = true;
      continue;
    }
    if (keeping) push(line);
  }
  return out.join('\n');
}

function filesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(full) : /\.mdx?$/.test(entry.name) ? [full] : [];
  });
}

function main() {
  const version = process.argv[2];
  if (!version) {
    console.error('Usage: bun run strip-release-markers <version>, for example 0.1.11');
    process.exit(1);
  }
  mustParse(version);
  const content = fileURLToPath(new URL('../src/content', import.meta.url));
  let changed = 0;
  for (const folder of ['help', 'blog']) {
    for (const file of filesUnder(path.join(content, folder))) {
      const before = readFileSync(file, 'utf8');
      const after = stripReleaseMarkers(before, version);
      if (after !== before) {
        writeFileSync(file, after);
        console.log(`Updated ${path.relative(process.cwd(), file)}`);
        changed++;
      }
    }
  }
  console.log(changed === 0 ? 'Nothing to change.' : `Updated ${changed} file(s).`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
