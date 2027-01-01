// Draws the bold, italics and line breaks of a string from text/ wherever it lands in the page.
// The generated text module stands a private use character in for each (see docs/text.md), so a
// sentence stays a plain string until Preact makes its element.
import { h, options, type ComponentChildren, type VNode } from 'preact';

const MARKS = /[\uE000-\uE006]/g;
const PART = /([\uE000\uE002\uE004])([^]*?)([\uE001\uE003\uE005])|\uE006/;
const TAGS: Record<string, string> = { '\uE000': 'strong', '\uE002': 'b', '\uE004': 'em' };
// These can hold only text.
const TEXT_ONLY = new Set(['option', 'title', 'textarea']);

/** The text without its formatting, for a place that shows only text. */
export const plainText = (text: string) =>
  text.replace(MARKS, (mark) => (mark === '\uE006' ? '\n' : ''));

function draw(text: string): ComponentChildren {
  const found = PART.exec(text);
  if (!found) return plainText(text);
  const [all, open, words] = found;
  return [
    plainText(text.slice(0, found.index)),
    open ? h(TAGS[open] as 'b', null, draw(words)) : h('br', null),
    draw(text.slice(found.index + all.length)),
  ];
}

function format(child: unknown, textOnly: boolean): unknown {
  if (Array.isArray(child)) return child.map((each) => format(each, textOnly));
  if (typeof child !== 'string' || child.search(MARKS) < 0) return child;
  return textOnly ? plainText(child) : draw(child);
}

const previous = options.vnode;
options.vnode = (vnode: VNode) => {
  if (typeof vnode.type === 'string') {
    const props = vnode.props as Record<string, unknown>;
    for (const name in props) {
      const value = props[name];
      if (name === 'children') props[name] = format(value, TEXT_ONLY.has(vnode.type));
      else if (typeof value === 'string' && value.search(MARKS) >= 0)
        props[name] = plainText(value);
    }
  }
  previous?.(vnode);
};
