import { Pool, type PoolClient } from "@neondatabase/serverless";

/** Waits before the second and third tries to connect. */
const RETRY_DELAYS_MS = [100, 400] as const;

/** A connection idle for longer than this is checked before it is handed out. */
const CHECK_AFTER_MS = 1_000;
/** A check with no answer by then means the connection is gone. */
const CHECK_TIMEOUT_MS = 2_000;

/** A statement that only reads, so running it twice is harmless (a `with` may write: left out). */
const READ_ONLY = /^\s*select\b/i;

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
 * page. An open connection can drop as well, mid-query: a plain `select` outside a transaction is
 * then run again on another one. Nothing that may write is ever re-run, as it may have been done.
 *
 * A connection that sat idle for over a second is checked before it is handed out, so a write or a
 * transaction seldom meets a dead one.
 *
 * A connection idle for longer than `idleTimeoutMillis` is also never handed out. The pool's own
 * timer normally closes it by then; if it is still here, Vercel had put the instance to sleep,
 * timers included, and Neon has likely dropped it ("Connection terminated unexpectedly").
 */
export class RetryingPool extends Pool {
  private readonly retryDelaysMs: readonly number[];
  /** When each open connection was last handed back. */
  private readonly idleSince = new WeakMap<object, number>();
  /** Errors from opening a connection: those had all their tries already. */
  private readonly cantOpen = new WeakSet<object>();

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

  override query = ((...args: unknown[]) => {
    const run = super.query as unknown as (...a: unknown[]) => Promise<unknown>;
    const [query] = args;
    const text = typeof query === "string" ? query : (query as { text?: unknown } | undefined)?.text;
    if (typeof args.at(-1) === "function" || typeof text !== "string" || !READ_ONLY.test(text)) {
      return run.apply(this, args);
    }
    return (async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await run.apply(this, args);
        } catch (err) {
          const again = connectionLost(err) && !this.cantOpen.has(err as object);
          if (!again || attempt >= this.retryDelaysMs.length) throw err;
          await new Promise((resolve) => setTimeout(resolve, this.retryDelaysMs[attempt]));
        }
      }
    })();
  }) as Pool["query"];

  private async connectWithRetry(): Promise<PoolClient> {
    for (let attempt = 0; ; ) {
      let client: PoolClient;
      try {
        client = await super.connect();
      } catch (err) {
        if (attempt >= this.retryDelaysMs.length || refusedByDatabase(err)) {
          if (typeof err === "object" && err !== null) this.cantOpen.add(err);
          throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, this.retryDelaysMs[attempt]));
        attempt++;
        continue;
      }
      if (!this.sleptThrough(client) && (await this.alive(client))) return client;
      client.release(true); // closed for good; the next turn takes another or opens a new one
    }
  }

  /** Whether a connection that sat idle for a while still answers; a new or busy one isn't asked. */
  private async alive(client: PoolClient): Promise<boolean> {
    const since = this.idleSince.get(client);
    if (since === undefined || Date.now() - since <= CHECK_AFTER_MS) return true;
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), CHECK_TIMEOUT_MS);
      const done = (ok: boolean) => {
        clearTimeout(timer);
        resolve(ok);
      };
      // A connection that drops meanwhile also emits an error, which must not go unheard.
      const onError = () => done(false);
      client.once("error", onError);
      client.query("select 1", (err: Error | undefined) => {
        client.removeListener("error", onError);
        done(!err);
      });
    });
  }

  /** The connection sat idle past the time the pool should have closed it. */
  private sleptThrough(client: PoolClient): boolean {
    const since = this.idleSince.get(client);
    return since !== undefined && Date.now() - since > (this.options.idleTimeoutMillis ?? IDLE_TIMEOUT_MS);
  }
}

/** The connection went away under a query, as against the database answering with an error. */
function connectionLost(err: unknown): boolean {
  if (refusedByDatabase(err)) return false;
  const code = typeof err === "object" && err !== null ? (err as { code?: unknown }).code : undefined;
  return (
    code === "ECONNRESET" ||
    code === "EPIPE" ||
    /connection terminated|socket hang up|connection error|not queryable|websocket/i.test(messageOf(err))
  );
}

function messageOf(err: unknown): string {
  const message = typeof err === "object" && err !== null ? (err as { message?: unknown }).message : undefined;
  return typeof message === "string" ? message : "unknown";
}
