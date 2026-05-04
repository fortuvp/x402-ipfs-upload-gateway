import type { Request, Response } from "express";
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader
} from "@x402/core/http";
import type {
  PaymentPayload,
  PaymentRequired,
  PaymentRequirements,
  ResourceInfo,
  SettleResponse
} from "@x402/core/types";
import type { AppConfig } from "./config.js";
import { HttpError } from "./httpError.js";

export const PAYMENT_REQUIRED_HEADER = "PAYMENT-REQUIRED";
export const PAYMENT_SIGNATURE_HEADER = "PAYMENT-SIGNATURE";
export const LEGACY_PAYMENT_HEADER = "X-PAYMENT";
export const PAYMENT_RESPONSE_HEADER = "PAYMENT-RESPONSE";
export const IPFS_EVIDENCE_PATH = "/ipfs/evidence";

export function buildResourceInfo(req: Request, config: AppConfig): ResourceInfo {
  const baseUrl = config.publicBaseUrl ?? `${req.protocol}://${req.get("host")}`;
  return {
    url: new URL(IPFS_EVIDENCE_PATH, ensureTrailingSlash(baseUrl)).toString(),
    description: "Paid IPFS evidence upload",
    mimeType: "application/json"
  };
}

export function buildPaymentRequirements(config: AppConfig): PaymentRequirements {
  return {
    scheme: config.uploadScheme,
    network: config.uploadNetwork,
    amount: config.uploadPriceAtoms,
    asset: config.uploadAssetAddress,
    payTo: config.merchantAddress,
    maxTimeoutSeconds: config.paymentMaxTimeoutSeconds,
    extra: {
      assetTransferMethod: config.uploadAssetTransferMethod,
      assetDecimals: config.uploadAssetDecimals,
      name: config.uploadAssetName,
      version: config.uploadAssetVersion
    }
  };
}

export function buildPaymentRequired(
  config: AppConfig,
  resource: ResourceInfo,
  error?: string,
): PaymentRequired {
  return {
    x402Version: 2,
    error,
    resource,
    accepts: [buildPaymentRequirements(config)],
    extensions: {}
  };
}

export function sendPaymentRequired(
  res: Response,
  paymentRequired: PaymentRequired,
  body: Record<string, unknown> = {},
): void {
  res.setHeader(PAYMENT_REQUIRED_HEADER, encodePaymentRequiredHeader(paymentRequired));
  res.status(402).json({
    error: paymentRequired.error ?? "payment_required",
    ...body
  });
}

export function sendPaymentRequiredHead(res: Response, paymentRequired: PaymentRequired): void {
  res.setHeader(PAYMENT_REQUIRED_HEADER, encodePaymentRequiredHeader(paymentRequired));
  res.status(402).end();
}

export function readPaymentPayload(req: Request): PaymentPayload | undefined {
  const headerValue = req.header(PAYMENT_SIGNATURE_HEADER) ?? req.header(LEGACY_PAYMENT_HEADER);
  if (!headerValue) return undefined;

  try {
    return decodePaymentSignatureHeader(headerValue);
  } catch (error) {
    throw new HttpError(
      400,
      error instanceof Error ? error.message : "Invalid payment signature header",
      "invalid_payment_signature_header",
    );
  }
}

export function validatePaymentPayloadForRequest(
  paymentPayload: PaymentPayload,
  requirements: PaymentRequirements,
  resource: ResourceInfo,
): void {
  if (paymentPayload.x402Version !== 2) {
    throw new HttpError(402, "Only x402 v2 payments are accepted", "unsupported_x402_version");
  }

  if (paymentPayload.resource?.url && paymentPayload.resource.url !== resource.url) {
    throw new HttpError(402, "Payment targets a different resource", "payment_resource_mismatch");
  }

  const accepted = paymentPayload.accepted;
  if (
    accepted.scheme !== requirements.scheme ||
    accepted.network !== requirements.network ||
    accepted.amount !== requirements.amount ||
    accepted.asset.toLowerCase() !== requirements.asset.toLowerCase() ||
    accepted.payTo.toLowerCase() !== requirements.payTo.toLowerCase()
  ) {
    throw new HttpError(402, "Payment requirements do not match this upload route", "payment_mismatch");
  }
}

export function setPaymentResponseHeader(res: Response, settleResponse: SettleResponse): void {
  res.setHeader(PAYMENT_RESPONSE_HEADER, encodePaymentResponseHeader(settleResponse));
}

function ensureTrailingSlash(value: string): string {
  return value.endsWith("/") ? value : `${value}/`;
}
