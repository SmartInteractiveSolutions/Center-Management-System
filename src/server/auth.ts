import "server-only";
import { db } from "@/db/client";
import { createAuth } from "./auth-config";

export { createAuth, type Auth } from "./auth-config";

export const auth = createAuth(db);
