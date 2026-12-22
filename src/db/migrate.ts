// Idempotent importer for legacy ~/.kinoko/sessions/<project-hash>/<id>.jsonl logs.

import { readdir, readFile, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { userHome } from "../home.ts";
import type { SessionMeta, SessionModel } from "../session.ts";
import type { Message } from "../types.ts";
import { kinokoDir } from "./keys.ts";
import type { KinokoDB } from "./store.ts";

export interface MigrateJsonlOptions {
  home?: string;
  wipePlaintext?: boolean;
}

export interface MigrateJsonlResult {
  filesScanned: number;
  sessionsImported: number;
  messagesImported: number;
  skipped: number;
}

type JsonlRecord =
  | { type: "session"; meta: SessionMeta }
  | { type: "message"; message: Message; at?: number }
  | { type: "head"; id: string }
  | { type: "compaction"; summary: string; keepFrom: string }
  | ({ type: "model" } & SessionModel);

function parseJsonlRecords(text: string): JsonlRecord[] {
  const out: JsonlRecord[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      out.push(JSON.parse(line) as JsonlRecord);
    } catch {
      // Ignore a truncated trailing line if a prior process exited mid-write.
    }
  }
  return out;
}

async function listLegacySessionFiles(sessionsRoot: string): Promise<string[]> {
  const projectDirs = await readdir(sessionsRoot, { withFileTypes: true }).catch(() => []);
  const perDir = await Promise.all(
    projectDirs
      .filter((entry) => entry.isDirectory())
      .map(async (entry) => {
        const projectDir = join(sessionsRoot, entry.name);
        const children = await readdir(projectDir, { withFileTypes: true }).catch(() => []);
        return children
          .filter((child) => child.isFile() && child.name.endsWith(".jsonl"))
          .map((child) => join(projectDir, child.name));
      }),
  );
  return perDir.flat().toSorted();
}

/**
 * Walk `~/.kinoko/sessions/<project-hash>/<id>.jsonl`, import each session idempotently
 * inside a SQLite transaction, and optionally wipe legacy plaintext `.jsonl` files.
 */
export async function migrateJsonlSessions(
  db: KinokoDB,
  opts?: MigrateJsonlOptions,
): Promise<MigrateJsonlResult> {
  const home = opts?.home ?? userHome();
  const sessionsRoot = join(kinokoDir(home), "sessions");
  const files = await listLegacySessionFiles(sessionsRoot);

  const result: MigrateJsonlResult = {
    filesScanned: files.length,
    sessionsImported: 0,
    messagesImported: 0,
    skipped: 0,
  };

  const contents = await Promise.all(files.map((filePath) => readFile(filePath, "utf8").catch(() => "")));
  const filesToWipe: string[] = [];
  const touchedDirs = new Set<string>();

  for (let idx = 0; idx < files.length; idx++) {
    const filePath = files[idx]!;
    const raw = contents[idx] ?? "";
    if (raw === "") {
      result.skipped++;
      continue;
    }

    const records = parseJsonlRecords(raw);
    const first = records[0];
    if (!first || first.type !== "session" || !first.meta?.id || !first.meta?.cwd) {
      result.skipped++;
      continue;
    }

    const meta = first.meta;
    const existing = db.db
      .query<{ id: string }>("SELECT id FROM sessions WHERE id = ? AND deleted_at IS NULL")
      .get(meta.id);
    if (existing) {
      result.skipped++;
      if (opts?.wipePlaintext === true) {
        filesToWipe.push(filePath);
        touchedDirs.add(join(filePath, ".."));
      }
      continue;
    }

    const msgCount = db.transaction(() => {
      db.createSession({
        id: meta.id,
        cwd: meta.cwd,
        model: meta.model,
        created: meta.created,
      });

      let importedMessages = 0;
      let lastMessageId: string | undefined;
      let headId: string | undefined;
      let lastModel: SessionModel | undefined;
      const seenMessageIds = new Set<string>();
      const compactions: Array<{ summary: string; keepFrom: string; at: number }> = [];

      for (const rec of records) {
        if (rec.type === "message") {
          const msg = rec.message.parentId
            ? rec.message
            : { ...rec.message, ...(lastMessageId ? { parentId: lastMessageId } : {}) };
          const at = rec.at ?? meta.created;
          db.appendMessage(meta.id, msg, undefined, at);
          seenMessageIds.add(msg.id);
          lastMessageId = msg.id;
          headId = msg.id;
          importedMessages++;
        } else if (rec.type === "head") {
          headId = rec.id;
        } else if (rec.type === "compaction") {
          compactions.push({
            summary: rec.summary,
            keepFrom: rec.keepFrom,
            at: meta.created,
          });
        } else if (rec.type === "model") {
          lastModel = {
            model: rec.model,
            baseUrl: rec.baseUrl,
            ...(rec.contextWindow !== undefined ? { contextWindow: rec.contextWindow } : {}),
          };
        }
      }

      for (const c of compactions) {
        if (!seenMessageIds.has(c.summary)) continue;
        db.addCompaction(
          meta.id,
          { id: c.summary, role: "assistant", content: "" },
          c.keepFrom,
          { createdAt: c.at },
        );
      }

      if (lastModel) {
        db.setSessionModel(meta.id, lastModel);
      }
      if (headId) {
        db.setSessionHead(meta.id, headId);
      }

      return importedMessages;
    });

    result.sessionsImported++;
    result.messagesImported += msgCount;

    if (opts?.wipePlaintext === true) {
      filesToWipe.push(filePath);
      touchedDirs.add(join(filePath, ".."));
    }
  }

  if (filesToWipe.length > 0) {
    await Promise.all(filesToWipe.map((filePath) => unlink(filePath).catch(() => {})));
    await Promise.all([...touchedDirs].map((dir) => rmdir(dir).catch(() => {})));
  }

  return result;
}
