import { BadRequestException, HttpStatus } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { SecretGuard } from '../render/secret.guard';
import { AskIndexService } from './ask-index.service.ts';
import { AskController, accepted } from './ask.controller.ts';

const setup = async () => {
  const start = vi.fn<(force: boolean) => void>();

  const module = await Test.createTestingModule({
    controllers: [AskController],
    providers: [{ provide: AskIndexService, useValue: { start } }],
  })
    .overrideGuard(SecretGuard)
    .useValue({ canActivate: () => true })
    .compile();

  return { controller: module.get(AskController), start };
};

describe('AskController', () => {
  beforeEach(() => vi.clearAllMocks());

  it('accepts a rebuild', async () => {
    const { controller } = await setup();

    expect(controller.reindex({})).toEqual(accepted);
  });

  it('starts an ordinary run by default', async () => {
    const { controller, start } = await setup();

    controller.reindex(undefined);

    expect(start).toHaveBeenNthCalledWith(1, false);
  });

  it('starts a forced run when asked', async () => {
    const { controller, start } = await setup();

    controller.reindex({ force: true });

    expect(start).toHaveBeenNthCalledWith(1, true);
  });

  it.each([
    ['force is not a boolean', { force: 'yes' }],
    ['the body carries anything else', { force: true, scope: 'cv' }],
  ])('refuses a body where %s', async (_label, body) => {
    const { controller } = await setup();

    expect(() => controller.reindex(body)).toThrow(
      expect.objectContaining({ status: HttpStatus.BAD_REQUEST }),
    );
  });

  it('starts nothing when the body is refused', async () => {
    const { controller, start } = await setup();

    expect(() => controller.reindex({ force: 'yes' })).toThrow(
      BadRequestException,
    );
    expect(start).not.toHaveBeenCalled();
  });
});
