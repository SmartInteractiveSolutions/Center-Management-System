import "server-only";
import { neonConfig } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import ws from "ws";
import { RetryingPool } from "./pool";
import * as schema from "./schema";

type NeonDb = ReturnType<typeof drizzle<typeof schema>>;

let instance: NeonDb | undefined;

/** Lazily creates (once) the Pool + drizzle client. Nothing is built at import time. */
export function getDb(): NeonDb {
  if (!instance) {
    // Node has no global WebSocket constructor the Neon driver can use.
    neonConfig.webSocketConstructor = ws;
    const pool = new RetryingPool({ connectionString: process.env.DATABASE_URL, idleTimeoutMillis: 5_000 });
    instance = drizzle(pool, { schema });
  }
  return instance;
}

/** `db.select()...` works as usual; the real client is created on first property access. */
export const db: NeonDb = new Proxy({} as NeonDb, {
  get(_target, prop) {
    const real = getDb();
    const value = Reflect.get(real, prop, real);
    return typeof value === "function" ? value.bind(real) : value;
  },
});
