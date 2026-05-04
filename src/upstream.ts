import { Blob } from "node:buffer";
import { readFile } from "node:fs/promises";
import { fetch, FormData } from "undici";
import { z } from "zod";
import type { AppConfig } from "./config.js";
import { HttpError } from "./httpError.js";
import type { AppLogger } from "./logger.js";
import type { ParsedUpload } from "./multipart.js";

export type IpfsUploadResponse = {
  cids: string[];
};

export interface IpfsUploader {
  upload(upload: ParsedUpload): Promise<IpfsUploadResponse>;
}

const cidResponseSchema = z.object({
  cids: z
    .array(
      z.string().refine(value => value.startsWith("/ipfs/") && !value.startsWith("http"), {
        message: "CID must be returned as /ipfs/<CID>"
      }),
    )
    .min(1)
});

export class HttpIpfsUploader implements IpfsUploader {
  constructor(
    private readonly config: AppConfig,
    private readonly logger: AppLogger,
  ) {}

  async upload(upload: ParsedUpload): Promise<IpfsUploadResponse> {
    const form = new FormData();
    const fileBuffer = await readFile(upload.path);
    form.append("file", new Blob([fileBuffer], { type: upload.mimeType }), upload.filename);

    const headers: Record<string, string> = {};
    if (this.config.ipfsUpstreamSecret) {
      headers[this.config.ipfsUpstreamSecretHeader] = this.config.ipfsUpstreamSecret;
    }

    let response: Awaited<ReturnType<typeof fetch>>;
    try {
      response = await fetch(this.config.ipfsUpstreamUrl, {
        method: "POST",
        body: form,
        headers
      });
    } catch (error) {
      this.logger.error({ err: error }, "ipfs upstream request failed");
      throw new HttpError(502, "IPFS upload service is unavailable", "ipfs_upstream_unavailable");
    }

    if (!response.ok) {
      this.logger.error(
        {
          status: response.status,
          contentType: response.headers.get("content-type")
        },
        "ipfs upstream returned an error status",
      );
      throw new HttpError(502, "IPFS upload service failed", "ipfs_upstream_failed");
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch (error) {
      this.logger.error({ err: error }, "ipfs upstream returned invalid json");
      throw new HttpError(502, "IPFS upload service returned an invalid response", "invalid_ipfs_response");
    }

    const parsed = cidResponseSchema.safeParse(json);
    if (!parsed.success) {
      this.logger.error({ issues: parsed.error.issues }, "ipfs upstream response did not contain valid cids");
      throw new HttpError(502, "IPFS upload service returned an invalid CID response", "invalid_ipfs_cids");
    }

    return parsed.data;
  }
}
