import type Anthropic from '@anthropic-ai/sdk';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';

import { AnswerCacheStore, type Lookup } from './answer-cache.store.ts';
import {
  type AnswerEvent,
  type StreamClient,
  answer,
  maxTokens,
  promptChars,
} from './answer.ts';
import { anthropicClient } from './anthropic-client.ts';
import { AskLimitsStore } from './ask-limits.store.ts';
import { AskService, maxConcurrent } from './ask.service.ts';
import { costOf, reservationFor } from './cost.ts';
import { type Hit, type QueryClient, retrieve } from './retrieve.ts';
import { type Reservation, SpendStore } from './spend.store.ts';
import { vectorIndex } from './vector-index.ts';

vi.mock('./retrieve.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./retrieve.ts')>()),
  retrieve: vi.fn<typeof import('./retrieve.ts').retrieve>(),
}));
vi.mock('./answer.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./answer.ts')>()),
  answer: vi.fn<typeof import('./answer.ts').answer>(),
}));

const question = 'Has Billy led teams?';
const address = '81.2.69.142';
const siteUrl = 'https://www.engaging.engineering';

const hits: Hit[] = [
  {
    id: 'cv:pets-at-home/principal-product-engineer-2024-10:0',
    sourceKey: 'cv:pets-at-home/principal-product-engineer-2024-10',
    score: 0.71,
    title: 'CV: Principal Product Engineer at Pets at Home (Handforth)',
    url: `${siteUrl}/cv#pets-at-home-principal-product-engineer-2024-10`,
    text: '- Promoted to lead 15 engineers',
  },
];

const usage = {
  input_tokens: 4800,
  output_tokens: 320,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 380,
} as Anthropic.Usage;

const streamed: AnswerEvent[] = [
  { type: 'delta', text: 'Billy led 15 engineers.' },
  { type: 'citation', title: hits[0].title, url: hits[0].url },
  { type: 'done' },
];

/* An answer that yields `events`, then either returns a final message or
   throws `failure` part-way. */
const answerOf = (
  events: AnswerEvent[],
  failure?: Error,
  stopReason: Anthropic.StopReason = 'end_turn',
) =>
  async function* fake(): AsyncGenerator<AnswerEvent, Anthropic.Message> {
    yield* events;

    if (failure) throw failure;

    return { usage, stop_reason: stopReason } as Anthropic.Message;
  };

const example = "How does this site's CV PDF get rendered?";

const setup = async ({
  enabled = true,
  allowed = true,
  reservation = {
    granted: true,
    day: '2026-11-30',
    amount: 84_000,
  } as Reservation,
  events = streamed,
  failure = undefined as Error | undefined,
  retrieval = undefined as Error | undefined,
  stopReason = 'end_turn' as Anthropic.StopReason,
  lookup = { hit: false, version: '7' } as Lookup,
} = {}) => {
  const allows = vi
    .fn<(address: string) => Promise<boolean>>()
    .mockResolvedValue(allowed);
  const reserve = vi
    .fn<(amount: number) => Promise<Reservation>>()
    .mockResolvedValue(reservation);
  const settle = vi
    .fn<
      (
        reservation: { day: string; amount: number },
        actual: number,
      ) => Promise<void>
    >()
    .mockResolvedValue();

  if (retrieval) vi.mocked(retrieve).mockRejectedValue(retrieval);
  else vi.mocked(retrieve).mockResolvedValue(hits);

  vi.mocked(answer).mockImplementation(answerOf(events, failure, stopReason));

  const cacheLookup = vi
    .fn<(id: string) => Promise<Lookup>>()
    .mockResolvedValue(lookup);
  const cacheStore = vi
    .fn<(id: string, version: string, events: AnswerEvent[]) => Promise<void>>()
    .mockResolvedValue();

  const config = { ASK_ENABLED: enabled, SITE_URL: siteUrl };
  const index: QueryClient = { query: vi.fn<QueryClient['query']>() };
  const claude: StreamClient = {
    messages: { stream: vi.fn<StreamClient['messages']['stream']>() },
  };

  const module = await Test.createTestingModule({
    providers: [
      AskService,
      { provide: vectorIndex, useValue: index },
      { provide: anthropicClient, useValue: claude },
      { provide: AskLimitsStore, useValue: { allows } },
      { provide: SpendStore, useValue: { reserve, settle } },
      {
        provide: AnswerCacheStore,
        useValue: { lookup: cacheLookup, store: cacheStore },
      },
      {
        provide: ConfigService,
        useValue: { get: (key: keyof typeof config) => config[key] },
      },
    ],
  }).compile();

  return {
    service: module.get(AskService),
    allows,
    reserve,
    settle,
    cacheLookup,
    cacheStore,
    index,
    claude,
  };
};

const drain = async (
  events: AsyncGenerator<AnswerEvent>,
): Promise<AnswerEvent[]> => {
  const seen: AnswerEvent[] = [];

  for await (const event of events) seen.push(event);

  return seen;
};

const signal = new AbortController().signal;

describe('AskService', () => {
  beforeEach(() => vi.clearAllMocks());

  describe('prepare', () => {
    it('answers nothing while the kill switch is off', async () => {
      const { service } = await setup({ enabled: false });

      await expect(service.prepare(question, address, signal)).resolves.toEqual(
        {
          ok: false,
          reason: 'disabled',
        },
      );
    });

    /* The cheapest check goes first. */
    it('checks nothing else while the kill switch is off', async () => {
      const { service, allows } = await setup({ enabled: false });

      await service.prepare(question, address, signal);

      expect(allows).not.toHaveBeenCalled();
    });

    it('turns away a visitor over their limits', async () => {
      const { service } = await setup({ allowed: false });

      await expect(service.prepare(question, address, signal)).resolves.toEqual(
        {
          ok: false,
          reason: 'limited',
        },
      );
    });

    it("counts the question against the visitor's address", async () => {
      const { service, allows } = await setup();

      await service.prepare(question, address, signal);

      expect(allows).toHaveBeenNthCalledWith(1, address);
    });

    it('turns a question away while the machine is answering its limit', async () => {
      const { service } = await setup();

      for (let index = 0; index < maxConcurrent; index += 1)
        await service.prepare(question, address, signal);

      await expect(service.prepare(question, address, signal)).resolves.toEqual(
        {
          ok: false,
          reason: 'limited',
        },
      );
    });

    it('frees a slot once an answer finishes', async () => {
      const { service } = await setup();
      const first = await service.prepare(question, address, signal);

      for (let index = 1; index < maxConcurrent; index += 1)
        await service.prepare(question, address, signal);

      if (first.ok) await drain(first.events);

      await expect(
        service.prepare(question, address, signal),
      ).resolves.toMatchObject({
        ok: true,
      });
    });

    it('retrieves the chunks with their text', async () => {
      const { service, index } = await setup();

      await service.prepare(question, address, signal);

      expect(retrieve).toHaveBeenNthCalledWith(1, index, question, {
        withText: true,
      });
    });

    it('reserves the most the answer could cost', async () => {
      const { service, reserve } = await setup();

      await service.prepare(question, address, signal);

      expect(reserve).toHaveBeenNthCalledWith(
        1,
        reservationFor(promptChars(question, hits), maxTokens),
      );
    });

    it('switches off for the day once the spend cap is reached', async () => {
      const { service } = await setup({
        reservation: { granted: false, firstTrip: true },
      });

      await expect(service.prepare(question, address, signal)).resolves.toEqual(
        {
          ok: false,
          reason: 'disabled',
        },
      );
    });

    it('frees the slot when the cap turns a question away', async () => {
      const { service } = await setup({
        reservation: { granted: false, firstTrip: false },
      });

      for (let index = 0; index <= maxConcurrent; index += 1)
        await service.prepare(question, address, signal);

      await expect(service.prepare(question, address, signal)).resolves.toEqual(
        {
          ok: false,
          reason: 'disabled',
        },
      );
    });

    it('fails a question whose retrieval failed', async () => {
      const { service } = await setup({ retrieval: new Error('Upstash 503') });

      await expect(service.prepare(question, address, signal)).resolves.toEqual(
        {
          ok: false,
          reason: 'failed',
        },
      );
    });

    it('fails a question whose retrieval threw something other than an Error', async () => {
      const { service } = await setup();

      vi.mocked(retrieve).mockRejectedValue('socket hang up');

      await expect(service.prepare(question, address, signal)).resolves.toEqual(
        {
          ok: false,
          reason: 'failed',
        },
      );
    });

    it('frees the slot when retrieval fails', async () => {
      const { service, reserve } = await setup({
        retrieval: new Error('Upstash 503'),
      });

      for (let index = 0; index <= maxConcurrent; index += 1)
        await service.prepare(question, address, signal);

      expect(reserve).not.toHaveBeenCalled();
      expect(vi.mocked(retrieve)).toHaveBeenCalledTimes(maxConcurrent + 1);
    });
  });

  describe('the answer', () => {
    it("streams the answer's events", async () => {
      const { service } = await setup();
      const prepared = await service.prepare(question, address, signal);

      await expect(prepared.ok ? drain(prepared.events) : []).resolves.toEqual(
        streamed,
      );
    });

    it("asks for the answer with the site URL and the visitor's signal", async () => {
      const { service, claude } = await setup();
      const prepared = await service.prepare(question, address, signal);

      if (prepared.ok) await drain(prepared.events);

      expect(answer).toHaveBeenNthCalledWith(1, claude, question, hits, {
        siteUrl,
        signal,
      });
    });

    it('settles the spend to what the answer cost', async () => {
      const { service, settle } = await setup();
      const prepared = await service.prepare(question, address, signal);

      if (prepared.ok) await drain(prepared.events);

      expect(settle).toHaveBeenNthCalledWith(
        1,
        { granted: true, day: '2026-11-30', amount: 84_000 },
        costOf(usage),
      );
    });

    it('settles an answer whose usage reports no cache reads', async () => {
      const { service, settle } = await setup();
      const bare = {
        ...usage,
        cache_read_input_tokens: null,
      } as Anthropic.Usage;

      vi.mocked(answer).mockImplementation(async function* fake() {
        yield { type: 'done' } as AnswerEvent;

        return { usage: bare, stop_reason: 'end_turn' } as Anthropic.Message;
      });

      const prepared = await service.prepare(question, address, signal);

      if (prepared.ok) await drain(prepared.events);

      expect(settle.mock.calls[0][1]).toBe(costOf(bare));
    });

    /* With no usage to settle against, the whole reservation stands. */
    it('withdraws a half-streamed answer and keeps the reservation when the call fails', async () => {
      const { service, settle } = await setup({
        events: [{ type: 'delta', text: 'Billy led' }],
        failure: new Error('This operation was aborted'),
      });
      const prepared = await service.prepare(question, address, signal);
      const events = prepared.ok ? await drain(prepared.events) : [];

      expect({ events, settled: settle.mock.calls.length }).toEqual({
        events: [
          { type: 'delta', text: 'Billy led' },
          { type: 'reset' },
          { type: 'error', reason: 'failed' },
        ],
        settled: 0,
      });
    });

    it('frees its slot when the call fails', async () => {
      const { service } = await setup({ failure: new Error('overloaded') });

      for (let index = 0; index < maxConcurrent; index += 1) {
        const prepared = await service.prepare(question, address, signal);

        if (prepared.ok) await drain(prepared.events);
      }

      await expect(
        service.prepare(question, address, signal),
      ).resolves.toMatchObject({
        ok: true,
      });
    });
  });

  describe('an example question', () => {
    const cachedAnswer: AnswerEvent[] = [
      { type: 'delta', text: 'Cached.' },
      { type: 'done' },
    ];

    it('replays a cached answer', async () => {
      const { service } = await setup({
        lookup: { hit: true, events: cachedAnswer },
      });
      const prepared = await service.prepare(example, address, signal);

      await expect(prepared.ok ? drain(prepared.events) : []).resolves.toEqual(
        cachedAnswer,
      );
    });

    it('asks nobody for a cached answer', async () => {
      const { service, reserve } = await setup({
        lookup: { hit: true, events: cachedAnswer },
      });

      await service.prepare(example, address, signal);

      expect({
        retrieved: vi.mocked(retrieve).mock.calls.length,
        reserved: reserve.mock.calls.length,
      }).toEqual({ retrieved: 0, reserved: 0 });
    });

    /* A cached answer costs nothing, so the cap need not stop it. */
    it('still serves a cached answer once the spend cap is reached', async () => {
      const { service } = await setup({
        lookup: { hit: true, events: cachedAnswer },
        reservation: { granted: false, firstTrip: false },
      });

      await expect(
        service.prepare(example, address, signal),
      ).resolves.toMatchObject({
        ok: true,
      });
    });

    it("still counts a cached answer against the visitor's limits", async () => {
      const { service } = await setup({
        allowed: false,
        lookup: { hit: true, events: cachedAnswer },
      });

      await expect(service.prepare(example, address, signal)).resolves.toEqual({
        ok: false,
        reason: 'limited',
      });
    });

    it('looks the example up by its id', async () => {
      const { service, cacheLookup } = await setup();

      await service.prepare(example, address, signal);

      expect(cacheLookup).toHaveBeenNthCalledWith(1, 'cv-pdf');
    });

    it('stores a fresh answer as one piece of text, its citations and done', async () => {
      const { service, cacheStore } = await setup();
      const prepared = await service.prepare(example, address, signal);

      if (prepared.ok) await drain(prepared.events);

      expect(cacheStore).toHaveBeenNthCalledWith(1, 'cv-pdf', '7', streamed);
    });

    it('joins the streamed pieces of text into one', async () => {
      const { service, cacheStore } = await setup({
        events: [
          { type: 'delta', text: 'The worker ' },
          { type: 'delta', text: 'is in Go.' },
          { type: 'done' },
        ],
      });
      const prepared = await service.prepare(example, address, signal);

      if (prepared.ok) await drain(prepared.events);

      expect(cacheStore.mock.calls[0][2]).toEqual([
        { type: 'delta', text: 'The worker is in Go.' },
        { type: 'done' },
      ]);
    });

    it.each([
      [
        'was withdrawn',
        {
          events: [
            { type: 'reset' },
            { type: 'delta', text: 'Declined.' },
            { type: 'done' },
          ] as AnswerEvent[],
        },
      ],
      [
        'failed',
        {
          events: [
            { type: 'reset' },
            { type: 'error', reason: 'failed' },
          ] as AnswerEvent[],
        },
      ],
      [
        'stopped for any other reason',
        { stopReason: 'max_tokens' as Anthropic.StopReason },
      ],
      ['was cut off', { failure: new Error('aborted') }],
    ])('stores nothing when the answer %s', async (_label, options) => {
      const { service, cacheStore } = await setup(options);
      const prepared = await service.prepare(example, address, signal);

      if (prepared.ok) await drain(prepared.events);

      expect(cacheStore).not.toHaveBeenCalled();
    });

    it('still finishes the answer when storing it fails', async () => {
      const { service, cacheStore } = await setup();

      cacheStore.mockRejectedValue(new Error('Redis down'));

      const prepared = await service.prepare(example, address, signal);

      await expect(prepared.ok ? drain(prepared.events) : []).resolves.toEqual(
        streamed,
      );
    });

    it('fails a question whose checks could not be made', async () => {
      const { service, cacheLookup } = await setup();

      cacheLookup.mockRejectedValue(new Error('Redis down'));

      await expect(service.prepare(example, address, signal)).resolves.toEqual({
        ok: false,
        reason: 'failed',
      });
    });
  });

  describe("a question of the visitor's own", () => {
    it('is never looked up or stored', async () => {
      const { service, cacheLookup, cacheStore } = await setup();
      const prepared = await service.prepare(question, address, signal);

      if (prepared.ok) await drain(prepared.events);

      expect({
        looked: cacheLookup.mock.calls.length,
        stored: cacheStore.mock.calls.length,
      }).toEqual({ looked: 0, stored: 0 });
    });
  });
});
