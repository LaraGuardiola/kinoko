// Post-Quantum X25519-ML-KEM-768 identity management and database encryption resolution.

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DbCipher, DbEncryptionConfig } from "kino:db";
import * as pq from "kino:pq";
import { userHome } from "../home.ts";

export type DbPrivacyMode = "private-pq" | "passphrase" | "ephemeral" | "plain";

export interface PqIdentity {
  version: 1;
  algorithm: "X25519-ML-KEM-768";
  createdAt: number;
  rotatedAt?: number;
  publicKey: Buffer;
  secretKey: Buffer;
}

interface StoredPqIdentity {
  version: 1;
  algorithm: "X25519-ML-KEM-768";
  createdAt: number;
  rotatedAt?: number;
  publicKeyBase64: string;
  secretKeyBase64: string;
}

export interface ResolveDbEncryptionOptions {
  homeDir?: string;
  passphrase?: string;
  cipher?: DbCipher;
  iterations?: number;
  identity?: PqIdentity;
}

const PQ_PUBLIC_KEY_BYTES = 1216;
const PQ_SECRET_KEY_BYTES = 2464;

function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") chmodSync(dir, 0o700);
}

function ensurePrivateFile(path: string): void {
  if (process.platform !== "win32") chmodSync(path, 0o600);
}

/** Directory storing Kinoko state (`~/.kinoko`). */
export function kinokoDir(homeDir?: string): string {
  return join(homeDir ?? userHome(), ".kinoko");
}

/** Default file path for the user's Post-Quantum identity keypair. */
export function pqIdentityPath(homeDir?: string): string {
  return join(kinokoDir(homeDir), "identity.pq.json");
}

/** Convert a native `kino:pq` keypair into a persistable `PqIdentity`. */
export function createPqIdentityFromKeyPair(
  kp = pq.generateKeyPair(),
  createdAt = Date.now(),
  rotatedAt?: number,
): PqIdentity {
  return {
    version: 1,
    algorithm: kp.algorithm,
    createdAt,
    ...(rotatedAt !== undefined ? { rotatedAt } : {}),
    publicKey: Buffer.from(kp.publicKey),
    secretKey: Buffer.from(kp.secretKey),
  };
}

/** Persist a Post-Quantum identity atomically to `~/.kinoko/identity.pq.json` with `0o600` mode. */
export function savePqIdentity(identity: PqIdentity, homeDir?: string): string {
  const path = pqIdentityPath(homeDir);
  const dir = dirname(path);
  ensurePrivateDir(dir);

  const payload: StoredPqIdentity = {
    version: 1,
    algorithm: identity.algorithm,
    createdAt: identity.createdAt,
    ...(identity.rotatedAt !== undefined ? { rotatedAt: identity.rotatedAt } : {}),
    publicKeyBase64: identity.publicKey.toString("base64"),
    secretKeyBase64: identity.secretKey.toString("base64"),
  };

  const tmpPath = `${path}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  ensurePrivateFile(tmpPath);
  renameSync(tmpPath, path);
  ensurePrivateFile(path);
  return path;
}

/** Load `~/.kinoko/identity.pq.json`, or generate and save a fresh `X25519-ML-KEM-768` identity. */
export function loadOrCreatePqIdentity(homeDir?: string): PqIdentity {
  const path = pqIdentityPath(homeDir);
  if (!existsSync(path)) {
    const fresh = createPqIdentityFromKeyPair();
    savePqIdentity(fresh, homeDir);
    return fresh;
  }

  ensurePrivateDir(dirname(path));
  ensurePrivateFile(path);

  const raw = readFileSync(path, "utf8");
  const parsed = JSON.parse(raw) as Partial<StoredPqIdentity>;
  if (
    parsed.algorithm !== "X25519-ML-KEM-768" ||
    typeof parsed.publicKeyBase64 !== "string" ||
    typeof parsed.secretKeyBase64 !== "string"
  ) {
    throw new Error(`Invalid PQ identity file: ${path}`);
  }

  const publicKey = Buffer.from(parsed.publicKeyBase64, "base64");
  const secretKey = Buffer.from(parsed.secretKeyBase64, "base64");
  if (publicKey.length !== PQ_PUBLIC_KEY_BYTES || secretKey.length !== PQ_SECRET_KEY_BYTES) {
    throw new Error(`Corrupt PQ key dimensions in ${path}`);
  }

  return {
    version: 1,
    algorithm: "X25519-ML-KEM-768",
    createdAt: typeof parsed.createdAt === "number" ? parsed.createdAt : Date.now(),
    ...(typeof parsed.rotatedAt === "number" ? { rotatedAt: parsed.rotatedAt } : {}),
    publicKey,
    secretKey,
  };
}

/** Generate a fresh `X25519-ML-KEM-768` identity and replace `~/.kinoko/identity.pq.json`. */
export function rotatePqIdentity(homeDir?: string): {
  previous: PqIdentity | null;
  current: PqIdentity;
  path: string;
} {
  const path = pqIdentityPath(homeDir);
  const previous = existsSync(path) ? loadOrCreatePqIdentity(homeDir) : null;
  const now = Date.now();
  const current = createPqIdentityFromKeyPair(pq.generateKeyPair(), previous?.createdAt ?? now, now);
  savePqIdentity(current, homeDir);
  return { previous, current, path };
}

/** Resolve the `DbEncryptionConfig` passed to `new Database(path, { encryption })`. */
export function resolveDbEncryption(
  mode: DbPrivacyMode = "private-pq",
  opts?: ResolveDbEncryptionOptions,
): DbEncryptionConfig {
  const cipher: DbCipher = opts?.cipher ?? "aes-256-gcm";

  switch (mode) {
    case "private-pq": {
      const identity = opts?.identity ?? loadOrCreatePqIdentity(opts?.homeDir);
      return {
        keyPair: {
          publicKey: identity.publicKey,
          secretKey: identity.secretKey,
        },
        cipher,
      };
    }
    case "passphrase": {
      if (!opts?.passphrase) {
        throw new Error("Passphrase mode requires a non-empty passphrase");
      }
      return {
        passphrase: opts.passphrase,
        cipher,
        ...(opts.iterations !== undefined ? { iterations: opts.iterations } : {}),
      };
    }
    case "ephemeral":
    case "plain":
      return false;
  }
}
