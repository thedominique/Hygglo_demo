import { z } from "zod";

const databaseUrl = z
  .string({ error: "DATABASE_URL is required" })
  .min(1, "DATABASE_URL is required")
  .refine((v) => /^postgres(ql)?:\/\//.test(v), "DATABASE_URL must be a postgres:// URL");

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  HOST: z.string().min(1).default("0.0.0.0"),
  DATABASE_URL: databaseUrl,
  // Browser origin(s), comma separated, allowed by CORS. Empty = no CORS headers.
  WEB_ORIGIN: z.string().default(""),
  // Optional publisher secret; anything missing or malformed just disables report writes.
  TEST_REPORT_KEY: z.string().optional(),
});

export type Config = {
  nodeEnv: "development" | "test" | "production";
  port: number;
  host: string;
  databaseUrl: string;
  corsOrigins: string[];
  /** Server-only secret for POST /v1/test-runs; undefined disables writes. Never log it. */
  testReportKey?: string;
};

function fail(error: z.ZodError): never {
  const detail = error.issues.map((i) => `${i.path.join(".") || "env"}: ${i.message}`).join("; ");
  throw new Error(`Invalid environment: ${detail}`);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) fail(parsed.error);
  const e = parsed.data;
  return {
    nodeEnv: e.NODE_ENV,
    port: e.PORT,
    host: e.HOST,
    databaseUrl: e.DATABASE_URL,
    corsOrigins: e.WEB_ORIGIN.split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    testReportKey: /^[\x21-\x7e]{32,256}$/.test(e.TEST_REPORT_KEY ?? "") ? e.TEST_REPORT_KEY : undefined,
  };
}

/** For CLI tools (migrate, seed) that only need the database. */
export function loadDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const parsed = z.object({ DATABASE_URL: databaseUrl }).safeParse(env);
  if (!parsed.success) fail(parsed.error);
  return parsed.data.DATABASE_URL;
}
