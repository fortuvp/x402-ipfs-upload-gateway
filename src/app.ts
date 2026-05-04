import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import { encodePaymentResponseHeader } from "@x402/core/http";
import type { PaymentPayload } from "@x402/core/types";
import type { AppConfig } from "./config.js";
import { RejectingSemaphore } from "./concurrency.js";
import type { PaymentFacilitator } from "./facilitator.js";
import { HttpError, isHttpError } from "./httpError.js";
import { IdempotencyStore, normalizeIdempotencyKey } from "./idempotency.js";
import type { AppLogger } from "./logger.js";
import { parseMultipartUpload, type ParsedUpload } from "./multipart.js";
import { FixedWindowRateLimiter } from "./rateLimit.js";
import type { IpfsUploader } from "./upstream.js";
import {
  buildPaymentRequired,
  buildPaymentRequirements,
  buildResourceInfo,
  IPFS_EVIDENCE_PATH,
  PAYMENT_RESPONSE_HEADER,
  PAYMENT_SIGNATURE_HEADER,
  readPaymentPayload,
  sendPaymentRequired,
  sendPaymentRequiredHead,
  setPaymentResponseHeader,
  validatePaymentPayloadForRequest
} from "./x402.js";

type AppDependencies = {
  config: AppConfig;
  logger: AppLogger;
  facilitator: PaymentFacilitator;
  uploader: IpfsUploader;
};

export function createApp({ config, logger, facilitator, uploader }: AppDependencies) {
  const app = express();
  const prepaymentRateLimiter = new FixedWindowRateLimiter(
    config.prepaymentRateLimitMax,
    config.prepaymentRateLimitWindowMs,
  );
  const paidUploadSemaphore = new RejectingSemaphore(config.paidUploadConcurrency);
  const idempotencyStore = new IdempotencyStore(config.idempotencyTtlMs);

  app.disable("x-powered-by");
  app.set("trust proxy", true);
  app.use(helmet());
  app.use(
    pinoHttp({
      logger,
      redact: ["req.headers.payment-signature", "req.headers.x-payment", "req.headers.authorization"]
    }),
  );

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.head(IPFS_EVIDENCE_PATH, (req, res) => {
    if (!hasPaymentHeader(req)) {
      const rateLimit = prepaymentRateLimiter.check(clientKey(req));
      if (!rateLimit.allowed) {
        res.setHeader("Retry-After", Math.ceil(rateLimit.retryAfterMs / 1000).toString());
        res.status(429).end();
        return;
      }
    }

    sendPaymentRequiredHead(res, buildPaymentRequired(config, buildResourceInfo(req, config)));
  });

  app.post(IPFS_EVIDENCE_PATH, async (req, res, next) => {
    let upload: ParsedUpload | undefined;
    let release: (() => void) | undefined;

    try {
      validateUploadEnvelope(req, config);

      const idempotencyKey = normalizeIdempotencyKey(req.header("idempotency-key"));
      if (idempotencyKey) {
        const cached = idempotencyStore.get(idempotencyKey);
        if (cached) {
          discardRequestBody(req);
          if (cached.paymentResponseHeader) {
            res.setHeader(PAYMENT_RESPONSE_HEADER, cached.paymentResponseHeader);
          }
          res.json(cached.body);
          return;
        }
      }

      const resource = buildResourceInfo(req, config);
      const requirements = buildPaymentRequirements(config);
      const paymentRequired = buildPaymentRequired(config, resource);
      const paymentPayload = readPaymentPayload(req);

      if (!paymentPayload) {
        const rateLimit = prepaymentRateLimiter.check(clientKey(req));
        if (!rateLimit.allowed) {
          discardRequestBody(req);
          res.setHeader("Retry-After", Math.ceil(rateLimit.retryAfterMs / 1000).toString());
          res.status(429).json({
            error: "rate_limited",
            message: "Too many unpaid payment-discovery requests"
          });
          return;
        }

        discardRequestBody(req);
        sendPaymentRequired(res, paymentRequired);
        return;
      }

      const paymentValidationError = validatePayment(paymentPayload, requirements, resource);
      if (paymentValidationError) {
        discardRequestBody(req);
        sendPaymentRequired(res, buildPaymentRequired(config, resource, paymentValidationError.code), {
          code: paymentValidationError.code
        });
        return;
      }

      const verification = await facilitator.verify(paymentPayload, requirements);
      if (!verification.isValid) {
        logger.warn(
          {
            invalidReason: verification.invalidReason,
            payer: verification.payer
          },
          "x402 payment verification failed",
        );
        discardRequestBody(req);
        sendPaymentRequired(
          res,
          buildPaymentRequired(config, resource, verification.invalidReason ?? "payment_invalid"),
          {
            code: verification.invalidReason ?? "payment_invalid"
          },
        );
        return;
      }

      release = paidUploadSemaphore.tryAcquire();
      if (!release) {
        discardRequestBody(req);
        throw new HttpError(503, "Paid upload concurrency limit reached", "paid_uploads_busy");
      }

      upload = await parseMultipartUpload(req, config);

      const settlement = await facilitator.settle(paymentPayload, requirements);
      if (!settlement.success) {
        logger.warn(
          {
            errorReason: settlement.errorReason,
            payer: settlement.payer,
            network: settlement.network
          },
          "x402 payment settlement failed",
        );
        sendPaymentRequired(
          res,
          buildPaymentRequired(config, resource, settlement.errorReason ?? "payment_settlement_failed"),
          {
            code: settlement.errorReason ?? "payment_settlement_failed"
          },
        );
        return;
      }

      const body = await uploader.upload(upload);
      setPaymentResponseHeader(res, settlement);

      if (idempotencyKey) {
        idempotencyStore.set(idempotencyKey, {
          body,
          paymentResponseHeader: encodePaymentResponseHeader(settlement)
        });
      }

      logger.info(
        {
          cids: body.cids,
          payer: settlement.payer,
          transaction: settlement.transaction,
          network: settlement.network,
          bytes: upload.size
        },
        "paid ipfs upload completed",
      );

      res.json(body);
    } catch (error) {
      next(error);
    } finally {
      if (upload) {
        try {
          await upload.cleanup();
        } catch (cleanupError) {
          logger.warn({ err: cleanupError }, "failed to clean up temporary upload file");
        }
      }
      release?.();
    }
  });

  app.use((_req, res) => {
    res.status(404).json({ error: "not_found" });
  });

  app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
    discardRequestBody(req);

    if (res.headersSent) {
      req.log.error({ err: error }, "request failed after headers were sent");
      return;
    }

    if (isHttpError(error)) {
      res.status(error.statusCode).json({
        error: error.code,
        message: error.message
      });
      return;
    }

    req.log.error({ err: error }, "unhandled request failure");
    res.status(500).json({
      error: "internal_server_error"
    });
  });

  return app;
}

function validateUploadEnvelope(req: Request, config: AppConfig): void {
  const contentType = req.header("content-type")?.toLowerCase() ?? "";
  if (!contentType.startsWith("multipart/form-data")) {
    throw new HttpError(415, "POST /ipfs/evidence requires multipart/form-data", "multipart_required");
  }

  const contentLength = req.header("content-length");
  if (!contentLength) {
    throw new HttpError(411, "Content-Length is required for paid uploads", "content_length_required");
  }

  const parsedLength = Number(contentLength);
  if (!Number.isSafeInteger(parsedLength) || parsedLength <= 0) {
    throw new HttpError(400, "Content-Length must be a positive integer", "invalid_content_length");
  }

  if (parsedLength > config.maxUploadBytes) {
    throw new HttpError(413, "Request body exceeds MAX_UPLOAD_BYTES", "request_too_large");
  }
}

function validatePayment(
  paymentPayload: PaymentPayload,
  requirements: ReturnType<typeof buildPaymentRequirements>,
  resource: ReturnType<typeof buildResourceInfo>,
): HttpError | undefined {
  try {
    validatePaymentPayloadForRequest(paymentPayload, requirements, resource);
    return undefined;
  } catch (error) {
    if (isHttpError(error)) return error;
    throw error;
  }
}

function hasPaymentHeader(req: Request): boolean {
  return Boolean(req.header(PAYMENT_SIGNATURE_HEADER) ?? req.header("x-payment"));
}

function clientKey(req: Request): string {
  return req.ip || req.socket.remoteAddress || "unknown";
}

function discardRequestBody(req: Request): void {
  if (!req.readableEnded && !req.destroyed) {
    req.resume();
  }
}
