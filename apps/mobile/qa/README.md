# Native parity QA (React Native Web, supplemental)

`node apps/mobile/qa/rnw-smoke.cjs [--no-build] [--out DIR] [--only catalogue,session,...]`

Exports the Expo app for web against a loopback mock API (`mock-api.cjs`, port 4898, UI on 8088), runs Chrome via
playwright-core at 390 px phone and 820 px tablet, light and dark, saves screenshots and `report.json`.
Fixtures are validated with the real `@demo/contracts` zod schemas. Any mutation outside the allowlist in
`mock-api.cjs` gets 403 and fails the run; non-loopback requests are aborted (photos get a 1px PNG). No AI,
payment, payout or account call is possible. Steps report PASS / FAIL / MISSING (control absent = parity gap).

This is NOT native validation: gestures, keyboard, photo picker, location, safe areas and AsyncStorage need a simulator/device.
Env: PLAYWRIGHT_CORE, CHROME, UI_PORT, API_PORT. Needs a root `node_modules` (symlink allowed; no lockfile changes).

## QR checkout (RN Web, supplemental)

`node apps/mobile/qa/qr-checkout-flow.cjs` (ports 4964 UI / 4965 API; `--no-build` reuses the export). It exercises the real RN-Web UI against `mock-api.cjs`, which also serves a loopback stand-in `/pay#token=` phone page and in-memory mint/inspect/resolve. Covered: Swish-only at zero wallet, numeric test-number validation (never sent or persisted), the on-screen QR decoded by macOS CoreImage (`decode-qr.swift`) to the exact link, delayed auto-mint after Pay, reload/no auto-mint, same-account relogin discarding old and late tokens, server-polled success and failure, mint failure plus 409 chosen state, the wallet cover rule, and QR-gated replacement. This is not device validation.
