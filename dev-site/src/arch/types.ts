// The shape of the architecture map. All the content lives in map.ts and walkthroughs.ts, and
// scripts/check-arch.ts checks that every file, symbol, spec ID and decision named there exists.

/** Level 5 shows the source of a level 4 node, so nodes themselves are 1 to 4 deep. */
export type Level = 1 | 2 | 3 | 4 | 5;
export type Depth = Exclude<Level, 5>;

export const LEVELS: { level: Level; name: string; hint: string }[] = [
  { level: 1, name: 'The idea', hint: 'Who is involved, and what passes between them.' },
  { level: 2, name: 'The parts', hint: 'The programs and stores that make it work.' },
  { level: 3, name: 'Inside a part', hint: 'The modules of one part, and what each is for.' },
  { level: 4, name: 'The code', hint: 'The functions, files, spec sections and tests.' },
  { level: 5, name: 'The source', hint: 'The function itself, as it is written.' },
];

export type CodeRef = {
  /** Path from the repo root. */
  file: string;
  /** The declaration to link to, exactly as it appears in the file, such as `pub fn plan(`. */
  find?: string;
};

export type Node = {
  /** The last piece of the node's path. Unique among its siblings. */
  id: string;
  name: string;
  /** One line, shown on the box in the picture. */
  short: string;
  /** Shown in the side panel. One string for each paragraph. */
  body: string[];
  /** Column and row in the picture, from 0. Phones show the nodes in list order. */
  at: [col: number, row: number];
  /** `outside` is a person or a service we don't run. `store` holds data. */
  kind?: 'outside' | 'store';
  code?: CodeRef[];
  /** Spec section IDs, such as CORE-003. */
  specs?: string[];
  tests?: string[];
  docs?: { label: string; file: string }[];
  /** Why it is built this way, with the decision record that says so. */
  why?: { text: string; decision: string };
  children?: Node[];
  /** Arrows between this node's children. */
  edges?: Edge[];
  /** Where going one level deeper leads when the node has no children of its own. */
  deeper?: string;
  /** True while only some of the children are drawn. */
  partial?: boolean;
};

/** `from` and `to` are paths. At level 2 they may reach into another level 1 box. */
export type Edge = { from: string; to: string; label: string };

export type View = {
  at: string;
  text: string;
  /** Level 4 only: text on the lines that level 5 points out. */
  mark?: string[];
};

/** A step says what happens at each level it is worth telling at, and where to look. */
export type Step = {
  id: string;
  title: string;
  /** For each level: the node to highlight and what to say about it. A level left out skips the step. */
  views: Partial<Record<Depth, View>>;
};

export type Walkthrough = {
  id: string;
  name: string;
  summary: string;
  steps: Step[];
};
