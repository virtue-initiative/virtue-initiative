import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { allCalls, crossingsAt, type Boundary } from '../arch/boundaries';
import { blob, symbolOf, type Resolved } from '../arch/links';
import { crossingInto, findNode, findWalk, shownSteps, viewAt, type State } from '../arch/nav';
import type { Level, Node } from '../arch/types';
import Prose from './Prose';

type Props = {
  state: State;
  node: Node;
  resolved: Resolved;
  /** The open boundary, which the panel is then about. */
  boundary?: Boundary;
  onCross: (id: string, call?: string) => void;
  onStep: (by: 1 | -1) => void;
  onLeave: () => void;
  onDeeper: () => void;
  children?: ComponentChildren;
};

const KINDS = ['The big picture', 'Part', 'Module', 'Code'];

export default function Panel({
  state,
  node,
  resolved,
  boundary,
  onCross,
  onStep,
  onLeave,
  onDeeper,
  children,
}: Props) {
  const panel = useRef<HTMLElement>(null);
  const walk = findWalk(state.walk);
  const steps = walk ? shownSteps(walk, state.level) : [];
  const index = steps.findIndex((s) => s.id === state.step);
  const step = steps[index];
  const deeper = state.level < 5 && shownStepsAt(state.level + 1) > 0;

  function shownStepsAt(level: number) {
    return walk ? shownSteps(walk, level as Level).length : 0;
  }

  useLayoutEffect(() => {
    panel.current!.scrollTop = 0;
  }, [state.at, state.step, state.via]);

  const { sha } = resolved;
  const kind =
    node.kind === 'outside'
      ? 'Outside our code'
      : node.kind === 'store'
        ? 'Store'
        : KINDS[state.at.split('/').length - 1];
  const specList = (ids?: string[]) =>
    ids && (
      <>
        <h3>Spec</h3>
        <ul class="specs">
          {ids.map((id) => {
            const spec = resolved.specs[id];
            return (
              <li key={id}>
                {spec ? (
                  <a href={blob(sha, spec.file, spec.line)} title={spec.title}>
                    <span class="id">{id}</span> {spec.title}
                  </a>
                ) : (
                  <span class="id">{id}</span>
                )}
              </li>
            );
          })}
        </ul>
      </>
    );
  const docList = (docs?: Node['docs']) =>
    docs && (
      <>
        <h3>Read more</h3>
        <ul>
          {docs.map((doc) => (
            <li key={doc.file}>
              <a href={blob(sha, doc.file)}>{doc.label}</a>
            </li>
          ))}
        </ul>
      </>
    );
  const whyText = (why: Node['why']) =>
    why && (
      <>
        <h3>Why it is built this way</h3>
        <p>{why.text}</p>
        <p>
          <a href={blob(sha, `docs/decisions/${why.decision}.md`)}>Read the decision record.</a>
        </p>
      </>
    );

  const crossings = boundary || state.level < 2 ? [] : crossingsAt(state.at);
  const crossed = [...new Set(crossings.map((c) => c.boundary))];
  /** A part lists its boundaries. A module or a function lists its own calls. */
  const across = crossed.length > 0 && (
    <>
      <h3>Across the boundaries</h3>
      <ul class="across">
        {state.at.split('/').length < 3
          ? crossed.map((b) => (
              <li key={b.id}>
                <button type="button" class="edge-link" onClick={() => onCross(b.id)}>
                  {b.name}
                </button>
                <span class="file">
                  {b.how}. {allCalls(b).length} ways across.
                </span>
              </li>
            ))
          : crossings.map(({ boundary: b, call, way, others }) => (
              <li key={b.id + call.id + way}>
                <button type="button" class="edge-link" onClick={() => onCross(b.id, call.id)}>
                  {call.name}
                </button>
                <span class="file">
                  {way === 'in' ? 'from' : 'to'}{' '}
                  {[
                    ...new Set(
                      others.map((o) => findNode(o.split('/').slice(0, 2).join('/'))!.name),
                    ),
                  ].join(' and ')}
                </span>
              </li>
            ))}
      </ul>
    </>
  );
  const crossing = walk && step && crossingInto(walk, step.id, state.level);
  const openCall = boundary && allCalls(boundary).find((c) => c.id === state.call);
  const hasCode = node.code || node.specs || node.tests;
  const code = (
    <>
      {node.code && (
        <>
          <h3>Code</h3>
          <ul class="refs">
            {node.code.map((ref) => (
              <li key={ref.file + ref.find}>
                <a href={blob(sha, ref.file, resolved.code[`${ref.file}|${ref.find}`])}>
                  {ref.find && <span class="symbol">{symbolOf(ref.find)}</span>}
                  <span class="file">{ref.file}</span>
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
      {specList(node.specs)}
      {node.tests && (
        <>
          <h3>Tests</h3>
          <ul class="refs">
            {node.tests.map((file) => (
              <li key={file}>
                <a href={blob(sha, file)}>
                  <span class="file">{file}</span>
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );

  return (
    <aside class="panel" ref={panel} aria-label="Details">
      {walk && step && (
        <section class="step" aria-label={walk.name}>
          <div class="step-scroll">
            <p class="eyebrow">
              Step {index + 1} of {steps.length}
            </p>
            <h2>{step.title}</h2>
            <p>
              <Prose text={viewAt(step, state.level)!.text} />
            </p>
            {crossing && (
              <p class="hint">
                This step crosses a boundary:{' '}
                <button
                  type="button"
                  class="edge-link"
                  onClick={() => onCross(crossing.boundary.id, crossing.call)}
                >
                  {crossing.boundary.name}
                </button>
              </p>
            )}
            {index === 0 && (
              <p class="hint">Change the level at any time. You stay on the same step.</p>
            )}
          </div>
          <div class="step-buttons">
            <button type="button" onClick={() => onStep(-1)} disabled={index === 0}>
              Back
            </button>
            <button
              type="button"
              class="primary"
              onClick={() => onStep(1)}
              disabled={index === steps.length - 1}
            >
              Next
            </button>
            <button type="button" class="leave" onClick={onLeave}>
              Leave
            </button>
            {index === steps.length - 1 && deeper && (
              <button type="button" class="again" onClick={onDeeper}>
                Go through it again one level deeper
              </button>
            )}
          </div>
        </section>
      )}
      {boundary ? (
        <article>
          <h2 class="node-name">{boundary.name}</h2>
          <p class="kind">Boundary · {boundary.how}</p>
          {boundary.body.map((p) => (
            <p key={p}>{p}</p>
          ))}
          <h3>What must agree</h3>
          <p>{boundary.agree}</p>
          {whyText(boundary.why)}
          {specList(openCall?.specs ?? boundary.specs)}
          {docList(boundary.docs)}
          {children}
        </article>
      ) : (
        <article>
          <h2 class="node-name">{node.name}</h2>
          <p class="kind">
            {kind} · {state.at}
          </p>
          {node.body.map((p) => (
            <p key={p}>
              <Prose text={p} />
            </p>
          ))}
          {node.partial && (
            <p class="partial">Only the pieces on the walkthrough are drawn so far.</p>
          )}
          {across}
          {whyText(node.why)}
          {hasCode &&
            (state.level <= 2 ? (
              <details key={state.at}>
                <summary>For the code</summary>
                {code}
              </details>
            ) : (
              code
            ))}
          {docList(node.docs)}
          {children}
        </article>
      )}
    </aside>
  );
}
