import { createCdpAuthHeaders } from "@coinbase/x402";
import { HTTPFacilitatorClient } from "@x402/core/server";
import type {
  PaymentPayload,
  PaymentRequirements,
  SettleResponse,
  SupportedResponse,
  VerifyResponse
} from "@x402/core/types";
import type { AppConfig } from "./config.js";
import type { AppLogger } from "./logger.js";

export interface PaymentFacilitator {
  verify(paymentPayload: PaymentPayload, paymentRequirements: PaymentRequirements): Promise<VerifyResponse>;
  settle(paymentPayload: PaymentPayload, paymentRequirements: PaymentRequirements): Promise<SettleResponse>;
  getSupported(): Promise<SupportedResponse>;
}

export function createFacilitatorClient(config: AppConfig): PaymentFacilitator {
  return new HTTPFacilitatorClient({
    url: config.facilitatorUrl,
    createAuthHeaders: createAuthHeaders(config)
  });
}

export async function ensureFacilitatorSupportsPayment(
  facilitator: PaymentFacilitator,
  config: AppConfig,
  logger: AppLogger,
): Promise<void> {
  if (!config.requireFacilitatorSupported) {
    logger.warn(
      {
        network: config.uploadNetwork,
        scheme: config.uploadScheme
      },
      "facilitator supported-kind check skipped; enable REQUIRE_FACILITATOR_SUPPORTED for production",
    );
    return;
  }

  const supported = await facilitator.getSupported();
  const supportedKind = supported.kinds.find(
    kind =>
      kind.x402Version === 2 &&
      kind.scheme === config.uploadScheme &&
      kind.network === config.uploadNetwork,
  );

  if (!supportedKind) {
    throw new Error(
      `Facilitator does not advertise x402 v2 ${config.uploadScheme} support on ${config.uploadNetwork}`,
    );
  }

  logger.info(
    {
      network: config.uploadNetwork,
      scheme: config.uploadScheme,
      extensions: supported.extensions
    },
    "facilitator support confirmed",
  );
}

function createAuthHeaders(config: AppConfig) {
  if (isCdpFacilitatorUrl(config.facilitatorUrl)) {
    return createCdpAuthHeaders(config.cdpApiKeyId, config.cdpApiKeySecret);
  }

  if (!config.facilitatorApiKey) return undefined;

  return async () => {
    const auth = { Authorization: `Bearer ${config.facilitatorApiKey}` };
    return {
      verify: auth,
      settle: auth,
      supported: auth
    };
  };
}

function isCdpFacilitatorUrl(value: string): boolean {
  return new URL(value).hostname === "api.cdp.coinbase.com";
}
