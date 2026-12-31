import type { JSX } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { COMMENTS_URL, useComments, type Line } from '../arch/comments';
import type { Resolved } from '../arch/links';
import {
  ancestorAt,
  changeLevel,
  findNode,
  findWalk,
  fromUrl,
  goToStep,
  historyMode,
  leaveWalk,
  levelAvailable,
  moveStep,
  nearest,
  open,
  canOpen,
  sceneParent,
  select,
  shownSteps,
  toUrl,
  type Direction,
  type State,
} from '../arch/nav';
import { LEVELS, type Level } from '../arch/types';
import { WALKTHROUGHS } from '../arch/walkthroughs';
import CommentsView from './Comments';
import Panel from './Panel';
import Picture, { boxRect } from './Picture';
import Source from './Source';

const ARROWS: Record<string, Direction> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
};

const KEYS = [
  ['1 to 5', 'Choose a level'],
  ['+ and -', 'Go deeper or shallower'],
  ['Arrow keys', 'Move between boxes'],
  ['Enter', 'Open the selected box'],
  ['Escape', 'Go shallower'],
  ['n and p', 'Next or previous step'],
];

/** Where the boxes were before a level change, so the new picture can grow out of them. */
type Zoom = { path: string; rect: DOMRect };

export default function ArchMap({ resolved }: { resolved: Resolved }) {
  const [state, setState] = useState<State>(() => fromUrl(''));
  const [menu, setMenu] = useState<'walk' | 'keys' | 'comments' | null>(null);
  const comments = useComments();
  const [line, setLine] = useState<{ at: string; line: Line }>();
  const openThreads = comments.threads.filter((t) => !t.done && findNode(t.at));
  const countAt = (path: string) =>
    openThreads.filter((t) => t.at === path || t.at.startsWith(`${path}/`)).length;

  const writeComment = () => {
    const box = document.getElementById('new-comment');
    box?.focus({ preventScroll: true });
    box?.scrollIntoView({ block: 'center' });
  };
  useEffect(() => {
    if (line) writeComment();
  }, [line]);
  const current = useRef(state);
  const root = useRef<HTMLDivElement>(null);
  const zoom = useRef<Zoom | null>(null);
  const focusBox = useRef(false);

  /** Shows a new state, and records it in the address bar unless the browser did that already. */
  function show(next: State, fromHistory = false) {
    const from = current.current;
    if (next === from) return;
    if (next.level !== from.level) {
      const deep = next.level > from.level ? next : from;
      const path = ancestorAt(deep.at, Math.min(next.level, from.level, 4));
      const element = root.current?.querySelector(`[data-zoom="${path}"]`);
      zoom.current = element ? { path, rect: element.getBoundingClientRect() } : null;
    }
    if (!fromHistory) history[`${historyMode(from, next)}State`](null, '', toUrl(next));
    current.current = next;
    setState(next);
  }

  /** A change made by a key or a click, after which focus follows the selection. */
  function move(next: State) {
    focusBox.current = true;
    show(next);
  }

  useEffect(() => {
    const read = () => show(fromUrl(location.search, current.current.last), true);
    read();
    addEventListener('popstate', read);
    return () => removeEventListener('popstate', read);
  }, []);

  useLayoutEffect(() => {
    if (focusBox.current) {
      focusBox.current = false;
      const box = root.current?.querySelector<HTMLElement>(`button[data-path="${state.at}"]`);
      box?.focus({ preventScroll: true });
      box?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    const from = zoom.current;
    zoom.current = null;
    if (!from || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const element = root.current?.querySelector<HTMLElement>(`[data-zoom="${from.path}"]`);
    if (!element?.animate) return;
    const to = element.getBoundingClientRect();
    if (!to.width || !to.height) return;
    element.animate(
      [
        {
          transformOrigin: 'top left',
          transform: `translate(${from.rect.left - to.left}px, ${from.rect.top - to.top}px) scale(${from.rect.width / to.width}, ${from.rect.height / to.height})`,
        },
        { transformOrigin: 'top left', transform: 'none' },
      ],
      { duration: 250, easing: 'ease' },
    );
  }, [state]);

  // On a phone the step card covers the bottom of the screen, so bring the step's box above it.
  useEffect(() => {
    if (!state.walk) return;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    root.current
      ?.querySelector(`button[data-path="${state.at}"]`)
      ?.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' });
  }, [state.at, state.walk]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
      if (target.closest('input, textarea, select, [contenteditable="true"]')) return;
      const now = current.current;
      const onBox = target.matches('button[data-path]') || target === document.body;
      let next: State | undefined;
      if (/^[1-5]$/.test(event.key)) next = changeLevel(now, Number(event.key) as Level);
      else if (event.key === '+' || event.key === '=') {
        next = now.level < 5 ? changeLevel(now, (now.level + 1) as Level) : now;
      } else if (event.key === '-' || event.key === 'Escape') {
        if (event.key === 'Escape' && root.current?.querySelector('.menu')) return setMenu(null);
        next = now.level > 1 ? changeLevel(now, (now.level - 1) as Level) : now;
      } else if (event.key === 'n') next = moveStep(now, 1);
      else if (event.key === 'p') next = moveStep(now, -1);
      else if (event.key === 'Enter' && onBox) {
        next = open(now, now.at);
      } else if (ARROWS[event.key] && onBox && now.level < 5) {
        const boxes = [...root.current!.querySelectorAll<HTMLElement>('button[data-path]')];
        const rects = Object.fromEntries(boxes.map((b) => [b.dataset.path!, boxRect(b)]));
        const to = nearest(rects, now.at, ARROWS[event.key]);
        next = to ? select(now, to, now.level) : now;
      }
      if (!next) return;
      event.preventDefault();
      move(next);
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  const opened = useRef(0);
  function pick(path: string, event: JSX.TargetedMouseEvent<HTMLButtonElement>) {
    // The second click of a double click lands on the new picture. Ignore it.
    if (event.detail > 1 && Date.now() - opened.current < 500) return;
    if (path !== state.at) return move(select(state, path, state.level));
    if (canOpen(state, path)) {
      opened.current = Date.now();
      move(open(state, path));
    }
  }

  const node = findNode(state.at)!;
  const walk = findWalk(state.walk);
  const crumbs = state.at.split('/').map((_, i) => ancestorAt(state.at, i + 1));
  const blocked = LEVELS.some((l) => l.level > state.level && !levelAvailable(state, l.level));

  return (
    <div class={`arch${walk ? ' walking' : ''}`} ref={root}>
      <div class="controls">
        <div class="levels" role="group" aria-label="Level of detail">
          {LEVELS.map(({ level, name, hint }) => (
            <button
              type="button"
              key={level}
              title={hint}
              aria-label={`${level} ${name}`}
              aria-pressed={state.level === level}
              disabled={!levelAvailable(state, level)}
              onClick={() => show(changeLevel(state, level))}
            >
              <span class="num">{level}</span> <span class="name">{name}</span>
            </button>
          ))}
        </div>
        <span class="level-name">{LEVELS[state.level - 1].name}</span>
        {blocked && <p class="reason">Nothing deeper is drawn here yet.</p>}
      </div>

      <div class="picture-column">
        <div class="bar">
          <nav aria-label="Where you are" class="crumbs">
            <ol>
              {crumbs.map((path) => (
                <li key={path}>
                  <button
                    type="button"
                    aria-current={path === state.at ? 'location' : undefined}
                    onClick={() => {
                      const depth = path.split('/').length as Level;
                      move(select(state, path, depth));
                    }}
                  >
                    {findNode(path)!.name}
                  </button>
                </li>
              ))}
            </ol>
          </nav>
          <div class="tools">
            <button
              type="button"
              class="tool"
              aria-expanded={menu === 'walk'}
              onClick={() => setMenu(menu === 'walk' ? null : 'walk')}
            >
              Walk through it
            </button>
            <button
              type="button"
              class="tool keys-tool"
              aria-expanded={menu === 'keys'}
              onClick={() => setMenu(menu === 'keys' ? null : 'keys')}
            >
              Keys
            </button>
            {COMMENTS_URL && (
              <button
                type="button"
                class="tool"
                aria-expanded={menu === 'comments'}
                onClick={() => setMenu(menu === 'comments' ? null : 'comments')}
              >
                Comments{openThreads.length > 0 && ` (${openThreads.length})`}
              </button>
            )}
            {menu === 'comments' && (
              <ul class="menu">
                <li>
                  <button
                    type="button"
                    onClick={() => {
                      setMenu(null);
                      writeComment();
                    }}
                  >
                    <strong>Comment on {node.name}</strong>
                  </button>
                </li>
                {openThreads.map((t) => (
                  <li key={t.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setMenu(null);
                        show(leaveWalk(select(state, t.at, t.line ? 5 : undefined)));
                      }}
                    >
                      <strong>
                        {findNode(t.at)!.name}
                        {t.line && `, line ${t.line.number}`}
                        {t.messages.at(-1)!.by === 'maintainer' && ' · answered'}
                      </strong>
                      <span>{t.messages[0].text}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {menu === 'walk' && (
              <ul class="menu">
                {WALKTHROUGHS.map((w) => (
                  <li key={w.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setMenu(null);
                        move(goToStep(state, w.id, shownSteps(w, state.level)[0]?.id));
                      }}
                    >
                      <strong>{w.name}</strong>
                      <span>{w.summary}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {menu === 'keys' && (
              <dl class="menu keys">
                {KEYS.map(([key, what]) => (
                  <div key={key}>
                    <dt>{key}</dt>
                    <dd>{what}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        </div>
        {state.level === 5 ? (
          <Source
            state={state}
            sha={resolved.sha}
            onGo={(path) => show(select(state, path, 5))}
            onLine={COMMENTS_URL ? (line) => setLine({ at: state.at, line }) : undefined}
            threads={openThreads}
          />
        ) : (
          <Picture
            state={state}
            onPick={pick}
            countAt={countAt}
            onGo={(path) => move(select(state, path))}
            parent={sceneParent(state.at, state.level)}
          />
        )}
        <div class="foot">
          <ul class="legend" aria-label="Legend" hidden={state.level === 5}>
            <li>
              <span class="swatch store" /> Stores data
            </li>
            <li>
              <span class="swatch outside" /> A person, or a service we don’t run
            </li>
          </ul>
          <a href="/arch/text">Read this as text</a>
        </div>
      </div>

      <Panel
        state={state}
        node={node}
        resolved={resolved}
        onStep={(by) => show(moveStep(state, by))}
        onLeave={() => show(leaveWalk(state))}
        onDeeper={() =>
          show(goToStep(state, state.walk!, walk!.steps[0].id, (state.level + 1) as Level))
        }
      >
        <CommentsView
          at={state.at}
          name={node.name}
          comments={comments}
          line={line?.at === state.at ? line.line : undefined}
          onClearLine={() => setLine(undefined)}
        />
      </Panel>
      <p class="sr-only" aria-live="polite">
        Level {state.level}, {LEVELS[state.level - 1].name}. {node.name} selected.
      </p>
    </div>
  );
}
