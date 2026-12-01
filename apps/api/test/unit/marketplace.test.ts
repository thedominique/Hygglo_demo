import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { bookingCreateSchema } from "@demo/contracts";
import { hashPassword, verifyPassword, hashToken, sessionToken, sessionCookie } from "../../src/auth.ts";
import { bookingDays, calendarBounds, createMarketplaceRouter } from "../../src/marketplace.ts";
import express from "express";
import type pg from "pg";

test("passwords use unique salts and constant-length verified hashes", async () => {
  const first = await hashPassword("Demo-Anna-2026!");
  assert.notEqual(first, await hashPassword("Demo-Anna-2026!"));
  assert.equal(await verifyPassword("Demo-Anna-2026!", first), true);
  assert.equal(await verifyPassword("wrong", first), false);
  assert.equal(await verifyPassword("wrong"), false);
  assert.equal(first.includes("Demo-Anna"), false);
});
test("session parser is strict and cookies are scoped and secure", () => {
  const token = "a".repeat(64);
  assert.equal(sessionToken(`other=x; demo_session=${token}`), token);
  assert.equal(sessionToken(`demo_session=${token}; demo_session=${token}`), undefined);
  assert.equal(sessionToken("demo_session=not-a-token"), undefined);
  assert.equal(hashToken(token).length, 64);
  assert.match(sessionCookie(token, true), /Path=\/; HttpOnly; SameSite=Lax; Max-Age=604800; Secure/);
  assert.match(sessionCookie("", false, 0), /Max-Age=0$/);
});
test("inclusive calendar arithmetic validates limits, leap days, reversed and impossible dates", () => {
  const now = new Date("2028-02-28T23:59:00Z");
  assert.equal(bookingDays("2028-02-28", "2028-03-01", now), 3);
  assert.equal(bookingDays("2028-02-28", "2028-02-28", now), 1);
  assert.equal(calendarBounds(now).maxDate, "2029-02-27");
  for (const [start, end] of [["2028-02-27", "2028-02-28"], ["2028-03-01", "2028-02-28"], ["2028-02-28", "2028-03-29"], ["2029-02-28", "2029-02-28"]]) {
    assert.throws(() => bookingDays(start!, end!, now), /Choose/);
  }
  assert.equal(bookingCreateSchema.safeParse({ listingId: "00000000-0000-4000-8000-000000000001", requestId: "00000000-0000-4000-8000-000000000002", startDate: "2027-02-29", endDate: "2027-03-01" }).success, false);
});
test("unauthenticated routes, origins and malformed bodies fail before database access", async () => {
  const pool = { query: () => { throw new Error("must not access DB"); } } as unknown as pg.Pool;
  const app = express(); app.use("/v1", createMarketplaceRouter({ pool, corsOrigins: ["https://demo.example"] }));
  for (const path of ["bookings", "conversations", "conversations/00000000-0000-4000-8000-000000000001/messages"]) {
    const response = await request(app).get(`/v1/${path}`);
    assert.equal(response.status, 401); assert.equal(response.headers["cache-control"], "no-store");
  }
  assert.equal((await request(app).post("/v1/auth/login").set("Origin", "https://evil.example").send({})).status, 403);
  assert.equal((await request(app).post("/v1/auth/login").send({ email: "bad", password: "x" })).status, 400);
  assert.equal((await request(app).post("/v1/auth/login").set("Content-Type", "application/json").send("{bad")).status, 400);
  assert.equal((await request(app).post("/v1/auth/login").send({ value: "x".repeat(13_000) })).status, 413);
  assert.deepEqual((await request(app).get("/v1/auth/session")).body, { user: null });
});
test("retired favorite paths are 404 without database access", async () => {
  let reads = 0;
  const pool = { query: () => { reads++; throw new Error("must not access DB"); }, connect: () => { throw new Error("must not connect"); } } as unknown as pg.Pool;
  const app = express(); app.use("/v1", createMarketplaceRouter({ pool }));
  for (const cookie of [undefined, `demo_session=${"a".repeat(64)}`]) {
    for (const path of ["favorites", "favorites/00000000-0000-4000-8000-000000000001", "favorites/not-an-id"]) {
      for (const method of ["get", "put", "delete", "post"] as const) {
        const req = request(app)[method](`/v1/${path}`).set("Origin", "https://untrusted.example");
        if (cookie) req.set("Cookie", cookie);
        const response = await req.set("Content-Type", "application/json").send("{invalid");
        assert.equal(response.status, 404, `${method} ${path}`);
      }
    }
  }
  assert.equal(reads, 0);
});
test("invalid booking notes fail before transactions, wallet reservations or payment reconciliation", async () => {
  let reads = 0;
  const pool = {
    query: async () => { reads++; return { rows: [{ id: "00000000-0000-4000-8000-000000000003", name: "Fictional renter", email: "renter@demo.example" }] }; },
    connect: () => { throw new Error("must not open a booking transaction"); },
  } as unknown as pg.Pool;
  const app = express(); app.use("/v1", createMarketplaceRouter({ pool }));
  for (const note of ["x".repeat(1001), 3, null, {}, []]) {
    const response = await request(app).post("/v1/bookings").set("Cookie", `demo_session=${"a".repeat(64)}`).send({
      listingId: "00000000-0000-4000-8000-000000000001", requestId: "00000000-0000-4000-8000-000000000002",
      startDate: "2027-01-01", endDate: "2027-01-01", note,
    });
    assert.equal(response.status, 400, JSON.stringify(response.body));
    assert.equal(response.body.error.code, "invalid_request");
  }
  assert.equal(reads, 5); // Authentication lookup only; no mutable operations.
});
test("login bursts are limited without leaking authentication details", async () => {
  const pool = {} as pg.Pool;
  const app = express(); app.use(createMarketplaceRouter({ pool }));
  for (let attempt = 0; attempt < 15; attempt++) assert.equal((await request(app).post("/auth/login").send({})).status, 400);
  const limited = await request(app).post("/auth/login").send({});
  assert.equal(limited.status, 429); assert.equal(limited.headers["retry-after"], "60");
});
