import "dotenv/config";
import { createServer } from "node:http";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createFacilitatorClient, ensureFacilitatorSupportsPayment } from "./facilitator.js";
import { createLogger } from "./logger.js";
import { HttpIpfsUploader } from "./upstream.js";

const config = loadConfig();
const logger = createLogger(config);
const facilitator = createFacilitatorClient(config);
const uploader = new HttpIpfsUploader(config, logger);

await ensureFacilitatorSupportsPayment(facilitator, config, logger);

const app = createApp({
  config,
  logger,
  facilitator,
  uploader
});

const server = createServer(app);

server.listen(config.port, () => {
  logger.info(
    {
      port: config.port,
      endpoint: "/ipfs/evidence",
      network: config.uploadNetwork,
      asset: config.uploadAssetAddress,
      amount: config.uploadPriceAtoms
    },
    "x402 paid ipfs upload wrapper listening",
  );
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    logger.info({ signal }, "shutting down");
    server.close(error => {
      if (error) {
        logger.error({ err: error }, "server shutdown failed");
        process.exit(1);
      }
      process.exit(0);
    });
  });
}
