import type { Event } from "nostr-tools";
import { verifyEvent } from "nostr-tools/pure";

type WsData = {
  authenticated: boolean;
  challenge?: string;
};

/**
 * Minimal in-process Nostr relay for tests (EVENT / OK / AUTH / REQ).
 */
export class MockNostrRelay {
  readonly events: Event[] = [];
  private server: ReturnType<typeof Bun.serve<WsData>> | null = null;
  private readonly requireAuth: boolean;

  constructor(options?: { requireAuth?: boolean }) {
    this.requireAuth = options?.requireAuth ?? false;
  }

  get url(): string {
    if (!this.server) throw new Error("mock_relay_not_started");
    return `ws://127.0.0.1:${this.server.port}`;
  }

  start(): string {
    if (this.server) return this.url;
    const relay = this;
    this.server = Bun.serve<WsData>({
      port: 0,
      fetch(req, server) {
        if (server.upgrade(req, { data: { authenticated: !relay.requireAuth } })) {
          return undefined;
        }
        return new Response("mock nostr relay", { status: 200 });
      },
      websocket: {
        open(ws) {
          if (relay.requireAuth) {
            const challenge = crypto.randomUUID();
            ws.data.challenge = challenge;
            ws.data.authenticated = false;
            ws.send(JSON.stringify(["AUTH", challenge]));
          }
        },
        message(ws, message) {
          const text = typeof message === "string" ? message : new TextDecoder().decode(message);
          relay.handleMessage(ws, text);
        },
      },
    });
    return this.url;
  }

  stop(): void {
    this.server?.stop();
    this.server = null;
  }

  private handleMessage(
    ws: { data: WsData; send(data: string): void },
    raw: string,
  ): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!Array.isArray(parsed) || typeof parsed[0] !== "string") return;
    const [type, ...rest] = parsed as [string, ...unknown[]];

    if (type === "AUTH") {
      const event = rest[0] as Event;
      if (!event || !verifyEvent(event)) {
        ws.send(JSON.stringify(["OK", event?.id ?? "auth", false, "invalid: auth event"]));
        return;
      }
      ws.data.authenticated = true;
      ws.send(JSON.stringify(["OK", event.id, true, "auth ok"]));
      return;
    }

    if (type === "EVENT") {
      const event = rest[0] as Event;
      if (!event || !verifyEvent(event)) {
        ws.send(JSON.stringify(["OK", event?.id ?? "event", false, "invalid: event"]));
        return;
      }
      if (this.requireAuth && !ws.data.authenticated) {
        const challenge = ws.data.challenge ?? crypto.randomUUID();
        ws.data.challenge = challenge;
        ws.send(JSON.stringify(["OK", event.id, false, `auth-required: ${challenge}`]));
        ws.send(JSON.stringify(["AUTH", challenge]));
        return;
      }
      const dupe = this.events.some((stored) => stored.id === event.id);
      if (!dupe) this.events.push(event);
      ws.send(JSON.stringify(["OK", event.id, true, ""]));
      return;
    }

    if (type === "REQ") {
      const subId = String(rest[0] ?? "");
      if (this.requireAuth && !ws.data.authenticated) {
        const challenge = ws.data.challenge ?? crypto.randomUUID();
        ws.data.challenge = challenge;
        ws.send(JSON.stringify(["CLOSED", subId, `auth-required: ${challenge}`]));
        return;
      }
      for (const event of this.events) {
        ws.send(JSON.stringify(["EVENT", subId, event]));
      }
      ws.send(JSON.stringify(["EOSE", subId]));
    }
  }
}