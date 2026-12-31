import { useEffect, useRef, useState } from 'preact/hooks';
import type { Line, Thread } from '../arch/comments';
import { blob } from '../arch/links';
import { crossingsAt } from '../arch/boundaries';
import {
  ancestorAt,
  edgesFor,
  findNode,
  findWalk,
  parentOf,
  viewAt,
  type State,
} from '../arch/nav';
import type { Block } from '../arch/source';

type Props = {
  state: State;
  sha: string;
  onGo: (path: string) => void;
  /** Starts a comment on a line. Missing where there are no comments. */
  onLine?: (line: Line) => void;
  threads: Thread[];
};

const loaded = new Map<string, Block[]>();

/** Level 5: the source of one level 4 node. */
export default function Source({ state, sha, onGo, onLine, threads }: Props) {
  const { at } = state;
  const [, redraw] = useState(0);
  const [failed, setFailed] = useState<string>();
  const root = useRef<HTMLElement>(null);
  const blocks = loaded.get(at);

  useEffect(() => {
    if (loaded.has(at)) return;
    let current = true;
    setFailed(undefined);
    fetch(`/arch/source/${at}.json`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((data: Block[]) => {
        loaded.set(at, data);
        redraw((n) => n + 1);
      })
      .catch(() => current && setFailed(at));
    return () => {
      current = false;
    };
  }, [at]);

  const step = findWalk(state.walk)?.steps.find((s) => s.id === state.step);
  const view = step && viewAt(step, 5);
  const marks = (view?.at === at && view.mark) || [];

  // Start at the top, or at the first line the walk points out.
  useEffect(() => {
    if (!blocks) return;
    const line = root.current!.querySelector('.marked');
    if (line) line.scrollIntoView({ block: 'center' });
    else root.current!.scrollIntoView({ block: 'nearest' });
  }, [at, state.step, !blocks]);

  const commented = (file: string, text: string) =>
    threads.some((t) => t.at === at && t.line?.file === file && t.line.text === text);

  const edges = edgesFor(4, parentOf(at));
  const ways = [
    ...edges.filter((e) => e.to === at).map((e) => ({ path: e.from, label: 'From' })),
    ...edges.filter((e) => e.from === at).map((e) => ({ path: e.to, label: 'To' })),
    ...crossingsAt(at).flatMap(({ way, others }) =>
      others
        .filter((path) => path.split('/').length === 4)
        .map((path) => ({
          path,
          label: `${way === 'in' ? 'From' : 'To'} ${findNode(ancestorAt(path, 2))!.name}:`,
        })),
    ),
  ].filter((w, i, all) => all.findIndex((o) => o.path === w.path && o.label === w.label) === i);

  return (
    <div class="scroller source-scroller" key={at}>
      <section class="source" data-zoom={at} ref={root} aria-label="Source">
        {ways.length > 0 && (
          <div class="ways">
            {ways.map(({ path, label }) => (
              <button type="button" class="chip" key={label + path} onClick={() => onGo(path)}>
                <span class="chip-label">{label}</span> {findNode(path)!.name}
              </button>
            ))}
          </div>
        )}
        {failed === at && <p>The source did not load. Use the links to GitHub instead.</p>}
        {!blocks && failed !== at && <p class="partial">Loading the source.</p>}
        {blocks?.map((block) => (
          <figure key={block.file + block.start}>
            <figcaption>
              <strong>{block.name}</strong>
              <a href={`${blob(sha, block.file, block.start)}-L${block.end}`}>
                {block.file}, lines {block.start} to {block.end}
              </a>
            </figcaption>
            <pre tabIndex={0} aria-label={block.name}>
              <code>
                {block.lines.map((tokens, i) => {
                  const text = tokens.map(([t]) => t).join('');
                  const marked = marks.some((m) => text.includes(m));
                  return (
                    <span class={marked ? 'line marked' : 'line'} key={i}>
                      {onLine ? (
                        <button
                          type="button"
                          class={commented(block.file, text) ? 'number has-comment' : 'number'}
                          title={`Comment on line ${block.start + i}`}
                          aria-label={`Comment on line ${block.start + i}`}
                          onClick={() =>
                            onLine({ file: block.file, number: block.start + i, text })
                          }
                        >
                          {block.start + i}
                        </button>
                      ) : (
                        <span class="number" aria-hidden="true">
                          {block.start + i}
                        </span>
                      )}
                      <span>
                        {tokens.map(([t, kind, to]) =>
                          to ? (
                            <button
                              type="button"
                              class="call"
                              title={`Go to ${findNode(to)!.name}`}
                              onClick={() => onGo(to)}
                            >
                              {t}
                            </button>
                          ) : (
                            <span class={kind && `t-${kind}`}>{t}</span>
                          ),
                        )}
                        {'\n'}
                      </span>
                    </span>
                  );
                })}
              </code>
            </pre>
          </figure>
        ))}
        {blocks && (
          <p class="partial">
            Underlined calls lead to their own source.{' '}
            {onLine && 'Choose a line number to comment.'}
          </p>
        )}
      </section>
    </div>
  );
}
