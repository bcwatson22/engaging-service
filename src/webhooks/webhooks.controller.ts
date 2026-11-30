import {
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';

import { AskIndexService } from '../ask/ask-index.service.ts';
import { RenderService } from '../render/render.service';
import { SignatureGuard } from './signature.guard';

type Accepted = { jobIds: string[] };

@Controller('webhooks')
export class WebhooksController {
  constructor(
    private readonly render: RenderService,
    private readonly askIndex: AskIndexService,
  ) {}

  /* Every artifact, because a publish changes the content all of them are
     derived from. Not forced: each job waits for the site to finish
     revalidating before its pages are captured.

     Hygraph is configured to call this only for the CV model.

     The ask index follows the CV too. That only schedules its first try, so
     the response is neither delayed nor changed by it, and a failure there
     is logged by the index rather than surfaced to Hygraph. */
  @Post('hygraph')
  @UseGuards(SignatureGuard)
  @HttpCode(HttpStatus.ACCEPTED)
  async hygraph(): Promise<Accepted> {
    this.askIndex.afterPublish();

    return { jobIds: await this.render.enqueueAll() };
  }
}

export type { Accepted };
