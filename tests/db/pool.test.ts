import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { neonConfig, Pool, type PoolClient } from "@neondatabase/serverless";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ws from "ws";
import { RetryingPool } from "@/db/pool";

const noWait = { retryDelaysMs: [0, 0] };

describe("RetryingPool against a server that hangs up while connecting", () => {
  let server: Server;
  let upgrades = 0;

  beforeEach(async () => {
    upgrades = 0;
    server = createServer();
    server.on("upgrade", (_req, socket) => {
      upgrades += 1;
      socket.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    neonConfig.webSocketConstructor = ws;
    neonConfig.useSecureWebSocket = false;
    neonConfig.wsProxy = () => `127.0.0.1:${port}/v2`;
  });

  afterEach(async () => {
    neonConfig.useSecureWebSocket = true;
    await new Promise((resolve) => server.close(resolve));
  });

  it("tries three times, then reports the connection error", async () => {
    const pool = new RetryingPool({ connectionString: "postgres://u:p@db.test/x" }, noWait);
    await expect(pool.query("select 1")).rejects.toMatchObject({ message: "socket hang up" });
    expect(upgrades).toBe(3);
    await pool.end();
  });
});

describe("RetryingPool", () => {
  const dropped = () => Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
  const fakeClient = () => {
    const query = vi.fn((...args: unknown[]) => {
      const done = args.at(-1) as (e: Error | undefined, r: unknown) => void;
      done(undefined, { rows: [{ n: 1 }] });
    });
    const client = { query, release: vi.fn(), once: vi.fn(), removeListener: vi.fn() };
    return client as typeof client & PoolClient;
  };
  const makePool = () => new RetryingPool({ connectionString: "postgres://u:p@db.test/x" }, noWait);

  afterEach(() => vi.restoreAllMocks());

  /** `Pool.prototype.connect`, answering each call with the next outcome. */
  function connectWith(...outcomes: (Error | PoolClient)[]) {
    return vi.spyOn(Pool.prototype, "connect").mockImplementation((async () => {
      const next = outcomes.shift();
      if (next instanceof Error) throw next;
      return next;
    }) as never);
  }

  it("runs the query once, on the connection that worked", async () => {
    const client = fakeClient();
    const connect = connectWith(dropped(), client);
    await expect(makePool().query("select 1")).resolves.toMatchObject({ rows: [{ n: 1 }] });
    expect(connect).toHaveBeenCalledTimes(2);
    expect(client.query).toHaveBeenCalledTimes(1);
  });

  it("retries connect() itself, which transactions use", async () => {
    const client = fakeClient();
    connectWith(dropped(), dropped(), client);
    await expect(makePool().connect()).resolves.toBe(client);
  });

  it("does not retry when the database itself refuses, such as a wrong password", async () => {
    const refused = Object.assign(new Error("password authentication failed"), { code: "28P01", severity: "FATAL" });
    const connect = connectWith(refused);
    await expect(makePool().connect()).rejects.toBe(refused);
    expect(connect).toHaveBeenCalledTimes(1);
  });

  const terminated = () => new Error("Connection terminated unexpectedly");
  const failing = (err: Error) => {
    const client = fakeClient();
    client.query.mockImplementation((...args: unknown[]) => {
      (args.at(-1) as (e: Error) => void)(err);
    });
    return client;
  };

  it.each([
    ["a text", 'select "id" from "session" where "token" = $1'],
    ["a query object, as drizzle sends it", { text: '  SELECT "id" from "user"', rowMode: "array" }],
  ])("reads again on a new connection when the connection drops during a read (%s)", async (_name, query) => {
    const [first, second] = [failing(terminated()), fakeClient()];
    connectWith(first, second);
    await expect(makePool().query(query as string, ["x"])).resolves.toMatchObject({ rows: [{ n: 1 }] });
    expect(second.query).toHaveBeenCalledTimes(1);
  });

  it("gives up a read after 3 tries, and never repeats one the database itself refused", async () => {
    const connect = connectWith(failing(terminated()), failing(terminated()), failing(terminated()), fakeClient());
    await expect(makePool().query("select 1")).rejects.toThrow("terminated");
    expect(connect).toHaveBeenCalledTimes(3);
    connect.mockClear();
    connectWith(failing(Object.assign(new Error("no such column"), { code: "42703", severity: "ERROR" })), fakeClient());
    await expect(makePool().query("select nope")).rejects.toThrow("no such column");
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it.each(["update x set n = 1", "with a as (delete from x returning 1) select * from a", "insert into x select 1"])(
    "never repeats something that may write: %s",
    async (text) => {
      const second = fakeClient();
      connectWith(failing(terminated()), second);
      await expect(makePool().query(text)).rejects.toThrow("terminated");
      expect(second.query).not.toHaveBeenCalled();
    },
  );

  it("checks a connection that sat idle for over a second before handing it out, and replaces a dead one", async () => {
    const [dead, fresh] = [failing(terminated()), fakeClient()];
    connectWith(dead, fresh);
    const pool = new RetryingPool({ connectionString: "postgres://u:p@db.test/x", idleTimeoutMillis: 5_000 }, noWait);
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    pool.emit("release", undefined, dead);
    now.mockReturnValue(1_002_000);
    await expect(pool.connect()).resolves.toBe(fresh);
    expect(dead.release).toHaveBeenCalledExactlyOnceWith(true);
    expect(fresh.query).not.toHaveBeenCalled(); // a new connection needs no check
  });

  it("never re-runs a write that failed after connecting", async () => {
    const client = fakeClient();
    client.query.mockImplementation((...args: unknown[]) => {
      (args.at(-1) as (e: Error) => void)(dropped());
    });
    const connect = connectWith(client);
    await expect(makePool().query("insert …")).rejects.toThrow("socket hang up");
    expect(connect).toHaveBeenCalledTimes(1);
    expect(client.query).toHaveBeenCalledTimes(1);
  });

  it("closes a connection that sat idle past the timeout (the instance slept) and opens another", async () => {
    const [stale, fresh] = [fakeClient(), fakeClient()];
    connectWith(stale, fresh);
    const pool = new RetryingPool({ connectionString: "postgres://u:p@db.test/x", idleTimeoutMillis: 5_000 }, noWait);
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    pool.emit("release", undefined, stale);
    now.mockReturnValue(1_005_001);
    await expect(pool.connect()).resolves.toBe(fresh);
    expect(stale.release).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("reuses a connection that was idle for less", async () => {
    const client = fakeClient();
    connectWith(client);
    const pool = new RetryingPool({ connectionString: "postgres://u:p@db.test/x", idleTimeoutMillis: 5_000 }, noWait);
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    pool.emit("release", undefined, client);
    now.mockReturnValue(1_005_000);
    await expect(pool.connect()).resolves.toBe(client);
    expect(client.release).not.toHaveBeenCalled();
  });

  it("survives an idle connection dropping instead of crashing the process", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(() => makePool().emit("error", dropped(), fakeClient())).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
