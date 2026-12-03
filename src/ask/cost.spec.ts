import type Anthropic from '@anthropic-ai/sdk';

import {
  charsPerToken,
  costOf,
  dailyCapMicros,
  microsPerToken,
  pricesFor,
  reservationFor,
} from './cost.ts';

const usage = (overrides: Partial<Anthropic.Usage> = {}): Anthropic.Usage =>
  ({
    input_tokens: 0,
    output_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    ...overrides,
  }) as Anthropic.Usage;

describe('costOf', () => {
  it('prices a typical answer', () => {
    /* About $0.034, the figure phase 0 planned around. */
    expect(costOf(usage({ input_tokens: 5000, output_tokens: 700 }))).toBe(
      5000 * microsPerToken.input + 700 * microsPerToken.output,
    );
  });

  it('prices cache writes and reads at their own rates', () => {
    expect(
      costOf(
        usage({
          cache_creation_input_tokens: 1000,
          cache_read_input_tokens: 1000,
        }),
      ),
    ).toBe(1000 * microsPerToken.cacheWrite + 1000 * microsPerToken.cacheRead);
  });

  it('reads missing cache counts as none', () => {
    expect(
      costOf(
        usage({
          input_tokens: 10,
          cache_creation_input_tokens: null,
          cache_read_input_tokens: null,
        }),
      ),
    ).toBe(10 * microsPerToken.input);
  });

  it('rounds a fraction of a micro-dollar up', () => {
    expect(costOf(usage({ cache_read_input_tokens: 1 }))).toBe(1);
  });
});

describe("costOf at another model's prices", () => {
  it.each([
    ['claude-sonnet-5-5', 2 * 5000 + 10 * 700],
    ['claude-haiku-5-5', 0.1 * 5000 + 0.5 * 700],
  ] as const)('prices an answer from %s', (model, expected) => {
    expect(
      costOf(
        usage({ input_tokens: 5000, output_tokens: 700 }),
        pricesFor[model],
      ),
    ).toBe(Math.ceil(expected));
  });

  it("prices visitors' answers at Opus 5.5's rates", () => {
    expect(microsPerToken).toBe(pricesFor['claude-opus-5-5']);
  });
});

describe('reservationFor', () => {
  it('counts every prompt character as input and the whole ceiling as output', () => {
    expect(reservationFor(30, 2000)).toBe(
      (30 / charsPerToken) * microsPerToken.input +
        2000 * microsPerToken.output,
    );
  });

  /* The worst case phase 3 left: fifteen 2,000-character chunks. */
  it('keeps the worst case under ten cents, so the cap covers at least 15 answers', () => {
    const worst = reservationFor(4000 + 15 * 2200 + 300, 2000);

    expect({
      worst: worst < 100_000,
      answers: Math.floor(dailyCapMicros / worst) >= 15,
    }).toEqual({
      worst: true,
      answers: true,
    });
  });
});
