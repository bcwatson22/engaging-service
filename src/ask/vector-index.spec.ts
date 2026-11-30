import { Index } from '@upstash/vector';

import { createVectorIndex } from './vector-index.ts';

describe('createVectorIndex', () => {
  it('connects to the Upstash Vector index it is given', () => {
    expect(
      createVectorIndex(
        'https://eu1-example-vector.upstash.io',
        'vector-token',
      ),
    ).toBeInstanceOf(Index);
  });
});
