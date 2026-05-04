import { createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { Request } from "express";
import Busboy from "busboy";
import type { AppConfig } from "./config.js";
import { HttpError } from "./httpError.js";

export type ParsedUpload = {
  path: string;
  filename: string;
  mimeType: string;
  size: number;
  cleanup: () => Promise<void>;
};

export async function parseMultipartUpload(req: Request, config: AppConfig): Promise<ParsedUpload> {
  const tempDir = await mkdtemp(join(tmpdir(), "x402-ipfs-"));
  let upload: Omit<ParsedUpload, "cleanup" | "size"> | undefined;
  let fileSeen = false;
  let writePromise: Promise<void> | undefined;
  let failure: HttpError | undefined;
  let fileTooLarge = false;

  const cleanup = async () => {
    await rm(tempDir, { recursive: true, force: true });
  };

  try {
    await new Promise<void>((resolve, reject) => {
      const busboy = Busboy({
        headers: req.headers,
        limits: {
          files: 1,
          fileSize: config.maxUploadBytes,
          fields: 0
        }
      });

      busboy.on("file", (fieldName, file, info) => {
        if (failure) {
          file.resume();
          return;
        }

        if (fieldName !== "file") {
          failure = new HttpError(400, "Multipart request must contain a file field named file", "invalid_file_field");
          file.resume();
          return;
        }

        if (fileSeen) {
          failure = new HttpError(400, "Only one file may be uploaded", "too_many_files");
          file.resume();
          return;
        }

        fileSeen = true;
        const mimeType = (info.mimeType || "application/octet-stream").toLowerCase();
        if (!isMimeAllowed(mimeType, config.allowedMimeTypes)) {
          failure = new HttpError(415, "File MIME type is not allowed", "unsupported_file_type");
          file.resume();
          return;
        }

        const filename = sanitizeFilename(info.filename);
        const tempPath = join(tempDir, filename);
        upload = {
          path: tempPath,
          filename,
          mimeType
        };

        file.on("limit", () => {
          fileTooLarge = true;
        });

        writePromise = pipeline(file, createWriteStream(tempPath));
      });

      busboy.on("field", () => {
        failure = new HttpError(400, "Only the multipart file field is accepted", "unexpected_form_field");
      });

      busboy.on("filesLimit", () => {
        failure = new HttpError(400, "Only one file may be uploaded", "too_many_files");
      });

      busboy.on("error", reject);
      busboy.on("finish", () => resolve());
      req.pipe(busboy);
    });

    if (writePromise) {
      await writePromise;
    }

    if (fileTooLarge) {
      throw new HttpError(413, "Uploaded file exceeds MAX_UPLOAD_BYTES", "file_too_large");
    }

    if (failure) {
      throw failure;
    }

    if (!upload) {
      throw new HttpError(400, "Multipart request must include one file field", "missing_file");
    }

    const diskStat = await stat(upload.path);
    return {
      ...upload,
      size: diskStat.size,
      cleanup
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

export function isMimeAllowed(mimeType: string, allowed: Set<string>): boolean {
  if (allowed.size === 0 || allowed.has("*/*")) return true;
  if (allowed.has(mimeType.toLowerCase())) return true;

  const [type] = mimeType.toLowerCase().split("/");
  return allowed.has(`${type}/*`);
}

function sanitizeFilename(filename: string | undefined): string {
  const clean = basename(filename || "upload.bin").replace(/[^A-Za-z0-9._-]/g, "_");
  return clean || "upload.bin";
}
