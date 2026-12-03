import type Anthropic from '@anthropic-ai/sdk';

import {
  type AnswerEvent,
  type StreamClient,
  answer,
  declineText,
  effort,
  isAllowedUrl,
  maxTokens,
  model,
  promptChars,
  systemPrompt,
} from './answer.ts';
import type { Hit } from './retrieve.ts';

const siteUrl = 'https://www.engaging.engineering';

const hit = (overrides: Partial<Hit> = {}): Hit => ({
  id: 'cv:pets-at-home/principal-product-engineer-2024-10:0',
  sourceKey: 'cv:pets-at-home/principal-product-engineer-2024-10',
  score: 0.71,
  title: 'CV: Principal Product Engineer at Pets at Home (Handforth)',
  url: `${siteUrl}/cv#pets-at-home-principal-product-engineer-2024-10`,
  text: 'Billy Watson, CV: Principal Product Engineer at Pets at Home\n\n- Promoted to lead 15 engineers',
  ...overrides,
});

const textDelta = (text: string): Anthropic.MessageStreamEvent =>
  ({
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'text_delta', text },
  }) as Anthropic.MessageStreamEvent;

const citationDelta = (
  source: string,
  title = 'CV: Principal Product Engineer at Pets at Home (Handforth)',
): Anthropic.MessageStreamEvent =>
  ({
    type: 'content_block_delta',
    index: 0,
    delta: {
      type: 'citations_delta',
      citation: {
        type: 'search_result_location',
        cited_text: '- Promoted to lead 15 engineers',
        source,
        title,
        search_result_index: 0,
        start_block_index: 0,
        end_block_index: 1,
      },
    },
  }) as Anthropic.MessageStreamEvent;

const usage: Anthropic.Usage = {
  input_tokens: 4800,
  output_tokens: 320,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 380,
} as Anthropic.Usage;

const message = (stopReason: Anthropic.StopReason): Anthropic.Message =>
  ({ stop_reason: stopReason, usage }) as Anthropic.Message;

/* A stream that replays `events`, then settles finalMessage with
   `stopReason`. */
const setup = ({
  events = [textDelta('Billy led 15 engineers.'), citationDelta(hit().url)],
  stopReason = 'end_turn' as Anthropic.StopReason,
} = {}) => {
  const stream = vi
    .fn<StreamClient['messages']['stream']>()
    .mockImplementation(() => ({
      async *[Symbol.asyncIterator]() {
        yield* events;
      },
      finalMessage: async () => message(stopReason),
    }));

  return { client: { messages: { stream } }, stream };
};

const collect = async (
  client: StreamClient,
  options: { signal?: AbortSignal } = {},
): Promise<{ events: AnswerEvent[]; final: Anthropic.Message }> => {
  const generator = answer(client, 'Has Billy led teams?', [hit()], {
    siteUrl,
    ...options,
  });
  const events: AnswerEvent[] = [];

  for (;;) {
    const next = await generator.next();

    if (next.done) return { events, final: next.value };

    events.push(next.value);
  }
};

describe('answer', () => {
  it('streams the answer, then its citations, then done', async () => {
    const { client } = setup();

    await expect(collect(client)).resolves.toMatchObject({
      events: [
        { type: 'delta', text: 'Billy led 15 engineers.' },
        {
          type: 'citation',
          title: 'CV: Principal Product Engineer at Pets at Home (Handforth)',
          url: hit().url,
        },
        { type: 'done' },
      ],
    });
  });

  it('returns the final message, for settling the spend', async () => {
    const { client } = setup();

    const { final } = await collect(client);

    expect(final.usage).toBe(usage);
  });

  it('asks Opus 5.5 at low effort, capped, with the system prompt cached', async () => {
    const { client, stream } = setup();
    const signal = new AbortController().signal;

    await collect(client, { signal });

    expect(stream).toHaveBeenNthCalledWith(
      1,
      {
        model,
        max_tokens: maxTokens,
        output_config: { effort },
        system: [
          {
            type: 'text',
            text: systemPrompt,
            cache_control: { type: 'ephemeral' },
          },
        ],
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'search_result',
                source: hit().url,
                title: hit().title,
                content: [{ type: 'text', text: hit().text }],
                citations: { enabled: true },
              },
              {
                type: 'text',
                text: "A visitor's question:\n<question>\nHas Billy led teams?\n</question>",
              },
            ],
          },
        ],
      },
      { signal },
    );
  });

  /* Only the answer eval ever chooses; visitors get the default. */
  it('asks another model when one is chosen', async () => {
    const { client, stream } = setup();
    const generator = answer(client, 'Has Billy led teams?', [hit()], {
      siteUrl,
      model: 'claude-haiku-5-5',
    });

    while (!(await generator.next()).done);

    expect(stream.mock.calls[0][0].model).toBe('claude-haiku-5-5');
  });

  it('cites each source once, however many passages of it were cited', async () => {
    const { client } = setup({
      events: [citationDelta(hit().url), citationDelta(hit().url)],
    });

    const { events } = await collect(client);

    expect(events.filter(({ type }) => type === 'citation')).toHaveLength(1);
  });

  /* The URLs come from the index, but nothing should put any other link in
     front of a visitor. */
  it("drops a citation to anywhere but the site or Billy's repos", async () => {
    const { client } = setup({
      events: [citationDelta('https://example.com/phishing')],
    });

    const { events } = await collect(client);

    expect(events).toEqual([{ type: 'done' }]);
  });

  it('ignores citations of other kinds', async () => {
    const { client } = setup({
      events: [
        {
          type: 'content_block_delta',
          index: 0,
          delta: {
            type: 'citations_delta',
            citation: {
              type: 'char_location',
              cited_text: 'x',
              document_index: 0,
              document_title: null,
              start_char_index: 0,
              end_char_index: 1,
              file_id: null,
            },
          },
        } as Anthropic.MessageStreamEvent,
      ],
    });

    const { events } = await collect(client);

    expect(events).toEqual([{ type: 'done' }]);
  });

  it('ignores thinking and every other event', async () => {
    const { client } = setup({
      events: [
        { type: 'message_start' } as Anthropic.MessageStreamEvent,
        {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'thinking_delta', thinking: '' },
        } as Anthropic.MessageStreamEvent,
      ],
    });

    const { events } = await collect(client);

    expect(events).toEqual([{ type: 'done' }]);
  });

  it('gives a citation with no title an empty one', async () => {
    const { client } = setup({
      events: [
        {
          ...citationDelta(hit().url),
          delta: {
            type: 'citations_delta',
            citation: {
              type: 'search_result_location',
              cited_text: '-',
              source: hit().url,
              title: null,
              search_result_index: 0,
              start_block_index: 0,
              end_block_index: 1,
            },
          },
        } as Anthropic.MessageStreamEvent,
      ],
    });

    const { events } = await collect(client);

    expect(events[0]).toEqual({ type: 'citation', title: '', url: hit().url });
  });

  /* A refusal can arrive after part of the answer has streamed. */
  it('replaces a refused answer with a short decline', async () => {
    const { client } = setup({ stopReason: 'refusal' });

    const { events } = await collect(client);

    expect(events.slice(-3)).toEqual([
      { type: 'reset' },
      { type: 'delta', text: declineText },
      { type: 'done' },
    ]);
  });

  it('withdraws an answer that hit the token ceiling, rather than showing it cut off', async () => {
    const { client } = setup({ stopReason: 'max_tokens' });

    const { events } = await collect(client);

    expect(events.slice(-2)).toEqual([
      { type: 'reset' },
      { type: 'error', reason: 'failed' },
    ]);
  });

  it('rejects when the API call fails', async () => {
    const stream = vi
      .fn<StreamClient['messages']['stream']>()
      .mockImplementation(() => ({
        [Symbol.asyncIterator]: () => ({
          next: async () => Promise.reject(new Error('overloaded')),
        }),
        finalMessage: async () => message('end_turn'),
      }));

    await expect(collect({ messages: { stream } })).rejects.toThrow(
      'overloaded',
    );
  });
});

describe('the request', () => {
  /* The API rejects a search result with empty text. */
  it('leaves out a hit that came back without its text', async () => {
    const { client, stream } = setup();

    const generator = answer(
      client,
      'Has Billy led teams?',
      [hit(), hit({ text: undefined })],
      { siteUrl },
    );

    while (!(await generator.next()).done);

    expect(stream.mock.calls[0][0].messages[0].content).toHaveLength(2);
  });
});

describe('isAllowedUrl', () => {
  it.each([
    [siteUrl, true],
    [`${siteUrl}/cv#absurd-lead-front-end-developer-2021-07`, true],
    ['https://github.com/bcwatson22/engaging/pull/26', true],
    ['https://www.engaging.engineering.example.com/cv', false],
    ['https://github.com/someone-else/engaging', false],
  ])('treats %s as allowed: %s', (url, expected) => {
    expect(isAllowedUrl(url, siteUrl)).toBe(expected);
  });
});

describe('promptChars', () => {
  it('counts the system prompt, the question and every hit', () => {
    expect(promptChars('Hi?', [hit()])).toBe(
      systemPrompt.length +
        3 +
        hit().title.length +
        hit().url.length +
        (hit().text ?? '').length,
    );
  });

  it('counts a hit without text as nothing more than its title and url', () => {
    const bare = hit({ text: undefined });

    expect(promptChars('Hi?', [bare])).toBe(
      systemPrompt.length + 3 + bare.title.length + bare.url.length,
    );
  });
});

describe('the system prompt', () => {
  /* Billy's rule for everything he publishes, answers included. */
  it('uses no em dashes, so it does not teach them', () => {
    /* Built from its code point, so this file holds no em dash itself. */
    expect(systemPrompt.includes(String.fromCharCode(0x2014))).toBe(false);
  });
});
