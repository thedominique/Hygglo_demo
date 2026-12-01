# @demo/mobile — Dominique Hygglo Demo (iOS / Android)

Expo SDK 58, React Native 0.88.1 and shared TypeScript/Zod contracts. These are native screens, not a WebView. The app and website use the same demo API; all accounts, rentals and money are fictional.

## Screens and behaviour

- Rent: paged catalogue, search and rule-based assistant, city/date/category/occasion filters, sorting, related items, galleries and loading/error placeholders. Back preserves the catalogue.
- Account: demo sign-in, incoming and outgoing requests, confirmed bookings, history, profile city, own listings, wallet and simulated withdrawal. Switching accounts hides old private content.
- Create/edit: photo library or camera, ordered photos and Make cover, editable title/description/category/price, explicit server-side photo suggestions, review and publish.
- Listing checkout: progressive date selection, message, wallet/Swish split, refund choice, verified status and immutable recovery for unknown outcomes. Request details support safe replacement, cancellation where allowed and history links.
- About: current integrations and demo limitations. Tests shows actual developer-run reports and a separate device-local manual checklist; Test steps is an opt-in local guide, never an automated payment or publication.

The standalone Swish lab stays on the website. Favourites and chat are retired. Native permission prompts, gestures and keyboard behaviour must be checked on the target device; a web-rendered React Native test is not an iOS/Android runtime test.

## Run on a phone

From the repository root:

```sh
npm install
npm run build --workspace @demo/contracts
EXPO_PUBLIC_API_BASE_URL=https://dominique-hygglo-demo-api.fly.dev npm run start --workspace @demo/mobile -- --lan --port 8083
```

Install Expo Go compatible with SDK 58. Keep the phone and Mac on the same network, leave the development server running, and scan its QR code (iOS Camera, or Expo Go on Android). This is a development preview, not an App Store or Play Store release. Press `i` for an installed iOS Simulator, or `a` for an available Android emulator. No EAS account or paid build service is required.

Use only the supplied fictional demo accounts and non-personal example content. Requesting photo suggestions can consume the shared demo's bounded OpenAI allowance. Ordinary browsing, rule-based search and this app's tests do not need an OpenAI key.

## Configuration and recovery

`EXPO_PUBLIC_API_BASE_URL` is public and inlined into the bundle. Its default is the live demo API. For a local API use `http://127.0.0.1:4000` on iOS Simulator, `http://10.0.2.2:4000` on Android emulator, or the Mac's LAN address for a phone. Never put credentials or server secrets in an `EXPO_PUBLIC_` variable. Restart Metro after changing it.

Native sessions use the platform cookie store. Public reads do not need an account. Durable pending operations are account-bound and stored before submission; unknown outcomes retain their original operation ID and payload instead of creating a fresh request. Prepared listing JPEGs are stored privately so retries after restart can use the same bytes. Do not clear app storage to work around an unknown payment or publication: inspect/recover the existing operation first.

## Verification commands

```sh
npm run typecheck --workspace @demo/mobile
npm test --workspace @demo/mobile
npm run build --workspace @demo/mobile
npm run doctor --workspace @demo/mobile
```

`build` exports iOS, Android and optional web bundles to `dist/`; it does not install a signed standalone application. The optional web target needs API CORS configuration and is not the deployed Next.js website. Mocked browser checks, where present under `qa/`, validate React Native Web controls without real provider calls; they do not verify the camera, OS cookie store, native dialogs, gestures or physical-device networking.

## React version

Expo SDK 58 lists React/React-DOM 19.3.0; this workspace uses the compatible 19.3.1 patch shared with Next.js to avoid duplicate React instances. `expo.install.exclude` excludes those two pins from the recommended-version check. Bundle success alone does not establish runtime correctness; keep simulator and physical-device results separate in `TODO.md`.
