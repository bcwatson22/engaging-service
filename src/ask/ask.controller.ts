import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';

import { SecretGuard } from '../render/secret.guard';
import { AskIndexService } from './ask-index.service.ts';

/* force deletes stale chunks even from a source that has shrunk to less than
   half its indexed size, which a scheduled run refuses to do (see planSource
   in sync.ts). For after a deliberate cut, never for routine use. */
const reindexSchema = z.object({ force: z.boolean().optional() }).strict();

type Accepted = { accepted: true };

const accepted: Accepted = { accepted: true };

@Controller('ask')
export class AskController {
  constructor(private readonly askIndex: AskIndexService) {}

  /* A full rebuild by hand, behind the same shared secret as the manual
     render trigger: the same operator, doing the same kind of maintenance.

     202 and an immediate answer, as POST /render gives: a full run takes
     longer than a caller should wait, and what it did goes to the log and the
     run record. The guard sits on this route rather than the controller,
     because POST /ask itself will be public. */
  @Post('reindex')
  @UseGuards(SecretGuard)
  @HttpCode(HttpStatus.ACCEPTED)
  reindex(@Body() body: unknown): Accepted {
    const result = reindexSchema.safeParse(body ?? {});

    if (!result.success)
      throw new BadRequestException({
        fields: result.error.issues.map(({ path }) => path.join('.')),
      });

    this.askIndex.start(result.data.force ?? false);

    return accepted;
  }
}

export { accepted };
export type { Accepted };
