import { formatEvent, keepAlive } from './sse.ts';

describe('formatEvent', () => {
  it('names the event and sends the rest as JSON', () => {
    expect(
      formatEvent({
        type: 'citation',
        title: 'CV: Profile',
        url: 'https://www.engaging.engineering/cv',
      }),
    ).toBe(
      'event: citation\ndata: {"title":"CV: Profile","url":"https://www.engaging.engineering/cv"}\n\n',
    );
  });

  it('sends an empty object for an event with nothing else', () => {
    expect(formatEvent({ type: 'reset' })).toBe('event: reset\ndata: {}\n\n');
  });

  /* A raw newline would end the data line early. */
  it('keeps text with newlines on one data line', () => {
    expect(formatEvent({ type: 'delta', text: 'One\n\nTwo' })).toBe(
      'event: delta\ndata: {"text":"One\\n\\nTwo"}\n\n',
    );
  });
});

describe('keepAlive', () => {
  it('is a comment, which every SSE reader ignores', () => {
    expect(keepAlive).toMatch(/^:/);
  });
});
