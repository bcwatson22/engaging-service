import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpException,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';

import { addressHeader, unknownAddress } from '../contact/contact.controller';
import { SecretGuard } from '../render/secret.guard';
import { AskIndexService } from './ask-index.service.ts';
import { AskService, type Rejection } from './ask.service.ts';
import { formatEvent, keepAlive } from './sse.ts';

/* Trimmed, then 3 to 300 characters. The site's field enforces the same
   limits with maxlength. Unknown fields are refused rather than ignored, so
   a caller cannot smuggle extra instructions in alongside. */
const minQuestion = 3;
const maxQuestion = 300;

const askSchema = z
  .object({ question: z.string().trim().min(minQuestion).max(maxQuestion) })
  .strict();

/* Refusals are plain HTTP answers sent before any stream opens, so the site
   can tell them apart without reading a stream. */
const statusFor: Record<Rejection, HttpStatus> = {
  limited: HttpStatus.TOO_MANY_REQUESTS,
  disabled: HttpStatus.SERVICE_UNAVAILABLE,
  failed: HttpStatus.BAD_GATEWAY,
};

/* Fifteen seconds between keep-alive comments until the first event, well
   inside Fly's 60-second idle timeout. */
const keepAliveMs = 15_000;

/* Only what is used, declared locally rather than pulling in
   @types/express, as SecretGuard and ContactController do. */
type IncomingRequest = {
  headers: Record<string, string | string[] | undefined>;
};

type EventStreamResponse = {
  status: (code: number) => EventStreamResponse;
  setHeader: (name: string, value: string) => void;
  flushHeaders: () => void;
  write: (chunk: string) => boolean;
  end: () => void;
  on: (event: 'close', listener: () => void) => void;
  writableEnded: boolean;
};

/* force deletes stale chunks even from a source that has shrunk to less than
   half its indexed size, which a scheduled run refuses to do (see planSource
   in sync.ts). For after a deliberate cut, never for routine use. */
const reindexSchema = z.object({ force: z.boolean().optional() }).strict();

type Accepted = { accepted: true };

const accepted: Accepted = { accepted: true };

@Controller('ask')
export class AskController {
  constructor(
    private readonly askIndex: AskIndexService,
    private readonly ask: AskService,
  ) {}

  /* A visitor's question, answered as a stream of server-sent events.

     POST rather than GET, so the question travels in a body and never lands
     in an access log or a browser's history. That rules out EventSource,
     which only does GET, and Nest's @Sse(), which is GET-only too: the site
     reads the stream with fetch, and this writes it to the response itself. */
  @Post()
  async answer(
    @Body() body: unknown,
    @Req() request: IncomingRequest,
    @Res() response: EventStreamResponse,
  ): Promise<void> {
    const result = askSchema.safeParse(body);

    /* Field paths, not messages, as POST /contact does: enough to mark the
       field, without echoing the question back. */
    if (!result.success)
      throw new BadRequestException({
        fields: result.error.issues.map(({ path }) => path.join('.')),
      });

    const address = request.headers[addressHeader];
    const abort = new AbortController();
    const prepared = await this.ask.prepare(
      result.data.question,
      typeof address === 'string' ? address : unknownAddress,
      abort.signal,
    );

    if (!prepared.ok)
      throw new HttpException(
        { reason: prepared.reason },
        statusFor[prepared.reason],
      );

    response.status(HttpStatus.OK);
    response.setHeader('content-type', 'text/event-stream; charset=utf-8');
    response.setHeader('cache-control', 'no-cache, no-transform');
    response.setHeader('x-accel-buffering', 'no');
    response.flushHeaders();

    /* A visitor who leaves stops the call, so an answer nobody will read
       stops costing money. */
    response.on('close', () => {
      if (!response.writableEnded) abort.abort();
    });

    const heartbeat = setInterval(() => response.write(keepAlive), keepAliveMs);

    heartbeat.unref();

    try {
      for await (const event of prepared.events) {
        clearInterval(heartbeat);
        response.write(formatEvent(event));
      }
    } finally {
      clearInterval(heartbeat);
      response.end();
    }
  }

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

export { accepted, keepAliveMs, maxQuestion, minQuestion, statusFor };
export type { Accepted, EventStreamResponse };
