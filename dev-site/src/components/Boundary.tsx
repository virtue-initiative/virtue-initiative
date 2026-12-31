import { useEffect, useRef, useState } from 'preact/hooks';
import { allCalls, type Boundary, type Call } from '../arch/boundaries';
import { blob } from '../arch/links';
import { ancestorAt, findNode } from '../arch/nav';
import type { Block } from '../arch/source';

export type CallSource = Record<string, { send: Block[]; reply: Block[] }>;

type Props = {
  boundary: Boundary;
  open?: string;
  sha: string;
  onCall: (id?: string) => void;
  onGo: (path: string) => void;
  onBack: () => void;
};

const loaded = new Map<string, CallSource>();

const names = (paths: string[]) => {
  const first = findNode(paths[0])!.name;
  return paths.length > 1 ? `${first} and ${paths.length - 1} more` : first;
};

function Types({ title, blocks, sha }: { title: string; blocks: Block[]; sha: string }) {
  if (!blocks.length) return null;
  return (
    <div class="types">
      <h4>{title}</h4>
      {blocks.map((block) => (
        <figure key={block.file + block.start}>
          <figcaption>
            <strong>{block.name}</strong>
            <a href={`${blob(sha, block.file, block.start)}-L${block.end}`}>
              {block.file}, line {block.start}
            </a>
          </figcaption>
          <pre tabIndex={0} aria-label={block.name}>
            <code>
              {block.lines.map((tokens, i) => (
                <span class="line" key={i}>
                  <span>
                    {tokens.map(([text, kind]) => (
                      <span class={kind && `t-${kind}`}>{text}</span>
                    ))}
                    {'\n'}
                  </span>
                </span>
              ))}
            </code>
          </pre>
        </figure>
      ))}
    </div>
  );
}

/** One boundary: the two parts, and every call between them. */
export default function BoundaryView({ boundary, open, sha, onCall, onGo, onBack }: Props) {
  const root = useRef<HTMLElement>(null);
  const [, redraw] = useState(0);
  const [failed, setFailed] = useState(false);
  const source = loaded.get(boundary.id);

  useEffect(() => {
    setFailed(false);
    if (loaded.has(boundary.id)) return;
    let current = true;
    fetch(`/arch/via/${boundary.id}.json`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((data: CallSource) => {
        loaded.set(boundary.id, data);
        redraw((n) => n + 1);
      })
      .catch(() => current && setFailed(true));
    return () => {
      current = false;
    };
  }, [boundary.id]);

  // Coming from elsewhere on the map, the open call may be far down the list.
  useEffect(() => {
    if (!open) return;
    root.current!.querySelector('[aria-expanded="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [boundary.id, open, !source]);

  const end = (path: string, label: string) => (
    <button type="button" class="box end" onClick={() => onGo(path)}>
      <span class="chip-label">{label}</span>
      <span class="box-name">{findNode(path)!.name}</span>
      <span class="box-short">{findNode(path)!.short}</span>
    </button>
  );

  const places = (label: string, paths: string[]) => (
    <div class="ways">
      <span class="eyebrow">{label}</span>
      {paths.map((path) => (
        <button type="button" class="chip" key={path} onClick={() => onGo(path)}>
          <span class="chip-label">{findNode(ancestorAt(path, 2))!.name}</span>
          {path.split('/').length > 2 && ` ${findNode(path)!.name}`}
        </button>
      ))}
    </div>
  );

  const row = (call: Call, labels: [string, string]) => {
    const isOpen = call.id === open;
    return (
      <li key={call.id}>
        <button
          type="button"
          class="call-row"
          aria-expanded={isOpen}
          onClick={() => onCall(isOpen ? undefined : call.id)}
        >
          <span class="call-name">{call.name}</span>
          <span class="call-ends">
            {names(call.from)} → {names(call.to)}
          </span>
        </button>
        {isOpen && (
          <div class="call-body">
            <p>{call.text}</p>
            {call.who && (
              <p class="call-who">
                <strong>Who may call it:</strong> {call.who}.
              </p>
            )}
            {places('From', call.from)}
            {places('To', call.to)}
            {failed && <p>The types did not load. Reload the page to try again.</p>}
            {source && (
              <>
                <Types title={labels[0]} blocks={source[call.id].send} sha={sha} />
                <Types title={labels[1]} blocks={source[call.id].reply} sha={sha} />
              </>
            )}
          </div>
        )}
      </li>
    );
  };

  return (
    <div class="scroller boundary-scroller" key={boundary.id}>
      <section class="boundary" ref={root} aria-label={boundary.name}>
        <button type="button" class="tool" onClick={onBack}>
          Back to the map
        </button>
        <div class="ends">
          {end(boundary.from, 'One side')}
          <p class="how">
            <span>{boundary.how}</span>
          </p>
          {end(boundary.to, 'The other side')}
        </div>
        <p class="partial">
          {allCalls(boundary).length} ways across. Choose one to see what it carries.
        </p>
        {boundary.groups.map((group) => (
          <section key={group.name}>
            <h3>{group.name}</h3>
            <ul class="calls">
              {group.calls.map((call) =>
                row(call, group.labels ?? ['What is sent', 'What comes back']),
              )}
            </ul>
          </section>
        ))}
      </section>
    </div>
  );
}
