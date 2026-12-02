import Anthropic from '@anthropic-ai/sdk';

import {
  createAnthropicClient,
  maxRetries,
  timeoutMs,
} from './anthropic-client.ts';

describe('createAnthropicClient', () => {
  it('gives up sooner than the SDK would, since a visitor is waiting', () => {
    const client = createAnthropicClient('sk-ant-test');

    expect({
      isClient: client instanceof Anthropic,
      timeout: (client as Anthropic).timeout,
      maxRetries: (client as Anthropic).maxRetries,
    }).toEqual({ isClient: true, timeout: timeoutMs, maxRetries });
  });
});
