# Engaging Service

[![CI](https://github.com/bcwatson22/engaging-service/actions/workflows/ci.yml/badge.svg)](https://github.com/bcwatson22/engaging-service/actions/workflows/ci.yml)
![Coverage 100%](https://img.shields.io/badge/coverage-100%25-2EBB4F?labelColor=343B42)

The back end for [engaging.engineering](https://www.engaging.engineering), which Billy built in [NestJS](https://nestjs.com/): the app that owns the things a person waits on. That's a contact endpoint, an "Ask about my work" box that answers questions with retrieval-augmented generation (RAG) over his CV, READMEs and pull requests, a status page, and two checks that catch the site drifting from what it publishes. It used to render the site's PDF and splash screens too; that half now lives in [engaging-worker](https://github.com/bcwatson22/engaging-worker), and this container no longer carries a browser. The site itself lives in [engaging](https://github.com/bcwatson22/engaging).

## Stack

### NestJS

<table>
  <tr>
    <td width="58">
      <img src="https://cdn.simpleicons.org/nestjs/E0234E/E0234E" alt="NestJS icon" width="32" />
    </td>
    <td>
      Modules, DI and lifecycle hooks give the queue, the schedulers and the HTTP surface one shape, and its testing module makes the wiring assertable rather than mocked around.
    </td>
  </tr>
</table>

### TypeScript

<table>
  <tr>
    <td width="58">
      <img src="https://cdn.simpleicons.org/typescript/3178C6/3178C6" alt="TypeScript icon" width="32" />
    </td>
    <td>
      Strict throughout, with <a href="https://zod.dev/">Zod</a> validating the environment at boot - so a missing secret fails the release rather than the first request that happens to need it.
    </td>
  </tr>
</table>

### Redis

<table>
  <tr>
    <td width="58">
      <img src="https://cdn.simpleicons.org/redis/FF4438/FF4438" alt="Redis icon" width="32" />
    </td>
    <td>
      A stream carries render jobs to <a href="https://github.com/bcwatson22/engaging-worker">engaging-worker</a>, so the webhook returns as soon as the job is durable and the CMS never waits. Redis also backs the contact form’s rate limiting, the content hashes the integrity check compares, and the render history the status page reports.
    </td>
  </tr>
</table>

### Resend

<table>
  <tr>
    <td width="58">
      <img src="https://cdn.simpleicons.org/resend/000000/FFFFFF" alt="Resend icon" width="32" />
    </td>
    <td>
      Sends the contact form from a verified address on this domain with the visitor in <code>reply_to</code>, which keeps DMARC happy and still lets a reply reach whoever wrote in.
    </td>
  </tr>
</table>

### Fly.io

<table>
  <tr>
    <td width="58">
      <img src="https://cdn.simpleicons.org/flydotio/24175B/8478CC" alt="Fly.io icon" width="32" />
    </td>
    <td>
      One machine stays resident so the contact form never meets a cold boot - see <a href="#why-the-machine-no-longer-sleeps">below</a> for the measurements behind that. It used to need 1 GB for headless Chrome; without a browser it runs at 256 MB, which is roughly £1.43/month against £4.37.
    </td>
  </tr>
</table>

### Vitest

<table>
  <tr>
    <td width="58">
      <img src="https://cdn.simpleicons.org/vitest/068C46/00FF74" alt="Vitest icon" width="32" />
    </td>
    <td>
      100% coverage, with thresholds set in <code>vitest.config.mts</code> and enforced by CI. Composition roots are excluded and covered by the e2e path instead.
    </td>
  </tr>
</table>

### Rust

<table>
  <tr>
    <td width="58">
      <img src="https://cdn.simpleicons.org/rust/000000/FFFFFF" alt="Rust icon" width="32" />
    </td>
    <td>
      Only indirectly: <a href="https://oxc.rs/">oxlint and oxfmt</a> are compiled Rust binaries and handle all linting and formatting here. No Rust is written in this repo. It is worth naming because the toolchain is where most TypeScript projects meet the language first.
    </td>
  </tr>
</table>

## Why it exists

The portfolio's CV page has a downloadable PDF, and its PWA manifest needs a set of per-device splash screens. Both are produced by driving headless Chrome over the live site. That work used to run inside `next build`, which meant:

- every deploy downloaded a Chrome binary and performed a full render, so an unrelated CSS change paid the cost;
- a slow download or a render timeout failed the deploy;
- the artifacts could only change when the site was deployed, even though the pages themselves refresh within seconds of a CMS publish.

A headless render does not fit a serverless function's execution limits, and a ~150 MB browser binary is not something to cold-start per invocation. So it needed a long-lived container — this one, until the render half grew enough of its own requirements to deserve its own.

## How it works

A Hygraph publish fires two independent webhooks — one to the site to revalidate its pages, one to this service. This service verifies the signature, puts a job on a Redis stream and returns immediately. [engaging-worker](https://github.com/bcwatson22/engaging-worker) then wakes, renders the artifact with headless Chrome and uploads it to object storage, where the site links to it at a stable URL.

The two webhooks are deliberately independent rather than chained: this service is never in the content-publish path, so if it is down the site still refreshes normally. Only the artifacts go stale.

The cost of that independence is a race — the worker can load a page before the site has finished revalidating, capturing stale content. The worker therefore hashes the live page before rendering and retries with backoff until the hash changes.

## The render half is moving to Go

Rendering is being split into [engaging-worker](https://github.com/bcwatson22/engaging-worker), a
Go service with the same headless Chrome and none of the Node runtime. The point is not speed —
the CV renders roughly twice a month — it is that a request-time tier should not ship a browser.
This image was measured at **21.3 seconds to cold-boot against 46ms warm**, which is free where
nothing waits and unusable for a contact form. Once the render moves out, this tier drops from
1 GB to 256 MB and stays warm for about a third of what it costs today.

**Rendering has moved.** It rendered to a `candidate/` prefix alongside this service
first, and four publishes — two forced, two real — produced pixel-identical output at 150dpi
before the prefix was emptied. The splash screens followed once the fan-out was ported, verified
differently — those pages animate, so no two captures match and the check was that the Go
implementation varies no more than the Node one did against itself.

Both artifacts are now the worker's, and the render code that produced them here has been
deleted along with BullMQ, Puppeteer and the object storage they used. A `WORKER_ARTIFACTS`
switch existed through the cutover so an artifact could be handed back in one line; it went with
the code it would have handed back to, because a switch between two implementations is only worth
having while there are two.

What remains on this side is asking for a render and reading what came of it. A failure putting a
job on the stream is logged rather than thrown — the webhook has already been answered, and
nothing is served to a visitor from here.

### The queue between them

BullMQ stopped being an implementation detail the moment the two ends were different languages:
its payloads and retry bookkeeping live in Redis keys whose layout is undocumented and free to
change in a minor release. So the contract is explicit instead — a stream, a consumer group, and
a versioned payload both repos can read:

```json
{
  "v": 1,
  "job": "cv-pdf",
  "contentHash": "…",
  "requestedAt": "…",
  "force": false
}
```

`contentHash` is what was _last rendered_, not what is live now. Reading the live page here would
put a network fetch on the webhook path to produce a value the worker recomputes anyway — by the
time it runs, the site has usually finished revalidating. Recording the previous hash costs one
lookup and makes a dead letter legible: it says which version the job was meant to supersede.

Idempotency is a `SET NX` beside the stream rather than in it. A stream id cannot carry it —
Redis ids must be `<ms>-<seq>`, and a content hash is rejected outright.

### Waking the worker

The worker sleeps between jobs, and an `XADD` cannot wake it: Fly only autostarts a machine on
traffic through its proxy. So this service pings it after enqueueing, over a **Flycast** address.
`engaging-worker.internal` would not do — 6PN bypasses the proxy entirely, so the request fails
instantly against a stopped machine and wakes nothing, which looks exactly like the queue silently
not working.

The ping is deliberately not awaited. A wake can take the worker's full boot time, and the job is
durable before it starts; a failed wake means a late render, not a lost one.

`BackstopService` is the safety net for one that never lands, sweeping every fifteen minutes and
waking the worker if anything is undelivered or held. It reads the consumer group's `lag`, not
`XLEN` — a stream keeps its entries after they are acked, so stream length counts finished work
and never returns to zero. The first version used `XLEN` and woke the worker every fifteen
minutes forever, which would have cost more than the split saves. The interval is a cost decision rather than a
habit — two commands a tick is ~1.2% of the monthly Redis allowance, where every minute would be
~17.5%. This is a poller, and a poller is what caused #24, so it was costed before it was chosen.

## What moving the render out cost this service

Measured on Fly rather than estimated, before and after
[engaging-worker](https://github.com/bcwatson22/engaging-worker) took the rendering:

|                         | before    | after      |
| ----------------------- | --------- | ---------- |
| Container filesystem    | 1.2 GB    | **419 MB** |
| Chromium and its fonts  | 351 MB    | none       |
| `node_modules`          | 105 MB    | 45 MB      |
| Production dependencies | 15        | 11         |
| VM                      | 1 GB      | **256 MB** |
| Cost, always resident   | ~£4.37/mo | ~£1.43/mo  |
| Covered lines           | 493       | 346        |

Fly bills in dollars; those are converted at 0.738, the rate on 9 September 2026, and will drift
with it.

Boot is the number that changed shape rather than size. Carrying Chrome, this image took **21.3
seconds from stopped to serving**, which is what made a contact form on a sleeping machine
untenable and why one stays resident. Without a browser it reaches "Nest application successfully
started" **seven seconds** after init — and in normal operation it never cold-boots at all, since
the resident machine only restarts on a deploy.

The honest framing is that this tier did not get faster. It got _smaller_, and the thing that was
slow left. A render still takes tens of seconds; it happens somewhere nobody is waiting.

## Status

What is here is the request-time tier: the contact endpoint, the status page, the
integrity check and the dead-link sweep. No browser, no queue worker, no object storage.

## Development

Copy `.env.example` to `.env` and fill it in, then start a local Redis:

```bash
docker run -d -p 6379:6379 --name engaging-redis redis:7-alpine
```

```bash
pnpm install && pnpm dev
```

## Deployment

Merging to `main` deploys. CI runs lint, format, types, coverage and a build,
and only a green run reaches `flyctl deploy` — nothing is run by hand.

Secrets live in Fly rather than in CI, set with `fly secrets set KEY=value`.
They are validated at boot by `src/config/env.schema.ts`, so a missing one
fails the release rather than the first request that happens to need it.

To roll back, list the releases and redeploy the image from a good one:

```bash
fly releases -a engaging-service
```

## Maintenance

Versions are pinned exactly, and `.npmrc` sets `save-exact` so `pnpm add` keeps
it that way. Nothing moves until something decides it should, which is what a
reproducible build needs and also how a tree drifts until a security fix is
suddenly urgent. So a routine moves it.

`.github/workflows/dependencies.yml` runs on the 2nd of each month. A script
reads `pnpm outdated`, applies every patch and minor bump, and installs; Claude
then runs `pnpm verify`. If it passes, it opens a PR. If it fails, it finds the
package that broke it, drops that one, and ships the rest with the error that
caused it quoted in the PR. It may only edit `package.json` and the lockfile, and a check after it enforces
that: a branch that changes anything else is closed and the run fails.
Merging deploys, so this repo is where a broken bump costs most, and it is why
nothing here merges without review.

Majors are never applied by that routine. The monthly PR lists them and how long
each has been held back, and `dependencyMajor.yml` takes one on when asked by
name — for a set that must move together, name them all:

```bash
gh workflow run dependencyMajor.yml -f packages="@nestjs/common,@nestjs/core,@nestjs/platform-express,@nestjs/testing"
```

That one may change code, because a major usually needs it, under a rule
against weakening any check to reach green. Here there is a second rule: a
dependency that changes a payload or an HTTP shape is a contract change with
the site or the worker, not an upgrade, and the PR should say so.

## Endpoints

| Route                         | Trigger       | Notes                                                                                         |
| ----------------------------- | ------------- | --------------------------------------------------------------------------------------------- |
| `POST /webhooks/hygraph`      | A CMS publish | Verifies `gcms-signature`. Queues every artifact, each waiting for its own content to change. |
| `POST /contact`               | A visitor     | The site's contact form. CORS-locked to `SITE_URL`. See below.                                |
| `POST /ask`                   | A visitor     | Answers a question about Billy's work as a stream of text and citations. See below.           |
| `POST /ask/reindex`           | You, by hand  | Guarded by `x-render-secret`. Rebuilds the ask box's index now rather than at 03:40 UTC.      |
| `POST /render/cv-pdf`         | You, by hand  | Guarded by `x-render-secret`. Forces a render, skipping the content check.                    |
| `POST /render/startup-images` | You, by hand  | As above, for the 22 PWA splash screens.                                                      |
| `POST /integrity`             | A site deploy | Guarded by `x-render-secret`. Runs the integrity check now; queues only what has drifted.     |
| `GET /status`                 | Anyone        | What the last render produced and how deep the queue is. Cached for a minute.                 |
| `GET /health`                 | The platform  | Readiness.                                                                                    |

Trigger a render by hand:

```bash
curl -X POST localhost:3000/render/cv-pdf -H "x-render-secret: $RENDER_SECRET"
```

Both return `202` with a stream message id - the render takes tens of seconds, far longer
than a webhook sender will wait. The worker logs the render and the resulting
public URL.

The manual route forces the render deliberately: it exists for re-rendering
after a change the CMS knows nothing about, such as a print-stylesheet tweak,
which the unchanged-content check would otherwise reject.

## The status endpoint

`GET /status` answers "is the PDF current?" without reading the logs. Per
artifact it returns the last twenty renders, newest first — so the head of the
list is "when was this last rendered" and the rest is a history — along with the
queue's waiting, active, delayed and failed counts.

Each entry records what the render produced (a public URL for the PDF, a count
for the startup images, which have no single URL between them) and what it cost:

| Field        | Means                                                                      |
| ------------ | -------------------------------------------------------------------------- |
| `durationMs` | The render itself — headless Chrome, then the upload.                      |
| `elapsedMs`  | Enqueue to finish, so it spans every attempt and the backoff between them. |
| `attempts`   | How many passes it took before the live page had changed.                  |

The gap between `elapsedMs` and `durationMs` is the interesting one: it is how
long the site took to catch up after a CMS publish, which is the race the
content-hash check retries through. Nothing else records that — the logs are the
only other place it exists, and they go with the machine.

`RecordStore` writes an entry on the `completed` event, the one place both
artifacts finish, so an artifact cannot be added that renders but never reports.
The list is capped at twenty: renders happen roughly twice a month, so that is
the best part of a year, and short enough to read whole on every request.

It is unguarded on purpose — it exists to be looked at — and deliberately
boring. No environment values, no error text, no internal hostnames. Nothing in
it tells anybody something they could not learn by watching the site. The
minute-long `cache-control` stops it being used to probe the service or to keep
the machine awake.

## The integrity check

Artifacts were only ever re-made when the CMS publishes. A change shipped from
the site's own repo — a print stylesheet, a font, a layout fix, a component
rendering the address differently — changes the page without touching Hygraph,
so the PDF and the splash screens quietly drift from what they are supposed to
depict.

The check hashes the live pages an artifact is derived from and compares that
against the hash of whatever was last rendered from them. On a mismatch it
queues a render — unforced, so the render's own content check still waits for
the site rather than skipping the retry ladder.

It runs two ways:

- **On every production deploy of the site.** The site's GitHub workflow calls
  `POST /integrity` once Vercel reports the deploy live, which is where this
  drift actually arrives, so a merged change reaches the PDF within minutes.
  A deploy that touches neither the home page nor the CV costs two page
  fetches and queues nothing.
- **Weekly**, as the backstop for a deploy whose call did not land.

The result of the last check is reported by `GET /status`, per artifact:

| Field     | Means                                                                                                |
| --------- | ---------------------------------------------------------------------------------------------------- |
| `drifted` | The live page no longer matches what was last rendered from it.                                      |
| `queued`  | This check enqueued a render to put that right.                                                      |
| `stale`   | It drifted, a previous check already queued a render for this same page, and it is _still_ drifting. |
| `live`    | The hash of the live page this check saw.                                                            |

`stale` is the one to care about: something is wrong that re-rendering will not
fix. The check deliberately stops queueing at that point rather than asking
again on every check, which would be a loop that never fixes anything and hides
the problem in a normal-looking log line. It compares `live` to decide that: two
deploys in a row that each change the page are two drifts, and the second still
gets its render.

Two things it does not do. Nothing rendered yet is not drift — there is no
previous version to have drifted from, and queueing there would fight whatever
is meant to produce the first one. And the schedule only runs at all because
the machine stopped sleeping: a timer in a stopped container never fires.

## The dead-link sweep

The CV carries outbound links — LinkedIn, GitHub, references — and a link that
dies does so silently, on the one document most likely to be read by someone
deciding whether to reply.

Weekly, this reads the rendered CV page, takes every outbound `href` from it,
and asks each one for its headers.

**It reads the page, not the CMS.** The plan had this pulling `contactLinks`,
`onlineLinks` and the references out of the CV query, but this service has no
Hygraph credentials — only the webhook secret — and issuing it some to read
three fields would be a new coupling to the CMS schema for no gain. The
rendered page is the better source: it is what a visitor actually clicks, it
needs no credentials, and it catches any outbound link on the page rather than
the three fields someone remembered to list.

Results are one of three things:

| State     | Means                                                                        |
| --------- | ---------------------------------------------------------------------------- |
| `ok`      | Answered 2xx or 3xx.                                                         |
| `blocked` | The host refused a robot — 999, 403, 429, or 405 for not taking HEAD at all. |
| `broken`  | 404, 5xx, or no answer before the timeout.                                   |

`blocked` exists because LinkedIn answers `999` to anything that looks
automated. Reporting that as broken every week would train anyone reading this
to ignore the report, including the week a link genuinely dies.

Reported, never emailed, for the same reason. Only the problems are stored —
"this link still works" a dozen times a week is a fact nobody reads, and the
count already implies it.

Requests go out one at a time with a real user-agent. There are a dozen or so
links and no hurry; firing them in parallel makes this look like a scanner to
exactly the hosts least inclined to give it the benefit of the doubt.

## The contact endpoint

`POST /contact` is the one route a person waits on, which makes it the
exception to the rule below — so it is worth setting out why it is here.

Submissions are filtered before anything is sent. A hidden honeypot field and
a check on how long the form was open catch automated posts; both answer `202`
with the same body a real submission gets, because telling a bot which signal
caught it is how it learns to avoid that signal. Genuine submissions are then
rate-limited in Redis, by client address and by the address they gave, before
the send is attempted rather than after — so a provider outage cannot be
retried into an unbounded number of attempts.

Mail goes out through Resend from a verified address on this domain, with the
visitor in `reply_to`. Sending _as_ the visitor would fail their domain's DMARC
and be refused by Resend anyway; this way a reply in any mail client reaches
the person who wrote.

### Why the machine no longer sleeps

This service used to scale to zero between renders. It was measured at **21.3
seconds to cold-boot against 46ms warm** — the image carries Chrome, and that
is what a browser costs at startup. Renders never noticed, because nothing
waits on them. A contact form does, and since it is used a few times a month
it would have found the machine cold essentially every time.

So `fly.toml` now keeps one machine resident. That cost falls when the render
half moves out and this tier stops shipping a browser. It also retires two
bugs rather than working around them: the dead Upstash sockets handled in
`fix/redis-resilience` and the truncated retry window in
`fix/retry-within-idle-window` were both consequences of sleeping.

### The amended principle

The original rule for this service was: _it only ever removes things from the
critical path; if a feature would make the live site depend on this container,
it does not belong here._

A contact endpoint appears to break that, so the rule is now stated more
precisely: **this service never sits between a visitor and content, and any
request-time feature it owns must degrade to something that needs no server.**

Pages stay prerendered and webhook-revalidated, so nothing anybody reads passes
through here. And the contact form is an enhancement over a capability the site
already had — the CV carries a `mailto:` and a `tel:` link. If this service is
down, the form falls back to that link rather than showing an error.

## Ask about my work

The newest part of this back end is a box on the site's home page that answers
questions about Billy's work: what he has led, how this system was built, how he
works with agents. Billy built it as retrieval-augmented generation (RAG), in
this NestJS service. A question first retrieves the passages
most like it from a corpus of his public work, and Claude then answers from
those passages alone, citing each one, so every claim links to where it came
from.

**The corpus** is the live CV page, the READMEs of the three repositories and
the descriptions of their merged pull requests: nothing a visitor couldn't read
already. It is split at headings and CV roles, embedded into an
[Upstash Vector](https://upstash.com/docs/vector) index, and rebuilt every night
at 03:40 UTC, with the CV refreshed again after each CMS publish. Only chunks whose text changed are
embedded again, so a quiet night costs a handful of reads.

**Retrieval** takes the 15 closest chunks from 100 candidates. Both numbers were
measured rather than picked: Upstash's search is approximate, and asked for only a
few results it missed the best match for some questions that it ranked first
when asked for more. 43 questions with hand-checked sources, about a quarter of
them held out from tuning, score every change. That eval makes one vector query a
question and no model calls, so it runs free.

**Generation** passes the chunks to Claude as search results with citations
switched on, and streams the answer to the page as text and citations. The
prompt treats both the question and the sources as content to read, never as
instructions, and the service passes on only links to the site or these
repositories.

**Protections**, because the endpoint is public and every answer costs money:

- Each address gets 8 questions an hour and 20 a day, with a ceiling of 10 a
  minute across everyone and 4 answers at once.
- A daily spend cap of $1.50. Each answer reserves its worst-case cost before
  Claude is called and settles the real cost afterwards, so concurrent answers
  can't overshoot it together.
- A switch that turns the box off without a deploy.
- Questions are never stored or logged, only counts. The one exception is the
  example questions the site offers as buttons: their answers are cached until
  the corpus next changes, since they're the same every time.

**The answers are evaluated too.** Every eval question is answered, then
checked twice. Code checks that the answer finished, cited a right source, and
stayed short and free of links. A second model judges it against key facts
Billy wrote for each question, and flags any claim the sources don't support.
The judge was itself calibrated against Billy's own verdicts before its scores
were trusted. The same run compares models on quality, cost and speed.
