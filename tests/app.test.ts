import { encodePaymentSignatureHeader } from "@x402/core/http";
import type {
  PaymentPayload,
  PaymentRequirements,
  SettleResponse,
  SupportedResponse,
  VerifyResponse
} from "@x402/core/types";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import request from "supertest";
import { createApp } from "../src/app.js";
import type { AppConfig } from "../src/config.js";
import { loadConfig } from "../src/config.js";
import type { PaymentFacilitator } from "../src/facilitator.js";
import { HttpError } from "../src/httpError.js";
import { createLogger } from "../src/logger.js";
import type { ParsedUpload } from "../src/multipart.js";
import type { IpfsUploadResponse, IpfsUploader } from "../src/upstream.js";
import { buildPaymentRequirements } from "../src/x402.js";

describe("x402 paid IPFS upload wrapper", () => {
  it("includes Base USDC EIP-712 metadata in exact payment requirements", () => {
    const config = baseConfig();
    const requirements = buildPaymentRequirements(config);

    assert.equal(requirements.extra?.name, "USD Coin");
    assert.equal(requirements.extra?.version, "2");
    assert.equal(requirements.extra?.assetTransferMethod, "eip3009");
  });

  it("requires CDP API credentials when the CDP facilitator support check is enabled", () => {
    assert.throws(
      () =>
        loadConfig({
          NODE_ENV: "development",
          FACILITATOR_URL: "https://api.cdp.coinbase.com/platform/v2/x402",
          IPFS_UPSTREAM_URL: "https://upstream.test/upload",
          REQUIRE_FACILITATOR_SUPPORTED: "true",
          MERCHANT_ADDRESS: "0x1111111111111111111111111111111111111111"
        }),
      /CDP_API_KEY_ID and CDP_API_KEY_SECRET/,
    );
  });

  it("requires IPFS_UPSTREAM_URL to avoid hardcoded public upstream defaults", () => {
    assert.throws(
      () =>
        loadConfig({
          NODE_ENV: "test",
          FACILITATOR_URL: "http://facilitator.test",
          MERCHANT_ADDRESS: "0x1111111111111111111111111111111111111111"
        }),
      /IPFS_UPSTREAM_URL/,
    );
  });

  it("returns 402 for unpaid uploads without calling facilitator or upstream", async () => {
    const harness = createHarness();

    const response = await request(harness.app)
      .post("/ipfs/evidence")
      .attach("file", Buffer.from("{}"), {
        filename: "item.json",
        contentType: "application/json"
      });

    assert.equal(response.status, 402);
    assert.ok(response.headers["payment-required"]);
    assert.equal(harness.facilitator.verifyCalls, 0);
    assert.equal(harness.facilitator.settleCalls, 0);
    assert.equal(harness.uploader.uploadCalls, 0);
  });

  it("rejects invalid verified payments before parsing or uploading the file", async () => {
    const harness = createHarness({
      facilitator: {
        verifyResponse: {
          isValid: false,
          invalidReason: "invalid_exact_evm_invalid_signature"
        }
      }
    });

    const response = await request(harness.app)
      .post("/ipfs/evidence")
      .set("PAYMENT-SIGNATURE", paymentHeader(harness.config))
      .attach("file", Buffer.from("{}"), {
        filename: "item.json",
        contentType: "application/json"
      });

    assert.equal(response.status, 402);
    assert.equal(response.body.code, "invalid_exact_evm_invalid_signature");
    assert.equal(harness.facilitator.verifyCalls, 1);
    assert.equal(harness.facilitator.settleCalls, 0);
    assert.equal(harness.uploader.uploadCalls, 0);
  });

  it("settles a valid payment before forwarding the upload upstream", async () => {
    const harness = createHarness();

    const response = await request(harness.app)
      .post("/ipfs/evidence")
      .set("PAYMENT-SIGNATURE", paymentHeader(harness.config))
      .attach("file", Buffer.from("{\"ok\":true}"), {
        filename: "item.json",
        contentType: "application/json"
      });

    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { cids: ["/ipfs/bafy-test"] });
    assert.ok(response.headers["payment-response"]);
    assert.deepEqual(harness.order, ["verify", "settle", "upload"]);
  });

  it("does not expose the hidden upstream URL when upstream upload fails", async () => {
    const harness = createHarness({
      uploader: {
        error: new HttpError(502, "IPFS upload service failed", "ipfs_upstream_failed")
      }
    });

    const response = await request(harness.app)
      .post("/ipfs/evidence")
      .set("PAYMENT-SIGNATURE", paymentHeader(harness.config))
      .attach("file", Buffer.from("{}"), {
        filename: "item.json",
        contentType: "application/json"
      });

    assert.equal(response.status, 502);
    assert.match(response.text, /ipfs_upstream_failed/);
    assert.doesNotMatch(response.text, new RegExp(escapeRegExp(harness.config.ipfsUpstreamUrl)));
    assert.deepEqual(harness.order, ["verify", "settle", "upload"]);
  });

  it("rejects oversized requests before payment verification", async () => {
    const harness = createHarness({
      config: {
        maxUploadBytes: 25
      }
    });

    const response = await request(harness.app)
      .post("/ipfs/evidence")
      .set("PAYMENT-SIGNATURE", paymentHeader(harness.config))
      .attach("file", Buffer.alloc(100), {
        filename: "item.json",
        contentType: "application/json"
      });

    assert.equal(response.status, 413);
    assert.equal(harness.facilitator.verifyCalls, 0);
    assert.equal(harness.uploader.uploadCalls, 0);
  });
});

type HarnessOverrides = {
  config?: Partial<AppConfig>;
  facilitator?: {
    verifyResponse?: VerifyResponse;
    settleResponse?: SettleResponse;
  };
  uploader?: {
    response?: IpfsUploadResponse;
    error?: Error;
  };
};

function createHarness(overrides: HarnessOverrides = {}) {
  const config = {
    ...baseConfig(),
    ...overrides.config
  };
  const order: string[] = [];
  const logger = createLogger(config);
  const facilitator = new FakeFacilitator(config, order, overrides.facilitator);
  const uploader = new FakeUploader(order, overrides.uploader);
  const app = createApp({
    config,
    logger,
    facilitator,
    uploader
  });

  return {
    app,
    config,
    facilitator,
    uploader,
    order
  };
}

function baseConfig(): AppConfig {
  return loadConfig({
    NODE_ENV: "test",
    PORT: "3000",
    PUBLIC_BASE_URL: "http://example.test",
    FACILITATOR_URL: "http://facilitator.test",
    REQUIRE_FACILITATOR_SUPPORTED: "false",
    IPFS_UPSTREAM_URL: "https://upstream.test/upload",
    MERCHANT_ADDRESS: "0x1111111111111111111111111111111111111111",
    LOG_LEVEL: "silent"
  });
}

function paymentHeader(config: AppConfig): string {
  const requirements = buildPaymentRequirements(config);
  const payload: PaymentPayload = {
    x402Version: 2,
    resource: {
      url: "http://example.test/ipfs/evidence",
      description: "Paid IPFS evidence upload",
      mimeType: "application/json"
    },
    accepted: requirements,
    payload: {
      signature: "0x1234",
      authorization: {
        from: "0x2222222222222222222222222222222222222222",
        to: requirements.payTo,
        value: requirements.amount,
        validAfter: "0",
        validBefore: "9999999999",
        nonce: "0x0000000000000000000000000000000000000000000000000000000000000001"
      }
    },
    extensions: {}
  };

  return encodePaymentSignatureHeader(payload);
}

class FakeFacilitator implements PaymentFacilitator {
  verifyCalls = 0;
  settleCalls = 0;
  private readonly verifyResponse: VerifyResponse;
  private readonly settleResponse: SettleResponse;

  constructor(
    private readonly config: AppConfig,
    private readonly order: string[],
    overrides: HarnessOverrides["facilitator"] = {},
  ) {
    this.verifyResponse = overrides.verifyResponse ?? { isValid: true, payer: "0x222" };
    this.settleResponse =
      overrides.settleResponse ??
      ({
        success: true,
        transaction: "0xabc",
        network: config.uploadNetwork,
        payer: "0x222",
        amount: config.uploadPriceAtoms
      } satisfies SettleResponse);
  }

  async verify(
    _paymentPayload: PaymentPayload,
    _paymentRequirements: PaymentRequirements,
  ): Promise<VerifyResponse> {
    this.verifyCalls += 1;
    this.order.push("verify");
    return this.verifyResponse;
  }

  async settle(
    _paymentPayload: PaymentPayload,
    _paymentRequirements: PaymentRequirements,
  ): Promise<SettleResponse> {
    this.settleCalls += 1;
    this.order.push("settle");
    return this.settleResponse;
  }

  async getSupported(): Promise<SupportedResponse> {
    return {
      kinds: [
        {
          x402Version: 2,
          scheme: this.config.uploadScheme,
          network: this.config.uploadNetwork
        }
      ],
      extensions: [],
      signers: {}
    };
  }
}

class FakeUploader implements IpfsUploader {
  uploadCalls = 0;
  private readonly response: IpfsUploadResponse;
  private readonly error?: Error;

  constructor(
    private readonly order: string[],
    overrides: HarnessOverrides["uploader"] = {},
  ) {
    this.response = overrides.response ?? { cids: ["/ipfs/bafy-test"] };
    this.error = overrides.error;
  }

  async upload(_upload: ParsedUpload): Promise<IpfsUploadResponse> {
    this.uploadCalls += 1;
    this.order.push("upload");
    if (this.error) throw this.error;
    return this.response;
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
