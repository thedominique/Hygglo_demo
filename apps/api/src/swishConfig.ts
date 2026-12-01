import { X509Certificate, createPrivateKey } from "node:crypto";
import { createSecureContext } from "node:tls";
import { SWISH_MAX_AMOUNT_ORE, type SwishConfig } from "@demo/contracts";

export const MSS_ORIGIN = "https://mss.cpc.getswish.net";
export const MSS_BASE_PATH = "/swish-cpcapi";
export const FIXTURES = {
  merchantAlias: "1234679304", testPayerAlias: "4671234768",
  testPayeeAlias: "46722334455", testPayeeSsn: "197501088327",
} as const;
export const CALLBACK_BASE = "https://dominique-hygglo-demo-api.fly.dev";

export type SwishSettings = {
  apiKey: string;
  callbackSecret: string;
  callbackBase: string;
  cert: Buffer;
  key: Buffer;
  ca: Buffer;
  signingKey: ReturnType<typeof createPrivateKey>;
  signingSerial: string;
};
export type SwishConfiguration = { public: SwishConfig; settings?: SwishSettings };

/** Fail closed for this optional subsystem, without breaking the catalogue or exposing diagnostics. */
export function loadSwishConfig(env: NodeJS.ProcessEnv = process.env): SwishConfiguration {
  const unavailable: SwishConfiguration = { public: {
    environment: "mss", available: false, ...FIXTURES, maxAmountOre: SWISH_MAX_AMOUNT_ORE,
    reason: "Swish simulator is not configured.",
  } };
  if (env.SWISH_ENABLED !== "true") return unavailable;
  try {
    if (env.SWISH_CALLBACK_BASE_URL !== CALLBACK_BASE) return unavailable;
    const apiKey = env.DEMO_API_KEY ?? "";
    const callbackSecret = env.SWISH_CALLBACK_SECRET ?? "";
    if (apiKey.length < 32 || callbackSecret.length < 32) return unavailable;
    const decode = (name: string) => {
      const value = env[name] ?? "";
      if (!value || value.length > 100000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new Error("configuration");
      return Buffer.from(value, "base64");
    };
    const cert = decode("SWISH_TLS_CERT_BASE64");
    const key = decode("SWISH_TLS_KEY_BASE64");
    const ca = decode("SWISH_CA_BASE64");
    const signingCert = new X509Certificate(decode("SWISH_SIGNING_CERT_BASE64"));
    const tlsCert = new X509Certificate(cert);
    const signingKey = createPrivateKey(decode("SWISH_SIGNING_KEY_BASE64"));
    if (!tlsCert.checkPrivateKey(createPrivateKey(key)) || !signingCert.checkPrivateKey(signingKey)) return unavailable;
    for (const certificate of [tlsCert, signingCert]) {
      if (Date.now() < Date.parse(certificate.validFrom) || Date.now() >= Date.parse(certificate.validTo)) return unavailable;
    }
    if (signingKey.asymmetricKeyType !== "rsa") return unavailable;
    createSecureContext({ cert, key, ca, minVersion: "TLSv1.2" });
    return {
      public: { environment: "mss", available: true, ...FIXTURES, maxAmountOre: SWISH_MAX_AMOUNT_ORE },
      settings: { apiKey, callbackSecret, callbackBase: CALLBACK_BASE, cert, key, ca, signingKey, signingSerial: signingCert.serialNumber.toUpperCase() },
    };
  } catch {
    return unavailable;
  }
}
