import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createPool } from "./db/pool.ts";
import { createPgRepository } from "./pgRepository.ts";
import { loadSwishConfig } from "./swishConfig.ts";
import { createSwishProvider } from "./swishProvider.ts";
import { createSwishRepository } from "./swishRepository.ts";
import { SwishService } from "./swish.ts";
import { BookingPayments, startBookingReconciler } from "./bookingPayments.ts";
import { reconcileWalletPayouts } from "./wallet.ts";
import { loadBankidTestConfig } from "./bankidTestConfig.ts";
import { createBankidTestProvider, createBankidTestTransport } from "./bankidTestProvider.ts";
import { BankidTestGate } from "./bankidTest.ts";

const config = loadConfig();
const pool = createPool({ connectionString: config.databaseUrl });
const swishConfig = loadSwishConfig();
const swish = new SwishService(swishConfig, createSwishRepository(pool), swishConfig.settings ? createSwishProvider(swishConfig.settings) : undefined);
const payments = new BookingPayments(pool, swish);
const bankidSettings = loadBankidTestConfig();
const bankid = bankidSettings ? new BankidTestGate(bankidSettings, createBankidTestProvider(createBankidTestTransport(bankidSettings))) : undefined;
const stopBookingReconciler = startBookingReconciler(payments, () => console.error("booking reconciliation will retry"));
let walletSweep: Promise<void> | undefined;
const walletTimer = setInterval(() => {
  if (walletSweep) return;
  walletSweep = reconcileWalletPayouts(pool, swish).catch(() => console.error("wallet reconciliation will retry")).finally(() => { walletSweep = undefined; });
}, 20_000);
walletTimer.unref();
const app = createApp({ repository: createPgRepository(pool), corsOrigins: config.corsOrigins, swish, testReportKey: config.testReportKey,
  marketplace: { pool, payments, bankid, secureCookies: config.nodeEnv === "production" } });

const server = app.listen(config.port, config.host, () => {
  console.log(`api listening on ${config.host}:${config.port}`);
});
// Bound incoming request/header delivery; idle keep-alive sockets can still be reused by Fly.
server.requestTimeout = 15_000;
server.headersTimeout = 15_000;
server.setTimeout(15_000);
server.keepAliveTimeout = 65_000;

let shuttingDown = false;
function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, shutting down`);
  const force = setTimeout(() => {
    console.error("forced exit after shutdown timeout");
    process.exit(1);
  }, 25_000);
  force.unref();
  clearInterval(walletTimer);
  const drained = Promise.all([stopBookingReconciler(), walletSweep]);
  server.close(() => {
    drained.then(() => pool.end()).then(
      () => process.exit(0),
      (err: unknown) => {
        console.error("shutdown failed:", err instanceof Error ? err.message : "unknown");
        process.exit(1);
      },
    );
  });
  server.closeIdleConnections();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
