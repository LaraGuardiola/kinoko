// `kinoko serve`'s HTTP and WebSocket server, on localhost (Tailscale brings the phone in) and,
// encrypted with its own certificate, on the local network. The
// protocol is in docs/protocol.md: pairing over HTTP, then one WebSocket per device carrying JSON
// messages both ways: the agent list, agents started, attached to, prompted, aborted, stopped.
// It also serves Kinoko Lab's page at /lab (src/serve/lab), a client of that same protocol.

import { chmodSync, mkdirSync, unlinkSync } from "node:fs";
import { isPipe } from "./link.ts";
import { dirname, join } from "node:path";
import { stat } from "node:fs/promises";
import type { AgentEvent } from "../agent-events.ts";
import type { Image } from "../types.ts";
import { withoutImageBytes } from "../inspect.ts";
import { isNativeDbAvailable } from "../session.ts";
import { Agents, lineQueue } from "./agents.ts";
import type { Child, Hello, Spawn } from "./agents.ts";
import type { Device, Devices } from "./devices.ts";
import type { Identity } from "./tls.ts";
import { expandHome, folders } from "./dirs.ts";
import { projects } from "./projects.ts";
import { saveUploads, uploadsOf, withUploads } from "./uploads.ts";
import { speech } from "./speech.ts";
import type { SpeechPlace } from "./speech.ts";
import lab from "./lab/index.html";

export const PROTOCOL = 1;

/** Told of every agent's events (the bridge). */
export type Watcher = (agent: string, event: AgentEvent) => void;

interface DeviceSocket {
  kind: "device";
  device: Device;
  attached: Set<string>;
}

interface PubSubSocket {
  kind: "pubsub";
  topics: string[];
  nativePubSub?: boolean;
}

type Socket = DeviceSocket | PubSubSocket;

export interface HubPubSubSocket {
  data: { topics: string[]; nativePubSub?: boolean };
  send(data: string): unknown;
  subscribe?(topic: string): void;
  unsubscribe?(topic: string): void;
}

export type HubWsReply =
  | { type: "pong"; at: number }
  | { type: "subscribed"; topic: string }
  | { type: "unsubscribed"; topic: string }
  | { type: "error"; detail: string };

export interface HubPublishTarget {
  publish?: (topic: string, data: string | Uint8Array | ArrayBuffer) => number;
  sockets?: Iterable<HubPubSubSocket>;
}

const activePublishers = new Set<(topic: string, event: unknown) => number>();

function sendHubReply(ws: HubPubSubSocket, reply: HubWsReply): HubWsReply {
  ws.send(JSON.stringify(reply));
  return reply;
}

/**
 * Pure protocol handler for `/ws` & `/ws/sessions` pub/sub commands:
 * `{ type: "subscribe", topic }`, `{ type: "unsubscribe", topic }`, and `{ type: "ping" }`.
 */
export function handleHubWsMessage(ws: HubPubSubSocket, raw: string | Uint8Array): HubWsReply {
  const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return sendHubReply(ws, { type: "error", detail: "invalid JSON" });
  }
  if (!parsed || typeof parsed !== "object") {
    return sendHubReply(ws, { type: "error", detail: "expected a JSON object" });
  }

  const msg = parsed as { type?: unknown; topic?: unknown };
  switch (msg.type) {
    case "ping":
      return sendHubReply(ws, { type: "pong", at: Date.now() });
    case "subscribe": {
      const topic = typeof msg.topic === "string" ? msg.topic.trim() : "";
      if (topic === "") {
        return sendHubReply(ws, { type: "error", detail: "subscribe requires a non-empty topic" });
      }
      if (!ws.data.topics.includes(topic)) {
        ws.data.topics.push(topic);
      }
      if (typeof ws.subscribe === "function") {
        ws.subscribe(topic);
        ws.data.nativePubSub = true;
      } else {
        ws.data.nativePubSub = false;
      }
      return sendHubReply(ws, { type: "subscribed", topic });
    }
    case "unsubscribe": {
      const topic = typeof msg.topic === "string" ? msg.topic.trim() : "";
      if (topic === "") {
        return sendHubReply(ws, { type: "error", detail: "unsubscribe requires a non-empty topic" });
      }
      const idx = ws.data.topics.indexOf(topic);
      if (idx >= 0) ws.data.topics.splice(idx, 1);
      if (typeof ws.unsubscribe === "function") {
        ws.unsubscribe(topic);
      }
      return sendHubReply(ws, { type: "unsubscribed", topic });
    }
    default:
      return sendHubReply(ws, { type: "error", detail: `unknown message type: ${String(msg.type)}` });
  }
}

function deliverToTarget(target: HubPublishTarget, topic: string, payload: string): number {
  let delivered = 0;
  const hasNativePublish = typeof target.publish === "function";
  if (hasNativePublish) {
    delivered += target.publish!(topic, payload);
  }
  if (target.sockets) {
    for (const ws of target.sockets) {
      if (hasNativePublish && ws.data.nativePubSub === true) continue;
      if (!ws.data.topics.includes(topic)) continue;
      ws.send(payload);
      delivered++;
    }
  }
  return delivered;
}

/**
 * Broadcast a real-time hub/session event to subscribers of `topic`.
 * Uses native `server.publish(topic, payload)` when available and falls back safely
 * to iterating subscribed sockets on runtimes without native pub/sub.
 */
export function broadcastHubEvent(topic: string, event: unknown, target?: HubPublishTarget): number {
  const payload = JSON.stringify({ type: "event", topic, event, at: Date.now() });
  if (target) {
    return deliverToTarget(target, topic, payload);
  }
  let delivered = 0;
  for (const publisher of activePublishers) {
    delivered += publisher(topic, event);
  }
  return delivered;
}

export interface ServeOptions {
  port: number;
  /** The profile in use (~/.kinoko/profile.json): the phone draws its mushroom. */
  profile?: () => string | undefined;
  devices: Devices;
  /** How to run kinoko (the binary, or kino and main.ts). */
  command: string[];
  sessionsDir: string;
  /** Where files sent from the phone are saved (default: beside the sessions, ~/.kinoko/uploads). */
  uploadsDir?: string;
  version: string;
  /** The Unix socket kinoko TUIs link themselves through (link.ts); none, no links. */
  socket?: string;
  /** Draws markdown (a fenced block, a table) as the TUI would, `width` columns wide: ANSI rows. */
  render?: (text: string, width: number) => string[] | Promise<string[]>;
  host?: string;
  /** The local network too: listened on with TLS (the hub's own certificate), the app pins it. */
  lan?: { port: number; host?: string; identity: Identity; urls: string[] };
  spawn?: Spawn;
  /** Where the voice is set up (~/.kinoko/voice.json): the phone reads replies aloud with it. */
  speech?: SpeechPlace;
  log?: (line: string) => void;
}

type Incoming = {
  id?: string;
  type?: string;
  agent?: string;
  cwd?: string;
  session?: string;
  model?: string;
  text?: string;
  images?: Image[];
  files?: unknown; // prompt, steer, follow_up: files to save here and name in the message
  name?: string;
  arg?: string;
  width?: number;
  request?: string; // approve: the approval_request's id
  allow?: boolean;
  remember?: boolean;
  path?: string; // folders: what was typed so far
  what?: string; // inspect: request, system or tools
};

export function serve(opts: ServeOptions): { server: KinoServer<Socket>; lan?: KinoServer<Socket>; agents: Agents; watch: (listener: Watcher) => () => void; announce: (msg: object) => void; broadcastHubEvent: (topic: string, event: unknown) => number; stop: () => void } {
  const startedAt = Date.now();
  const sockets = new Set<KinoServerWebSocket<DeviceSocket>>();
  const pubsubSockets = new Set<KinoServerWebSocket<PubSubSocket>>();
  // Every agent's events, attached or not: the Telegram bridge listens here.
  const watchers = new Set<Watcher>();
  const log = opts.log ?? (() => undefined);
  const send = (ws: KinoServerWebSocket<Socket>, msg: object): void => void ws.send(JSON.stringify(msg));
  const broadcast = (msg: object): void => {
    for (const ws of sockets) send(ws, msg);
  };

  let server!: KinoServer<Socket>;
  let lanServer: KinoServer<Socket> | undefined;

  const publishHub = (topic: string, event: unknown): number => {
    const payload = JSON.stringify({ type: "event", topic, event, at: Date.now() });
    let delivered = deliverToTarget(
      {
        publish: typeof server?.publish === "function" ? (t, d) => server.publish(t, d) : undefined,
        sockets: pubsubSockets,
      },
      topic,
      payload,
    );
    if (lanServer && typeof lanServer.publish === "function") {
      delivered += lanServer.publish(topic, payload);
    }
    return delivered;
  };

  const agents: Agents = new Agents({
    command: opts.command,
    spawn: opts.spawn,
    onChange: () => {
      const list = agents.list();
      broadcast({ type: "agents", agents: list });
      publishHub("hub:agents", { agents: list });
    },
    onEvent: (id: string, event: AgentEvent) => {
      for (const w of watchers) w(id, event);
      const sanitized = event.type === "message_end" ? { ...event, message: withoutImageBytes(event.message) } : event;
      const msg = JSON.stringify({ type: "event", agent: id, event: sanitized });
      for (const ws of sockets) if (ws.data.attached.has(id)) ws.send(msg);
      publishHub(`agent:${id}`, sanitized);
      const sessionId = agents.info(id)?.session;
      if (sessionId) publishHub(`session:${sessionId}`, { agent: id, event: sanitized });
    },
  });

  // A burst of wrong pairing codes (Funnel puts the server on the internet) is slowed down.
  let failures: number[] = [];

  async function handle(ws: KinoServerWebSocket<DeviceSocket>, msg: Incoming): Promise<void> {
    const ok = (extra: object = {}): void => send(ws, { type: "ok", id: msg.id, ...extra });
    const fail = (detail: string): void => send(ws, { type: "error", id: msg.id, detail });
    const agent = msg.agent ?? "";
    switch (msg.type) {
      case "list":
        return send(ws, { type: "agents", id: msg.id, agents: agents.list() });
      case "projects":
        return send(ws, { type: "projects", id: msg.id, projects: await projects(opts.sessionsDir) });
      case "folders": {
        const path = typeof msg.path === "string" ? msg.path : "";
        return send(ws, { type: "folders", id: msg.id, path, folders: await folders(path) });
      }
      case "start": {
        const cwd = typeof msg.cwd === "string" ? expandHome(msg.cwd) : undefined;
        if (cwd === undefined || !(await isDir(cwd))) return fail(`no directory ${String(msg.cwd)}`);
        const info = agents.start({ cwd, session: msg.session, model: msg.model });
        ws.data.attached.add(info.id);
        log(`${ws.data.device.name} started ${info.id} in ${info.cwd}`);
        return ok({ agent: info });
      }
      case "attach": {
        const snapshot = await agents.snapshot(agent);
        if (snapshot === undefined) return fail(`no agent ${agent}`);
        ws.data.attached.add(agent);
        return send(ws, { type: "history", id: msg.id, agent, info: agents.info(agent), messages: snapshot.messages.map(withoutImageBytes), live: snapshot.live });
      }
      case "detach":
        ws.data.attached.delete(agent);
        return ok();
      case "prompt":
      case "steer":
      case "follow_up":
      case "abort": {
        // Files from the phone: saved on this computer first, the message says where.
        const files = uploadsOf(msg.files);
        const up = files.length > 0 ? await saveUploads(opts.uploadsDir ?? join(opts.sessionsDir, "..", "uploads"), files) : undefined;
        if (up) log(`${ws.data.device.name} sent ${up.saved.map((f) => f.path).join(", ")}`);
        const images = [...(msg.images ?? []), ...(up?.images ?? [])];
        const text = up ? withUploads(msg.text ?? "", up.saved) : msg.text;
        const reply = await agents.send(agent, { type: msg.type, text, images: images.length > 0 ? images : undefined });
        return reply.type === "ok" ? ok({ text: reply.text }) : fail(reply.detail ?? "refused");
      }
      case "approve": {
        // The first answer wins: one that comes late (the terminal answered) is refused.
        if (typeof msg.request !== "string" || typeof msg.allow !== "boolean") return fail("approve needs request and allow");
        const reply = await agents.send(agent, { type: "approve", request: msg.request, allow: msg.allow, remember: msg.remember === true, by: "app" });
        if (reply.type === "ok") log(`${ws.data.device.name} ${msg.allow ? "allowed" : "denied"} a call of ${agent}`);
        return reply.type === "ok" ? ok({ text: reply.text }) : fail(reply.detail ?? "refused");
      }
      case "commands": {
        const reply = await agents.send(agent, { type: "get_commands" });
        return reply.type === "ok" ? send(ws, { type: "commands", id: msg.id, agent, commands: reply.commands ?? [] }) : fail(reply.detail ?? "refused");
      }
      case "command": {
        const reply = await agents.send(agent, { type: "command", name: msg.name, arg: msg.arg });
        return reply.type === "ok" ? send(ws, { type: "command_result", id: msg.id, agent, result: reply.result ?? {} }) : fail(reply.detail ?? "refused");
      }
      case "inspect": {
        // What the model sees, asked for when Kinoko Lab opens a machine (too big to send each step).
        const what = msg.what === "system" || msg.what === "tools" ? msg.what : "request";
        const reply = await agents.send(agent, { type: "inspect", what });
        return reply.type === "ok" ? send(ws, { type: "inspected", id: msg.id, agent, what, data: reply.data }) : fail(reply.detail ?? "refused");
      }
      case "render": {
        // A code block, a diff, a tree, a diagram, a table: drawn here exactly as in the terminal.
        if (opts.render === undefined || typeof msg.text !== "string") return fail("nothing renders here");
        const width = Math.max(20, Math.min(200, Math.trunc(Number(msg.width) || 80)));
        return send(ws, { type: "rendered", id: msg.id, lines: await opts.render(msg.text.slice(0, 200_000), width) });
      }
      case "stop": {
        const result = agents.stop(agent);
        if (result === "terminal") return fail("this agent runs in a terminal: it stops there");
        return result === "stopped" ? ok() : fail(`no agent ${agent}`);
      }
      default:
        return fail(`unknown message type: ${String(msg.type)}`);
    }
  }

  // Where else the app can reach this hub: the local network, encrypted, its certificate pinned.
  const lan = opts.lan ? { urls: opts.lan.urls, fingerprint: opts.lan.identity.fingerprint } : undefined;

  // The same hub on each address it listens on: here (Tailscale brings the phone in), and the LAN.
  const listen = (where: { hostname: string; port: number; tls?: { cert: string; key: string } }, isLan = false): KinoServer<Socket> =>
    Kino.serve<Socket>({
      ...where,
      // Kinoko Lab: a page anyone may load (it holds nothing); it pairs like any device to see agents.
      // Kino embeds it in the binary on `kino build --compile`.
      development: false,
      routes: { "/lab": lab },
      async fetch(req, srv) {
        const url = new URL(req.url);
        if (url.pathname === "/v1/health") return Response.json({ name: "kinoko", version: opts.version, protocol: PROTOCOL });
        if (url.pathname === "/api/hub/status") {
          return Response.json({
            ok: true,
            pid: process.pid,
            uptimeMs: Date.now() - startedAt,
            dbAvailable: isNativeDbAvailable(),
            wsEnabled: typeof srv?.upgrade === "function",
          });
        }
        if (url.pathname === "/ws" || url.pathname === "/ws/sessions") {
          if (isLan) {
            const lanToken = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? url.searchParams.get("token") ?? "";
            const lanDevice = await opts.devices.check(lanToken);
            if (lanDevice === undefined) return Response.json({ error: "not paired: scan the code from `kinoko serve pair`" }, { status: 401 });
          }
          if (typeof srv?.upgrade !== "function") {
            return Response.json({ error: "WebSocket upgrade not supported" }, { status: 501 });
          }
          if (srv.upgrade(req, { data: { kind: "pubsub", topics: [] } })) return undefined;
          return Response.json({ error: "expected a WebSocket" }, { status: 400 });
        }
        if (url.pathname === "/v1/pair" && req.method === "POST") {
          const now = Date.now();
          failures = failures.filter((t) => now - t < 60_000);
          if (failures.length >= 10) return Response.json({ error: "too many attempts: wait a minute" }, { status: 429 });
          const body = (await req.json().catch(() => ({}))) as { code?: unknown; name?: unknown };
          const paired = typeof body.code === "string" ? await opts.devices.pair(body.code, typeof body.name === "string" ? body.name : "phone") : undefined;
          if (paired === undefined) {
            failures.push(now);
            return Response.json({ error: "that pairing code is wrong, used or expired: run `kinoko serve pair` for a new one" }, { status: 403 });
          }
          log(`paired ${paired.device.name} (${paired.device.id})`);
          return Response.json({ token: paired.token, device: { id: paired.device.id, name: paired.device.name }, version: opts.version, protocol: PROTOCOL, ...(lan ? { lan } : {}) });
        }
        const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? url.searchParams.get("token") ?? "";
        const device = await opts.devices.check(token);
        if (device === undefined) return Response.json({ error: "not paired: scan the code from `kinoko serve pair`" }, { status: 401 });
        if (url.pathname === "/v1/ws") {
          if (typeof srv?.upgrade === "function" && srv.upgrade(req, { data: { kind: "device", device, attached: new Set<string>() } })) return undefined;
          return Response.json({ error: "expected a WebSocket" }, { status: 400 });
        }
        if (url.pathname === "/v1/agents") return Response.json({ agents: agents.list() });
        if (url.pathname === "/v1/speech") return speech(req, opts.speech);
        // The app's "Forget this computer": the device unpairs itself, so this side forgets it too.
        if (url.pathname === "/v1/device" && req.method === "DELETE") {
          await opts.devices.revoke(device.id);
          for (const ws of sockets) if (ws.data.device.id === device.id) ws.close(4001, "unpaired");
          log(`${device.name} unpaired itself (${device.id})`);
          return Response.json({ ok: true });
        }
        return Response.json({ error: "not found" }, { status: 404 });
      },
      websocket: {
        maxPayloadLength: 32 * 1024 * 1024, // a prompt may carry photos
        idleTimeout: 120,
        sendPings: true,
        open(ws) {
          if (ws.data.kind === "pubsub") {
            pubsubSockets.add(ws as KinoServerWebSocket<PubSubSocket>);
            send(ws, { type: "welcome", protocol: PROTOCOL, version: opts.version });
            return;
          }
          const deviceWs = ws as KinoServerWebSocket<DeviceSocket>;
          sockets.add(deviceWs);
          log(`${deviceWs.data.device.name} connected`);
          send(deviceWs, { type: "hello", version: opts.version, protocol: PROTOCOL, device: { id: deviceWs.data.device.id, name: deviceWs.data.device.name }, agents: agents.list(), ...(lan ? { lan } : {}), ...(opts.profile?.() ? { profile: opts.profile() } : {}) });
        },
        message(ws, raw) {
          if (ws.data.kind === "pubsub") {
            handleHubWsMessage(ws as KinoServerWebSocket<PubSubSocket>, raw);
            return;
          }
          const deviceWs = ws as KinoServerWebSocket<DeviceSocket>;
          let msg: Incoming;
          try {
            msg = JSON.parse(String(raw)) as Incoming;
          } catch {
            send(deviceWs, { type: "error", detail: "not JSON" });
            return;
          }
          handle(deviceWs, msg).catch((e: unknown) => send(deviceWs, { type: "error", id: msg.id, detail: e instanceof Error ? e.message : String(e) }));
        },
        close(ws) {
          if (ws.data.kind === "pubsub") {
            const pubWs = ws as KinoServerWebSocket<PubSubSocket>;
            for (const topic of pubWs.data.topics) {
              if (typeof pubWs.unsubscribe === "function") pubWs.unsubscribe(topic);
            }
            pubsubSockets.delete(pubWs);
            return;
          }
          const deviceWs = ws as KinoServerWebSocket<DeviceSocket>;
          sockets.delete(deviceWs);
          log(`${deviceWs.data.device.name} disconnected`);
        },
      },
    });

  server = listen({ hostname: opts.host ?? "127.0.0.1", port: opts.port }, false);
  if (opts.lan) {
    try {
      lanServer = listen({ hostname: opts.lan.host ?? "0.0.0.0", port: opts.lan.port, tls: { cert: opts.lan.identity.cert, key: opts.lan.identity.key } }, true);
    } catch (e) {
      log(`the local network: cannot listen on port ${opts.lan.port} (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  activePublishers.add(publishHub);

  // Terminals linking in are a bonus: a socket that cannot be opened (a path too long for one,
  // a read-only home) leaves the phone side working, and says so.
  let links: { stop: () => void } | undefined;
  if (opts.socket !== undefined) {
    try {
      links = listenForTerminals(opts.socket, agents, log);
    } catch (e) {
      log(`terminals cannot link (${opts.socket}: ${e instanceof Error ? e.message : String(e)})`);
    }
  }

  return {
    server,
    ...(lanServer ? { lan: lanServer } : {}),
    agents,
    watch: (listener) => {
      watchers.add(listener);
      return () => watchers.delete(listener);
    },
    /** Said to every device connected (the profile changed). */
    announce: broadcast,
    /** Publish an event over the `/ws` pub/sub bus. */
    broadcastHubEvent: publishHub,
    stop: () => {
      activePublishers.delete(publishHub);
      agents.stopAll();
      links?.stop();
      void server.stop(true);
      void lanServer?.stop(true);
    },
  };
}

interface Link {
  buffer: string;
  queue: ReturnType<typeof lineQueue>;
  closed: () => void;
  linked: boolean;
  child: Child;
}

/** The socket a kinoko TUI links itself through: its first line says who it is, the rest is rpc. */
function listenForTerminals(path: string, agents: Agents, log: (line: string) => void): { stop: () => void } {
  const pipe = isPipe(path); // Windows: a named pipe, no file to make, clear or protect
  if (!pipe) {
    mkdirSync(dirname(path), { recursive: true }); // a first run: ~/.kinoko may not be there yet
    try {
      unlinkSync(path); // a socket left by a hub that died
    } catch {
      // none
    }
  }
  const listener = Kino.listen<Link>({
    unix: path,
    socket: {
      open(socket) {
        const settle: { closed: () => void } = { closed: () => undefined };
        const exited = new Promise<number>((resolve) => (settle.closed = () => resolve(0)));
        const queue = lineQueue();
        const child: Child = {
          write: (line) => void socket.write(`${line}\n`),
          lines: queue.lines,
          errors: lineQueue().lines,
          exited,
          kill: () => socket.end(),
        };
        socket.data = { buffer: "", queue, closed: () => settle.closed(), linked: false, child };
      },
      data(socket, chunk) {
        const link = socket.data;
        link.buffer += chunk.toString();
        let at = link.buffer.indexOf("\n");
        while (at >= 0) {
          const line = link.buffer.slice(0, at).trim();
          link.buffer = link.buffer.slice(at + 1);
          at = link.buffer.indexOf("\n");
          if (line === "") continue;
          if (link.linked) {
            link.queue.push(line);
            continue;
          }
          try {
            const hello = JSON.parse(line) as Hello & { type?: string };
            if (hello.type !== "hello" || typeof hello.cwd !== "string") throw new Error("no hello");
            link.linked = true;
            const info = agents.link(link.child, hello);
            log(`a terminal linked: ${info.project} (${info.id})`);
          } catch {
            socket.end(); // not a kinoko
          }
        }
      },
      close(socket) {
        socket.data.queue.end();
        socket.data.closed();
      },
    },
  });
  if (!pipe) chmodSync(path, 0o600); // only this user's processes may link
  return {
    stop: () => {
      listener.stop(true);
      try {
        unlinkSync(path);
      } catch {
        // gone already
      }
    },
  };
}

async function isDir(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}
