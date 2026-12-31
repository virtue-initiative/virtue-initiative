// Short forms for the nodes, so each part reads as a list of what is in it.
import type { Node } from '../types';

type Rest = Partial<Omit<Node, 'id' | 'name' | 'short' | 'at' | 'body' | 'code'>>;
/** `file`, or `[file, find]` for one declaration in it. */
type Ref = string | [file: string, find: string];

export function node(
  id: string,
  name: string,
  short: string,
  at: [number, number],
  body: string | string[],
  code: Ref[],
  rest: Rest = {},
): Node {
  return {
    id,
    name,
    short,
    at,
    body: [body].flat(),
    code: code.map((ref) =>
      typeof ref === 'string' ? { file: ref } : { file: ref[0], find: ref[1] },
    ),
    ...rest,
  };
}

/** Arrows between the children of the node at `parent`. */
export const arrows = (parent: string, list: [from: string, to: string, label: string][]) =>
  list.map(([from, to, label]) => ({
    from: `${parent}/${from}`,
    to: `${parent}/${to}`,
    label,
  }));
