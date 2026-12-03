import type { AnswerEvent } from './answer.ts';

/* One answer event as a server-sent event: the event name on its own line,
   then the rest of it as JSON. The contract the site reads (see the contracts
   table in the system CLAUDE.md):

     event: delta     data: {"text": "..."}
     event: citation  data: {"title": "...", "url": "..."}
     event: reset     data: {}     discard the text streamed so far
     event: done      data: {}
     event: error     data: {"reason": "failed"}

   JSON.stringify escapes newlines inside the text, so a data line never
   breaks across two. */
const formatEvent = ({ type, ...data }: AnswerEvent): string =>
  `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;

/* A comment line, which every SSE reader ignores. Sent while the model is
   still thinking, so neither Fly's proxy nor the browser decides an idle
   connection has died before the first word arrives. */
const keepAlive = ': keep-alive\n\n';

export { formatEvent, keepAlive };
