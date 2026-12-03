import { z } from 'zod';

const environments = ['development', 'production', 'test'] as const;

const defaultPort = 3000;

const envSchema = z.object({
  NODE_ENV: z.enum(environments).default('development'),
  PORT: z.coerce.number().int().positive().default(defaultPort),

  /* The deployed site the renderer navigates to. No trailing slash — paths
     are appended directly. */
  SITE_URL: z.url(),

  REDIS_URL: z.url(),

  /* The Go render worker, over Fly's private network. Must be the Flycast
     address rather than `.internal`: 6PN bypasses the proxy, and only
     proxy-routed traffic starts a stopped machine. */
  WORKER_URL: z.url(),

  /* Shared secret for the manual render trigger. The Hygraph webhook has its
     own signature verification; this guards the endpoint used to re-render
     by hand. */
  RENDER_SECRET: z.string().min(1),

  /* Shared with the Hygraph webhook, which signs each payload with it. */
  HYGRAPH_WEBHOOK_SECRET: z.string().min(1),

  /* Resend, for POST /contact. No default and no dev stub: a misconfigured
     deploy should fail at boot rather than silently dropping enquiries. */
  RESEND_API_KEY: z.string().min(1),

  /* Must be on a domain verified in Resend or delivery is refused outright.
     Deliberately not the same address as CONTACT_TO — sending and receiving
     are separate concerns, and a forwarding alias is not a mailbox that can
     send. */
  CONTACT_FROM: z.email(),
  CONTACT_TO: z.email(),

  /* The Upstash Vector index the ask box searches. A separate product from
     the Redis behind REDIS_URL, with its own URL and token. This token can
     write: the service keeps the index in step with its sources. The eval
     in CI has a read-only one of its own. */
  UPSTASH_VECTOR_REST_URL: z.url(),
  UPSTASH_VECTOR_REST_TOKEN: z.string().min(1),

  /* Read-only access to public repos, for the ask index's README and PR
     sources. The repos are public; the token only buys a rate limit of the
     service's own, since unauthenticated calls share 60 an hour per IP with
     whatever else leaves Fly from the same address. */
  GITHUB_TOKEN: z.string().min(1),

  /* Claude, for POST /ask. The key lives in its own Console workspace,
     backed by prepaid credits with auto-reload off, so the balance is the
     hard backstop behind the service's own daily cap. */
  ANTHROPIC_API_KEY: z.string().min(1),

  /* The ask box's kill switch, off unless set to "true". Flipping it with
     `fly secrets set ASK_ENABLED=false` restarts the machine in seconds with
     no CI deploy; while off, POST /ask answers "disabled" and calls nothing.
     Off by default so a deploy can never switch answering on by accident. */
  ASK_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
});

type Env = z.infer<typeof envSchema>;

const invalidMessage = 'Invalid environment configuration:';

const formatIssues = (error: z.ZodError): string =>
  error.issues
    .map(({ path, message }) => `${path.join('.') || '(root)'} — ${message}`)
    .join('; ');

/* Runs once at boot via ConfigModule, so a missing or malformed variable
   fails the deploy rather than the first request that happens to need it. */
const validate = (config: Record<string, unknown>): Env => {
  const result = envSchema.safeParse(config);

  if (!result.success) {
    throw new Error(`${invalidMessage} ${formatIssues(result.error)}`);
  }

  return result.data;
};

export { envSchema, validate, invalidMessage, defaultPort };
export type { Env };
