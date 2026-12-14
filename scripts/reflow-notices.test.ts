import { describe, expect, test } from 'bun:test';
import { reflowNotices } from './reflow-notices';

const lines = (...l: string[]) => l.join('\n');

describe('reflowNotices', () => {
  test('CLIENT-038 joins the lines of a paragraph with single spaces', () => {
    const mit = lines(
      'Permission is hereby granted, free of charge, to any person obtaining a copy',
      'of this software and associated documentation files (the "Software"), to deal',
      'in the Software without restriction.',
      '',
      'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR',
      'IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY.',
    );
    expect(reflowNotices(mit)).toBe(
      lines(
        'Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction.',
        '',
        'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY.',
      ),
    );
  });

  test('CLIENT-038 keeps blank lines and rule lines', () => {
    const text = lines(
      '='.repeat(80),
      'Rust crates (232)',
      '',
      'one',
      'two',
      '-'.repeat(80),
      'three',
    );
    expect(reflowNotices(text)).toBe(
      lines('='.repeat(80), 'Rust crates (232)', '', 'one two', '-'.repeat(80), 'three'),
    );
  });

  test('CLIENT-038 keeps list items on their own lines and joins their wrapped lines', () => {
    const text = lines(
      'Used by:',
      '- aho-corasick 1.1.3: https://crates.io/crates/aho-corasick/1.1.3',
      '- anyhow 1.0.0: https://crates.io/crates/anyhow/1.0.0',
      '1. Definitions.',
      '(a) You must give recipients a copy of this',
      'License; and',
      '(b) You must cause modified files to carry notices.',
      '  * nested item that wraps',
      '    onto a second line',
    );
    expect(reflowNotices(text)).toBe(
      lines(
        'Used by:',
        '- aho-corasick 1.1.3: https://crates.io/crates/aho-corasick/1.1.3',
        '- anyhow 1.0.0: https://crates.io/crates/anyhow/1.0.0',
        '1. Definitions.',
        '(a) You must give recipients a copy of this License; and',
        '(b) You must cause modified files to carry notices.',
        '  * nested item that wraps onto a second line',
      ),
    );
  });

  test('CLIENT-038 keeps copyright lines, headers and lines ending in a colon apart', () => {
    const apache = lines(
      'Copyright 2015 The Authors',
      'Copyright 2016 Other Authors',
      '',
      'Licensed under the Apache License, Version 2.0 (the "License");',
      'you may not use this file except in compliance with the License.',
      'You may obtain a copy of the License at',
      '',
      '    http://www.apache.org/licenses/LICENSE-2.0',
      '',
      'Unless required by applicable law or agreed to in writing, software',
      'distributed under the License is distributed on an "AS IS" BASIS.',
    );
    expect(reflowNotices(apache)).toBe(
      lines(
        'Copyright 2015 The Authors',
        'Copyright 2016 Other Authors',
        '',
        'Licensed under the Apache License, Version 2.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at',
        '',
        '    http://www.apache.org/licenses/LICENSE-2.0',
        '',
        'Unless required by applicable law or agreed to in writing, software distributed under the License is distributed on an "AS IS" BASIS.',
      ),
    );
    expect(
      reflowNotices(
        lines(
          'foo 1.0',
          'License: MIT',
          'Source: https://x.test',
          'Permission is',
          'granted:',
          'next line',
        ),
      ),
    ).toBe(
      lines(
        'foo 1.0',
        'License: MIT',
        'Source: https://x.test Permission is granted:',
        'next line',
      ),
    );
  });

  test('CLIENT-038 reflows a bare fence around prose and keeps code fences as they are', () => {
    const text = lines(
      'Its license file reads:',
      '',
      '```',
      'MIT License',
      '',
      'Permission is hereby granted, free of charge,',
      'to any person obtaining a copy',
      '```',
      '',
      '```rust',
      'let a = 1;',
      'let b = 2;',
      '```',
      '```',
      'fn main() {',
      '    run();',
      '}',
      '```',
    );
    expect(reflowNotices(text)).toBe(
      lines(
        'Its license file reads:',
        '',
        '```',
        'MIT License',
        '',
        'Permission is hereby granted, free of charge, to any person obtaining a copy',
        '```',
        '',
        '```rust',
        'let a = 1;',
        'let b = 2;',
        '```',
        '```',
        'fn main() {',
        '    run();',
        '}',
        '```',
      ),
    );
  });

  test('CLIENT-038 leaves tables and tab-indented code alone, and joins an indented paragraph', () => {
    const text = lines(
      '| a | b |',
      '|---|---|',
      '| 1 | 2 |',
      '',
      '\tcode();',
      '\tmore();',
      '',
      '                         Apache License',
      '                   Version 2.0, January 2004',
      '',
      '      "License" shall mean the terms and conditions for use, reproduction,',
      '      and distribution as defined by Sections 1 through 9 of this document.',
    );
    expect(reflowNotices(text)).toBe(
      lines(
        '| a | b |',
        '|---|---|',
        '| 1 | 2 |',
        '',
        '\tcode();',
        '\tmore();',
        '',
        '                         Apache License',
        '                   Version 2.0, January 2004',
        '',
        '      "License" shall mean the terms and conditions for use, reproduction, and distribution as defined by Sections 1 through 9 of this document.',
      ),
    );
  });

  test('CLIENT-038 adds a space at a hyphenated line end and trims leading spaces', () => {
    expect(reflowNotices(lines('non-', ' infringement of the', ' rights'))).toBe(
      'non- infringement of the rights',
    );
  });
});
