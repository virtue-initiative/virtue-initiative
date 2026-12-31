import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { blob, symbolOf, type Resolved } from '../arch/links';
import { findWalk, shownSteps, viewAt, type State } from '../arch/nav';
import type { Level, Node } from '../arch/types';
import Prose from './Prose';

type Props = {
  state: State;
  node: Node;
  resolved: Resolved;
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
  }, [state.at, state.step]);

  const { sha } = resolved;
  const kind =
    node.kind === 'outside'
      ? 'Outside our code'
      : node.kind === 'store'
        ? 'Store'
        : KINDS[state.at.split('/').length - 1];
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
      {node.specs && (
        <>
          <h3>Spec</h3>
          <ul class="specs">
            {node.specs.map((id) => {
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
      )}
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
        {node.why && (
          <>
            <h3>Why it is built this way</h3>
            <p>{node.why.text}</p>
            <p>
              <a href={blob(sha, `docs/decisions/${node.why.decision}.md`)}>
                Read the decision record.
              </a>
            </p>
          </>
        )}
        {hasCode &&
          (state.level <= 2 ? (
            <details key={state.at}>
              <summary>For the code</summary>
              {code}
            </details>
          ) : (
            code
          ))}
        {node.docs && (
          <>
            <h3>Read more</h3>
            <ul>
              {node.docs.map((doc) => (
                <li key={doc.file}>
                  <a href={blob(sha, doc.file)}>{doc.label}</a>
                </li>
              ))}
            </ul>
          </>
        )}
        {children}
      </article>
    </aside>
  );
}
