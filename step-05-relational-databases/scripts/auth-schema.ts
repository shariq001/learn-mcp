import { betterAuth } from "better-auth";
import {
  DummyDriver,
  Kysely,
  SqliteAdapter,
  SqliteIntrospector,
  SqliteQueryCompiler,
} from "kysely";
import { buildAuthOptions } from "../src/auth";

const db = new Kysely({
  dialect: {
    createAdapter: () => new SqliteAdapter(),
    createDriver: () => new DummyDriver(),
    createIntrospector: (instance) => new SqliteIntrospector(instance),
    createQueryCompiler: () => new SqliteQueryCompiler(),
  },
});

// Offline schema-generation instance used only by `npx auth generate`.
export const auth = betterAuth(
  buildAuthOptions({
    database: { db, type: "sqlite" },
    baseURL: "http://localhost:8787",
    secret: "schema-generation-only-secret-32-chars",
  }),
);
