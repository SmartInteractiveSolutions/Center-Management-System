import { Pool, type PoolClient } from "@neondatabase/serverless";

/** Waits before the second and third tries to connect. */
const RETRY_DELAYS_MS = [100, 400] as const;

/** The driver's own default. */
const IDLE_TIMEOUT_MS = 10_000;

type ConnectCallback = Parameters<Pool["connect"]>[0];

/** The database answered and refused (wrong password, too many connections): trying again won't help. */
function refusedByDatabase(err: unknown): boolean {
  return typeof err === "object" && err !== null && "severity" in err;
}

/**
 * The Neon pool, except that opening a connection is tried up to 3 times. Neon's proxy now and
 * then hangs up while a new connection is opening ("socket hang up"), which failed the whole
 * page. Only connecting is retried: nothing has reached the database yet, so no query can run
 * twice. A query that fails on an open connection is never re-run.
 *
 * A connection idle for longer than `idleTimeoutMillis` is also never handed out. The pool's own
 * timer normally closes it by then; if it is still here, Vercel had put the instance to sleep,
 * timers included, and Neon has likely dropped it ("Connection terminated unexpectedly").
 */
export class RetryingPool extends Pool {
  private readonly retryDelaysMs: readonly number[];
  /** When each open connection was last handed back. */
  private readonly idleSince = new WeakMap<object, number>();

  constructor(
    config: ConstructorParameters<typeof Pool>[0],
    { retryDelaysMs = RETRY_DELAYS_MS }: { retryDelaysMs?: readonly number[] } = {},
  ) {
    super(config);
    this.retryDelaysMs = retryDelaysMs;
    this.on("release", (_err: unknown, client: PoolClient) => this.idleSince.set(client, Date.now()));
    // An idle connection that drops is replaced on the next query; without a listener its
    // error would end the whole process.
    this.on("error", (err: unknown) => console.warn("[db] idle connection dropped:", messageOf(err)));
  }

  override connect(): Promise<PoolClient>;
  override connect(callback: NonNullable<ConnectCallback>): void;
  override connect(callback?: ConnectCallback): Promise<PoolClient> | void {
    const opened = this.connectWithRetry();
    if (!callback) return opened;
    // `pool.query` connects through this form.
    opened.then(
      (client) => callback(undefined as never, client, client.release.bind(client)),
      (err) => callback(err, undefined as never, () => {}),
    );
  }

  private async connectWithRetry(): Promise<PoolClient> {
    for (let attempt = 0; ; ) {
      let client: PoolClient;
      try {
        client = await super.connect();
      } catch (err) {
        if (attempt >= this.retryDelaysMs.length || refusedByDatabase(err)) throw err;
        await new Promise((resolve) => setTimeout(resolve, this.retryDelaysMs[attempt]));
        attempt++;
        continue;
      }
      if (!this.sleptThrough(client)) return client;
      client.release(true); // closed for good; the next turn takes another or opens a new one
    }
  }

  /** The connection sat idle past the time the pool should have closed it. */
  private sleptThrough(client: PoolClient): boolean {
    const since = this.idleSince.get(client);
    return since !== undefined && Date.now() - since > (this.options.idleTimeoutMillis ?? IDLE_TIMEOUT_MS);
  }
}

function messageOf(err: unknown): string {
  const message = typeof err === "object" && err !== null ? (err as { message?: unknown }).message : undefined;
  return typeof message === "string" ? message : "unknown";
}
