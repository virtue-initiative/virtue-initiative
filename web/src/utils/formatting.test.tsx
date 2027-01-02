// NO-SPEC: how a string's bold and line breaks are drawn. The words come from text/.
import { render } from '@testing-library/preact';
import { describe, expect, it } from 'vitest';
import { plainText } from './formatting';

const TEXT = '\uE000Note:\uE001 one\uE006two \uE004three\uE005';

describe('formatting characters (NO-SPEC)', () => {
  it('become elements in the page and vanish from attributes', () => {
    const { container } = render(
      <p title={TEXT}>
        {TEXT} <span>{'plain'}</span>
      </p>,
    );
    const p = container.querySelector('p')!;
    expect(p.innerHTML).toBe('<strong>Note:</strong> one<br>two <em>three</em> <span>plain</span>');
    expect(p.getAttribute('title')).toBe('Note: one\ntwo three');
    expect(plainText(TEXT)).toBe('Note: one\ntwo three');
  });
});
