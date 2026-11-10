import { DurableObject } from "cloudflare:workers";
import type { ClientMsg, Filters, Member, Movie, RoomState, ServerMsg, Vote } from "../shared/types";
import { generateBatch, tmdb, toMovie, type Env } from "./tmdb";

interface Meta {
  code: string;
  filters: Filters;
  seed: number;
  nextPage?: number; // (salas antiguas)
  usedPages?: number[];
  exhausted: boolean;
  createdAt: number;
  lastActive?: number;
}
interface StoredMember { id: string; name: string; avatar: string; joinedAt: number }

const MAX_MEMBERS = 2;
const REFILL_WHEN_LEFT = 15;
const MAX_DECK = 1200; // ~12 lotes: tope para no pasarnos del almacenamiento de la sala
const MAX_EXTRA = 300; // pelis añadidas desde búsquedas personales
const MAX_MSG_BYTES = 2048;
const RATE_WINDOW_MS = 10_000;
const RATE_MAX_MSGS = 60; // ~6 mensajes/segundo de media por conexión
const ROOM_TTL_MS = 30 * 24 * 60 * 60 * 1000; // la sala se borra tras 30 días sin entrar nadie

/** ID público por sala derivado del secreto del dispositivo: el secreto nunca se comparte. */
async function publicId(code: string, secret: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`filmer:${code}:${secret}`));
  return Array.from(new Uint8Array(buf).slice(0, 12), (b) => b.toString(16).padStart(2, "0")).join("");
}

const clean = (s: unknown, max: number) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);

export class Room extends DurableObject<Env> {
  meta: Meta | null = null;
  deck: number[] = [];
  movies: Record<number, Movie> = {};
  members: Record<string, StoredMember> = {};
  votes: Record<string, Record<number, Vote>> = {};
  matches: { movieId: number; at: number }[] = [];
  generating = false;
  lastError: string | null = null;
  rate = new Map<WebSocket, { start: number; n: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      const m = await ctx.storage.get(["meta", "deck", "movies", "members", "votes", "matches"]);
      this.meta = (m.get("meta") as Meta) || null;
      this.deck = (m.get("deck") as number[]) || [];
      this.movies = (m.get("movies") as Record<number, Movie>) || {};
      this.members = (m.get("members") as Record<string, StoredMember>) || {};
      this.votes = (m.get("votes") as Record<string, Record<number, Vote>>) || {};
      this.matches = (m.get("matches") as { movieId: number; at: number }[]) || [];
    });
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);

    if (url.pathname === "/init" && req.method === "POST") {
      if (this.meta) return new Response("exists", { status: 409 });
      const { code, filters } = (await req.json()) as { code: string; filters: Filters };
      const now = Date.now();
      this.meta = { code, filters, seed: Math.floor(Math.random() * 2 ** 31), usedPages: [], exhausted: false, createdAt: now, lastActive: now };
      await this.ctx.storage.put("meta", this.meta);
      await this.ctx.storage.setAlarm(now + ROOM_TTL_MS);
      await this.refill(true);
      return Response.json({ ok: true });
    }

    if (url.pathname === "/ws") {
      if (req.headers.get("Upgrade") !== "websocket") return new Response("Se esperaba WebSocket", { status: 426 });
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      if (!this.meta) {
        server.accept();
        server.send(JSON.stringify({ type: "error", code: "notfound", message: "Esa sala no existe" } satisfies ServerMsg));
        server.close(4000, "notfound");
        return new Response(null, { status: 101, webSocket: client });
      }
      // La identidad llega en el primer mensaje ("hello"), nunca en la URL.
      this.ctx.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response("Not found", { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
    if (text.length > MAX_MSG_BYTES) return;
    if (!this.allow(ws)) {
      this.send(ws, { type: "error", code: "slow", message: "Demasiados mensajes seguidos" });
      ws.close(4008, "rate");
      return;
    }
    let msg: ClientMsg;
    try { msg = JSON.parse(text); } catch { return; }
    if (!this.meta || !msg || typeof msg !== "object") return;

    if (msg.type === "hello") return this.hello(ws, msg);

    const { userId } = (ws.deserializeAttachment() || {}) as { userId?: string };
    if (!userId || !this.members[userId]) return;

    switch (msg.type) {
      case "ping":
        this.send(ws, { type: "pong" });
        return;

      case "vote": {
        const id = Math.trunc(Number(msg.movieId));
        if (!(id > 0) || !["like", "nope", "seen"].includes(msg.vote)) return;
        let newMovie: Movie | undefined;
        if (!this.movies[id]) {
          // Peli de una búsqueda personal: la validamos contra TMDB (nunca nos fiamos de lo que manda el cliente).
          if (Object.keys(this.movies).length - this.deck.length >= MAX_EXTRA) return;
          try {
            const r = await tmdb(this.env, `/movie/${id}`, { language: "es-ES" });
            if (!r?.id || !r.poster_path || r.adult) return;
            newMovie = toMovie(r);
            this.movies[id] = newMovie;
          } catch { return; }
        }
        (this.votes[userId] ||= {})[id] = msg.vote;
        await this.ctx.storage.put(newMovie ? { votes: this.votes, movies: this.movies } : { votes: this.votes });
        this.broadcast({ type: "vote", userId, movieId: id, vote: msg.vote, movie: newMovie });

        if (msg.vote === "like" && !this.matches.some((m) => m.movieId === id)) {
          const others = Object.keys(this.members).filter((u) => u !== userId);
          if (others.length && others.every((u) => this.votes[u]?.[id] === "like")) {
            const match = { movieId: id, at: Date.now() };
            this.matches.push(match);
            await this.ctx.storage.put("matches", this.matches);
            this.broadcast({ type: "match", ...match });
          }
        }
        if (this.needsRefill()) this.ctx.waitUntil(this.refill());
        return;
      }

      case "undo": {
        const id = Math.trunc(Number(msg.movieId));
        if (!this.votes[userId]?.[id]) return;
        delete this.votes[userId][id];
        const hadMatch = this.matches.some((m) => m.movieId === id);
        if (hadMatch) this.matches = this.matches.filter((m) => m.movieId !== id);
        await this.ctx.storage.put({ votes: this.votes, matches: this.matches });
        this.broadcast({ type: "unvote", userId, movieId: id });
        if (hadMatch) this.broadcast({ type: "unmatch", movieId: id });
        return;
      }

      case "reset": {
        delete this.votes[userId];
        this.matches = [];
        await this.ctx.storage.put({ votes: this.votes, matches: this.matches });
        this.broadcast({ type: "state", state: this.state() });
        return;
      }

      case "filters": {
        if (this.generating) return;
        this.meta.filters = sanitizeFilters(msg.filters || {});
        this.meta.usedPages = [];
        this.meta.exhausted = false;
        // Nos quedamos solo con las pelis votadas o con match; el resto del mazo se regenera.
        const keep = new Set<number>(this.matches.map((m) => m.movieId));
        for (const v of Object.values(this.votes)) for (const id of Object.keys(v)) keep.add(Number(id));
        const movies: Record<number, Movie> = {};
        for (const id of keep) if (this.movies[id]) movies[id] = this.movies[id];
        this.movies = movies;
        this.deck = [];
        await this.ctx.storage.put({ meta: this.meta, deck: this.deck, movies: this.movies });
        await this.refill(true);
        return;
      }

      case "more":
        if (this.needsRefill()) await this.refill();
        return;
    }
  }

  async hello(ws: WebSocket, msg: Extract<ClientMsg, { type: "hello" }>) {
    const secret = clean(msg.secret, 100);
    if (secret.length < 20) {
      this.send(ws, { type: "error", code: "bad", message: "Identidad no válida" });
      ws.close(4000, "bad");
      return;
    }
    const id = await publicId(this.meta!.code, secret);
    if (!this.members[id] && Object.keys(this.members).length >= MAX_MEMBERS) {
      this.send(ws, { type: "error", code: "full", message: "La sala ya tiene 2 personas" });
      ws.close(4000, "full");
      return;
    }
    this.members[id] = { id, name: clean(msg.name, 24) || "Anónimo", avatar: clean(msg.avatar, 8) || "🍿", joinedAt: this.members[id]?.joinedAt || Date.now() };
    this.meta!.lastActive = Date.now();
    await this.ctx.storage.put({ members: this.members, meta: this.meta });
    await this.ctx.storage.setAlarm(Date.now() + ROOM_TTL_MS);

    ws.serializeAttachment({ userId: id });
    this.send(ws, { type: "welcome", you: id });
    this.send(ws, { type: "state", state: this.state() });
    this.broadcast({ type: "members", members: this.memberList() });
    if (this.needsRefill()) this.ctx.waitUntil(this.refill());
  }

  /** Caducidad: si nadie ha entrado en 30 días, se borra todo (nombres, votos, matches). */
  async alarm() {
    const last = this.meta?.lastActive || this.meta?.createdAt || 0;
    if (this.meta && Date.now() - last < ROOM_TTL_MS - 60_000) {
      await this.ctx.storage.setAlarm(last + ROOM_TTL_MS);
      return;
    }
    for (const ws of this.ctx.getWebSockets()) { try { ws.close(4001, "expired"); } catch {} }
    await this.ctx.storage.deleteAll();
    this.meta = null; this.deck = []; this.movies = {}; this.members = {}; this.votes = {}; this.matches = [];
  }

  async webSocketClose(ws: WebSocket, code: number) {
    this.rate.delete(ws);
    try { ws.close(code, "bye"); } catch {}
    if (this.meta) this.broadcast({ type: "members", members: this.memberList(ws) });
  }

  async webSocketError(ws: WebSocket) {
    this.rate.delete(ws);
    if (this.meta) this.broadcast({ type: "members", members: this.memberList(ws) });
  }

  // ---------- helpers ----------

  allow(ws: WebSocket) {
    const now = Date.now();
    const r = this.rate.get(ws);
    if (!r || now - r.start > RATE_WINDOW_MS) { this.rate.set(ws, { start: now, n: 1 }); return true; }
    r.n++;
    return r.n <= RATE_MAX_MSGS;
  }

  needsRefill() {
    if (!this.meta || this.meta.exhausted || this.generating || this.deck.length >= MAX_DECK) return false;
    const ids = Object.keys(this.members);
    if (!ids.length) return this.deck.length === 0;
    return ids.some((u) => this.deck.filter((id) => !this.votes[u]?.[id]).length < REFILL_WHEN_LEFT);
  }

  async refill(force = false) {
    if (!this.meta || this.generating || (!force && this.meta.exhausted)) return;
    this.generating = true;
    this.broadcast({ type: "generating", generating: true });
    try {
      const exclude = new Set<number>(this.deck);
      for (const v of Object.values(this.votes)) for (const id of Object.keys(v)) exclude.add(Number(id));
      const batch = await generateBatch(this.env, this.meta.filters, exclude, this.meta.usedPages || [], this.meta.seed);
      for (const m of batch.movies) { this.movies[m.id] = m; this.deck.push(m.id); }
      this.meta.usedPages = batch.usedPages;
      this.meta.exhausted = batch.exhausted || this.deck.length >= MAX_DECK;
      await this.ctx.storage.put({ meta: this.meta, deck: this.deck, movies: this.movies });
      this.lastError = null;
    } catch (e) {
      console.error("refill", e);
      this.lastError = "TMDB no responde";
    } finally {
      this.generating = false;
      if (this.meta) {
        this.broadcast({
          type: "deck",
          deck: this.deck,
          movies: this.movies,
          generating: false,
          exhausted: !!this.meta.exhausted,
          filters: this.meta.filters,
          error: this.lastError,
        });
      }
    }
  }

  memberList(closing?: WebSocket): Member[] {
    const online = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === closing || ws.readyState !== WebSocket.OPEN) continue;
      const a = ws.deserializeAttachment() as { userId?: string } | null;
      if (a?.userId) online.add(a.userId);
    }
    return Object.values(this.members)
      .sort((a, b) => a.joinedAt - b.joinedAt)
      .map((m) => ({ id: m.id, name: m.name, avatar: m.avatar, online: online.has(m.id) }));
  }

  state(): RoomState {
    return {
      code: this.meta!.code,
      filters: this.meta!.filters,
      deck: this.deck,
      movies: this.movies,
      members: this.memberList(),
      votes: this.votes,
      matches: this.matches,
      generating: this.generating,
      exhausted: this.meta!.exhausted,
      error: this.lastError,
    };
  }

  send(ws: WebSocket, msg: ServerMsg) {
    try { ws.send(JSON.stringify(msg)); } catch {}
  }

  /** Solo a conexiones identificadas (que ya han mandado "hello"). */
  broadcast(msg: ServerMsg) {
    const data = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as { userId?: string } | null;
      if (!a?.userId) continue;
      try { ws.send(data); } catch {}
    }
  }
}

export function sanitizeFilters(f: Partial<Filters>): Filters {
  const nums = (a: unknown, max = 20) => (Array.isArray(a) ? a.slice(0, max).map(Number).filter(Number.isFinite) : []);
  const runtime = ["any", "short", "medium", "long"].includes(f.runtime as string) ? (f.runtime as Filters["runtime"]) : "any";
  const year = (y: unknown) => (y && Number(y) > 1880 && Number(y) < 2100 ? Number(y) : null);
  return {
    providers: nums(f.providers),
    genres: nums(f.genres),
    excludeGenres: nums(f.excludeGenres),
    runtime,
    yearFrom: year(f.yearFrom),
    yearTo: year(f.yearTo),
    minRating: Math.min(9, Math.max(0, Number(f.minRating) || 0)),
    lang: typeof f.lang === "string" && /^[a-z]{2}$/.test(f.lang) ? f.lang : null,
    ages: Array.isArray(f.ages) ? f.ages.filter((a) => ["A", "7", "12", "16", "18"].includes(a)) : [],
  };
}
