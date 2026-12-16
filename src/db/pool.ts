import { Pool, type PoolClient } from "@neondatabase/serverless";

/** Waits before the second and third tries to connect. */
const RETRY_DELAYS_MS = [100, 400] as const;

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
 */
export class RetryingPool extends Pool {
  private readonly retryDelaysMs: readonly number[];

  constructor(
    config: ConstructorParameters<typeof Pool>[0],
    { retryDelaysMs = RETRY_DELAYS_MS }: { retryDelaysMs?: readonly number[] } = {},
  ) {
    super(config);
    this.retryDelaysMs = retryDelaysMs;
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
    for (let attempt = 0; ; attempt++) {
      try {
        return await super.connect();
      } catch (err) {
        if (attempt >= this.retryDelaysMs.length || refusedByDatabase(err)) throw err;
        await new Promise((resolve) => setTimeout(resolve, this.retryDelaysMs[attempt]));
      }
    }
  }
}

function messageOf(err: unknown): string {
  const message = typeof err === "object" && err !== null ? (err as { message?: unknown }).message : undefined;
  return typeof message === "string" ? message : "unknown";
}
