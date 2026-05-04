import pino from "pino";
import type { AppConfig } from "./config.js";

export function createLogger(config: Pick<AppConfig, "logLevel" | "nodeEnv">) {
  return pino({
    level: config.logLevel,
    redact: {
      paths: [
        "req.headers.payment-signature",
        "req.headers.x-payment",
        "req.headers.authorization",
        "paymentPayload",
        "paymentSignature",
        "fileBuffer",
        "upstreamUrl"
      ],
      censor: "[redacted]"
    }
  });
}

export type AppLogger = ReturnType<typeof createLogger>;
