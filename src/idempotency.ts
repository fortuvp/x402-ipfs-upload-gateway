import { HttpError } from "./httpError.js";

export type CachedUploadResponse = {
  body: {
    cids: string[];
  };
  paymentResponseHeader?: string;
};

type Entry = CachedUploadResponse & {
  expiresAt: number;
};

export class IdempotencyStore {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly ttlMs: number) {}

  get(key: string, now = Date.now()): CachedUploadResponse | undefined {
    this.prune(now);
    const entry = this.entries.get(key);
    if (!entry || entry.expiresAt <= now) {
      this.entries.delete(key);
      return undefined;
    }

    return {
      body: entry.body,
      paymentResponseHeader: entry.paymentResponseHeader
    };
  }

  set(key: string, value: CachedUploadResponse, now = Date.now()): void {
    this.prune(now);
    this.entries.set(key, {
      ...value,
      expiresAt: now + this.ttlMs
    });
  }

  private prune(now: number): void {
    for (const [key, value] of this.entries.entries()) {
      if (value.expiresAt <= now) {
        this.entries.delete(key);
      }
    }
  }
}

export function normalizeIdempotencyKey(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const key = value.trim();
  if (!/^[A-Za-z0-9._:-]{8,200}$/.test(key)) {
    throw new HttpError(400, "Idempotency-Key must be 8-200 URL-safe characters", "invalid_idempotency_key");
  }
  return key;
}
