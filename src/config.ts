import { z } from "zod";

export const DEFAULT_BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const DEFAULT_CDP_FACILITATOR_URL = "https://api.cdp.coinbase.com/platform/v2/x402";
export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

const booleanFromEnv = z
  .union([z.boolean(), z.string(), z.undefined()])
  .transform(value => {
    if (typeof value === "boolean") return value;
    if (typeof value !== "string") return false;
    return ["1", "true", "yes", "on"].includes(value.toLowerCase());
  });

const numericEnv = (defaultValue: number) =>
  z
    .union([z.number(), z.string(), z.undefined()])
    .transform(value => {
      if (typeof value === "number") return value;
      if (typeof value === "string" && value.trim() !== "") return Number(value);
      return defaultValue;
    })
    .pipe(z.number().int().nonnegative());

const positiveNumericEnv = (defaultValue: number) =>
  numericEnv(defaultValue).pipe(z.number().int().positive());

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: positiveNumericEnv(3000),
  PUBLIC_BASE_URL: z.string().url().optional(),
  FACILITATOR_URL: z.string().url().default(DEFAULT_CDP_FACILITATOR_URL),
  FACILITATOR_API_KEY: z.string().optional(),
  CDP_API_KEY_ID: z.string().optional(),
  CDP_API_KEY_SECRET: z.string().optional(),
  REQUIRE_FACILITATOR_SUPPORTED: booleanFromEnv.default(false),
  IPFS_UPLOAD_NETWORK: z
    .string()
    .regex(/^[a-z0-9]+:[A-Za-z0-9._-]+$/)
    .default("eip155:8453"),
  IPFS_UPLOAD_SCHEME: z.literal("exact").default("exact"),
  IPFS_UPLOAD_ASSET_ADDRESS: z
    .string()
    .regex(/^0x[a-fA-F0-9]{40}$/)
    .default(DEFAULT_BASE_USDC),
  IPFS_UPLOAD_ASSET_DECIMALS: positiveNumericEnv(6),
  IPFS_UPLOAD_ASSET_NAME: z.string().min(1).default("USD Coin"),
  IPFS_UPLOAD_ASSET_VERSION: z.string().min(1).default("2"),
  IPFS_UPLOAD_ASSET_TRANSFER_METHOD: z.enum(["permit2", "eip3009"]).default("eip3009"),
  IPFS_UPLOAD_PRICE_USDC_ATOMS: z
    .string()
    .regex(/^[1-9][0-9]*$/)
    .default("10000"),
  PAYMENT_MAX_TIMEOUT_SECONDS: positiveNumericEnv(300),
  MERCHANT_ADDRESS: z
    .string()
    .regex(/^0x[a-fA-F0-9]{40}$/)
    .default(ZERO_ADDRESS),
  IPFS_UPSTREAM_URL: z.string().url(),
  IPFS_UPSTREAM_SECRET: z.string().optional(),
  IPFS_UPSTREAM_SECRET_HEADER: z.string().min(1).default("X-Internal-Upload-Secret"),
  MAX_UPLOAD_BYTES: positiveNumericEnv(5_000_000),
  ALLOWED_MIME_TYPES: z
    .string()
    .default("application/json,text/plain,application/octet-stream,image/png,image/jpeg,image/webp"),
  PREPAYMENT_RATE_LIMIT_WINDOW_MS: positiveNumericEnv(60_000),
  PREPAYMENT_RATE_LIMIT_MAX: positiveNumericEnv(30),
  PAID_UPLOAD_CONCURRENCY: positiveNumericEnv(4),
  IDEMPOTENCY_TTL_MS: positiveNumericEnv(86_400_000),
  LOG_LEVEL: z.string().default("info")
});

export type AppConfig = {
  nodeEnv: "development" | "test" | "production";
  port: number;
  publicBaseUrl?: string;
  facilitatorUrl: string;
  facilitatorApiKey?: string;
  cdpApiKeyId?: string;
  cdpApiKeySecret?: string;
  requireFacilitatorSupported: boolean;
  uploadNetwork: `${string}:${string}`;
  uploadScheme: "exact";
  uploadAssetAddress: `0x${string}`;
  uploadAssetDecimals: number;
  uploadAssetName: string;
  uploadAssetVersion: string;
  uploadAssetTransferMethod: "permit2" | "eip3009";
  uploadPriceAtoms: string;
  paymentMaxTimeoutSeconds: number;
  merchantAddress: `0x${string}`;
  ipfsUpstreamUrl: string;
  ipfsUpstreamSecret?: string;
  ipfsUpstreamSecretHeader: string;
  maxUploadBytes: number;
  allowedMimeTypes: Set<string>;
  prepaymentRateLimitWindowMs: number;
  prepaymentRateLimitMax: number;
  paidUploadConcurrency: number;
  idempotencyTtlMs: number;
  logLevel: string;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.parse(env);

  if (parsed.NODE_ENV === "production" && parsed.MERCHANT_ADDRESS === ZERO_ADDRESS) {
    throw new Error("MERCHANT_ADDRESS must be set to a real recipient before production start");
  }

  const cdpApiKeyId = emptyToUndefined(parsed.CDP_API_KEY_ID);
  const cdpApiKeySecret = emptyToUndefined(parsed.CDP_API_KEY_SECRET);
  const requireFacilitatorSupported =
    parsed.REQUIRE_FACILITATOR_SUPPORTED || parsed.NODE_ENV === "production";
  if (requireFacilitatorSupported && isCdpFacilitatorUrl(parsed.FACILITATOR_URL)) {
    if (!cdpApiKeyId || !cdpApiKeySecret) {
      throw new Error("CDP_API_KEY_ID and CDP_API_KEY_SECRET are required for the CDP x402 facilitator");
    }
  }

  return {
    nodeEnv: parsed.NODE_ENV,
    port: parsed.PORT,
    publicBaseUrl: parsed.PUBLIC_BASE_URL,
    facilitatorUrl: parsed.FACILITATOR_URL,
    facilitatorApiKey: emptyToUndefined(parsed.FACILITATOR_API_KEY),
    cdpApiKeyId,
    cdpApiKeySecret,
    requireFacilitatorSupported,
    uploadNetwork: parsed.IPFS_UPLOAD_NETWORK as `${string}:${string}`,
    uploadScheme: parsed.IPFS_UPLOAD_SCHEME,
    uploadAssetAddress: parsed.IPFS_UPLOAD_ASSET_ADDRESS as `0x${string}`,
    uploadAssetDecimals: parsed.IPFS_UPLOAD_ASSET_DECIMALS,
    uploadAssetName: parsed.IPFS_UPLOAD_ASSET_NAME,
    uploadAssetVersion: parsed.IPFS_UPLOAD_ASSET_VERSION,
    uploadAssetTransferMethod: parsed.IPFS_UPLOAD_ASSET_TRANSFER_METHOD,
    uploadPriceAtoms: parsed.IPFS_UPLOAD_PRICE_USDC_ATOMS,
    paymentMaxTimeoutSeconds: parsed.PAYMENT_MAX_TIMEOUT_SECONDS,
    merchantAddress: parsed.MERCHANT_ADDRESS as `0x${string}`,
    ipfsUpstreamUrl: parsed.IPFS_UPSTREAM_URL,
    ipfsUpstreamSecret: emptyToUndefined(parsed.IPFS_UPSTREAM_SECRET),
    ipfsUpstreamSecretHeader: parsed.IPFS_UPSTREAM_SECRET_HEADER,
    maxUploadBytes: parsed.MAX_UPLOAD_BYTES,
    allowedMimeTypes: parseMimeTypes(parsed.ALLOWED_MIME_TYPES),
    prepaymentRateLimitWindowMs: parsed.PREPAYMENT_RATE_LIMIT_WINDOW_MS,
    prepaymentRateLimitMax: parsed.PREPAYMENT_RATE_LIMIT_MAX,
    paidUploadConcurrency: parsed.PAID_UPLOAD_CONCURRENCY,
    idempotencyTtlMs: parsed.IDEMPOTENCY_TTL_MS,
    logLevel: parsed.LOG_LEVEL
  };
}

function parseMimeTypes(value: string): Set<string> {
  return new Set(
    value
      .split(",")
      .map(item => item.trim().toLowerCase())
      .filter(Boolean),
  );
}

function emptyToUndefined(value?: string): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function isCdpFacilitatorUrl(value: string): boolean {
  return new URL(value).hostname === "api.cdp.coinbase.com";
}
