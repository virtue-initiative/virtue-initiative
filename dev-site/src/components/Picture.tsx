import type { ComponentChildren, JSX } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { boundaryFor, crossingsAt } from '../arch/boundaries';
import {
  ancestorAt,
  canOpen,
  childPaths,
  descend,
  edgesFor,
  findNode,
  findWalk,
  parentOf,
  shownSteps,
  viewAt,
  type Rect,
  type State,
} from '../arch/nav';
import { route, type Routed } from '../arch/route';
import type { Edge, Level } from '../arch/types';

type Props = {
  state: State;
  parent: string;
  onPick: (path: string, event: JSX.TargetedMouseEvent<HTMLButtonElement>) => void;
  onGo: (path: string) => void;
  /** Opens the boundary behind an arrow between two parts. */
  onCross: (id: string) => void;
  /** Open comments on a place or anything inside it. */
  countAt: (path: string) => number;
};

/** A box's place inside the stage, unmoved by any animation running on it. */
export function boxRect(element: HTMLElement, stage?: HTMLElement): Rect {
  let x = 0;
  let y = 0;
  let at: HTMLElement | null = element;
  while (at && at !== stage) {
    x += at.offsetLeft;
    y += at.offsetTop;
    at = at.offsetParent as HTMLElement | null;
  }
  return { x, y, w: element.offsetWidth, h: element.offsetHeight };
}

const place = (path: string) => {
  const [col, row] = findNode(path)!.at;
  return { '--col': col + 1, '--row': row + 1 };
};

/** Lets a long code name break after an underscore or a double colon, not mid-word. */
const breakable = (name: string) =>
  name.split(/(?<=_|::)/).map((piece, i) => (
    <>
      {i > 0 && <wbr />}
      {piece}
    </>
  ));

const columns = (paths: string[]) => ({
  '--cols': Math.max(...paths.map((p) => findNode(p)!.at[0])) + 1,
});

/** The numbers of the walk's steps that have passed through each node. */
function marks(state: State): Record<string, number[]> {
  const walk = findWalk(state.walk);
  const result: Record<string, number[]> = {};
  if (!walk) return result;
  const steps = shownSteps(walk, state.level);
  const current = steps.findIndex((s) => s.id === state.step);
  steps.slice(0, current + 1).forEach((step, i) => {
    (result[viewAt(step, state.level)!.at] ??= []).push(i + 1);
  });
  return result;
}

/** The parts that the code in a box deals with directly, such as `from Rust core`. */
function reaches(path: string): string[] {
  const found = crossingsAt(path).flatMap(({ way, others }) =>
    others.map((o) => `${way === 'in' ? 'from' : 'to'} ${findNode(ancestorAt(o, 2))!.name}`),
  );
  return [...new Set(found)].sort();
}

export default function Picture({ state, parent, onPick, onGo, onCross, countAt }: Props) {
  const stage = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState<{ arrows: Routed[]; edges: Edge[]; w: number; h: number }>();
  const { level, at } = state;
  const edges = edgesFor(level, parent);

  useLayoutEffect(() => {
    const element = stage.current!;
    const draw = () => {
      const boxes = new Map(
        [...element.querySelectorAll<HTMLElement>('button[data-path]')].map((b) => [
          b.dataset.path!,
          boxRect(b, element),
        ]),
      );
      // Titles and chips are in the way too.
      const obstacles = [...element.querySelectorAll<HTMLElement>('[data-obstacle]')].map((o) =>
        boxRect(o, element),
      );
      const shown = edges.filter((e) => boxes.has(e.from) && boxes.has(e.to));
      const size = { w: element.offsetWidth, h: element.offsetHeight };
      const arrows = route(
        shown.map((e) => ({ from: boxes.get(e.from)!, to: boxes.get(e.to)!, label: e.label })),
        [...boxes.values(), ...obstacles],
        size,
      );
      setDrawn({ arrows, edges: shown, ...size });
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(element);
    // Boxes change size when the webfonts arrive.
    document.fonts?.ready.then(draw);
    return () => observer.disconnect();
  }, [level, parent, state.walk, state.walk && state.step]);

  const related = new Set([at]);
  for (const e of edges) {
    if (e.from === at) related.add(e.to);
    if (e.to === at) related.add(e.from);
  }
  // With no arrows to the selection there is nothing to set apart.
  const fade = related.size > 1;
  const visited = marks(state);

  const opener = (edge: Edge) => {
    const boundary = boundaryFor(edge.from, edge.to);
    return boundary && (() => onCross(boundary.id));
  };

  const box = (path: string) => {
    const node = findNode(path)!;
    const opens = canOpen(state, path);
    const out = edges.filter((e) => e.from === path);
    return (
      <div class="cell" style={place(path)} key={path}>
        <button
          type="button"
          data-path={path}
          data-zoom={path}
          class={[
            'box',
            node.kind,
            path === at && 'selected',
            fade && !related.has(path) && 'faded',
          ]
            .filter(Boolean)
            .join(' ')}
          aria-current={path === at ? 'true' : undefined}
          onClick={(event) => onPick(path, event)}
        >
          <span class="box-name">{breakable(node.name)}</span>
          <span class="box-short">{node.short}</span>
          {level > 2 && reaches(path).length > 0 && (
            <span class="reaches">
              {reaches(path).map((name) => (
                <span key={name}>{name}</span>
              ))}
            </span>
          )}
          {opens && <span class="box-open">Open</span>}
          {countAt(path) > 0 && (
            <span class="box-comments">
              {countAt(path)} {countAt(path) === 1 ? 'comment' : 'comments'}
            </span>
          )}
          {visited[path] && (
            <span class="mark">
              <span class="sr-only">Step </span>
              {visited[path].join(' ')}
            </span>
          )}
        </button>
        {out.length > 0 && (
          <ul class="outs">
            {out.map((e) => (
              <li key={e.to + e.label}>
                {opener(e) ? (
                  <button type="button" class="edge-link" onClick={opener(e)}>
                    {e.label} → {findNode(e.to)!.name}
                  </button>
                ) : (
                  `${e.label} → ${findNode(e.to)!.name}`
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  };

  const partialNote = <p class="partial">Only the pieces on the walkthrough are drawn so far.</p>;

  /** A chip for a neighbour of the framed part. */
  const way = (edge: Edge, incoming: boolean) => {
    const other = incoming ? edge.from : edge.to;
    // At level 3, show the neighbour's insides if it has any, else the neighbour among the parts.
    const target = level === 3 ? (descend(other, state.last) ?? other) : other;
    return (
      <button
        type="button"
        class="chip"
        key={edge.from + edge.to}
        onClick={opener(edge) ?? (() => onGo(target))}
      >
        <span class="chip-label">{incoming ? `${edge.label} from` : `${edge.label} →`}</span>{' '}
        {findNode(other)!.name}
      </button>
    );
  };

  let scene: ComponentChildren;
  if (level === 1) {
    const paths = childPaths('');
    scene = (
      <div class="scene grid top" style={columns(paths)}>
        {paths.map(box)}
      </div>
    );
  } else if (level === 2) {
    scene = (
      <div class="scene grid parts">
        {childPaths('').map((path) => {
          const children = childPaths(path);
          if (!children.length) return box(path);
          const node = findNode(path)!;
          return (
            <section class="group" style={place(path)} data-zoom={path} key={path}>
              <h2 data-obstacle>{node.name}</h2>
              <div class="grid inner" style={columns(children)}>
                {children.map(box)}
              </div>
            </section>
          );
        })}
      </div>
    );
  } else {
    const node = findNode(parent)!;
    const outer = edgesFor((level - 1) as Level, parentOf(parent));
    const incoming = outer.filter((e) => e.to === parent);
    const outgoing = outer.filter((e) => e.from === parent);
    const paths = childPaths(parent);
    scene = (
      <section class="scene frame" data-zoom={parent}>
        <h2 data-obstacle>Inside: {node.name}</h2>
        {incoming.length > 0 && (
          <div class="ways" data-obstacle>
            <span class="eyebrow">Ways in</span>
            {incoming.map((e) => way(e, true))}
          </div>
        )}
        <div class="grid inner" style={columns(paths)}>
          {paths.map(box)}
        </div>
        {outgoing.length > 0 && (
          <div class="ways" data-obstacle>
            <span class="eyebrow">Ways out</span>
            {outgoing.map((e) => way(e, false))}
          </div>
        )}
        {node.partial && partialNote}
      </section>
    );
  }

  return (
    <div class="scroller">
      <div class={`stage level-${level}`} ref={stage}>
        {drawn && (
          <svg class="arrows" width={drawn.w} height={drawn.h} aria-hidden="true">
            <defs>
              {['head', 'head-on'].map((id) => (
                <marker
                  id={id}
                  class={id}
                  viewBox="0 0 8 8"
                  refX="7"
                  refY="4"
                  markerWidth="8"
                  markerHeight="8"
                  markerUnits="userSpaceOnUse"
                  orient="auto"
                >
                  <path d="M0 0 L8 4 L0 8 z" />
                </marker>
              ))}
            </defs>
            {drawn.arrows.map((arrow, i) => {
              const edge = drawn.edges[i];
              const on = edge && (edge.from === at || edge.to === at);
              return (
                <g class={on ? 'on' : fade ? 'faded' : ''}>
                  <polyline
                    points={arrow.points.map((p) => p.join(',')).join(' ')}
                    marker-end={`url(#${on ? 'head-on' : 'head'})`}
                  />
                </g>
              );
            })}
            {drawn.arrows.map((arrow, i) => {
              const edge = drawn.edges[i];
              const on = edge && (edge.from === at || edge.to === at);
              if (edge && opener(edge)) return null;
              return (
                <text class={on ? 'on' : ''} text-anchor="middle">
                  {arrow.lines.map((line, n) => (
                    <tspan x={arrow.label.x + arrow.label.w / 2} y={arrow.label.y + 11 + n * 13}>
                      {line}
                    </tspan>
                  ))}
                </text>
              );
            })}
          </svg>
        )}
        {scene}
        {drawn?.arrows.map((arrow, i) => {
          const edge = drawn.edges[i];
          const onClick = edge && opener(edge);
          if (!onClick) return null;
          const on = edge.from === at || edge.to === at;
          return (
            <button
              type="button"
              class={on ? 'edge-label on' : 'edge-label'}
              key={edge.from + edge.to}
              style={{
                left: `${arrow.label.x + arrow.label.w / 2}px`,
                top: `${arrow.label.y + arrow.label.h / 2}px`,
              }}
              aria-label={`Boundary: ${findNode(edge.from)!.name} to ${findNode(edge.to)!.name}, ${edge.label}`}
              onClick={onClick}
            >
              {arrow.lines.map((line) => (
                <span key={line}>{line}</span>
              ))}
            </button>
          );
        })}
      </div>
    </div>
  );
}
