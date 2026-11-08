import { DurableObject } from "cloudflare:workers";
import type { ClientMsg, Filters, Member, Movie, RoomState, ServerMsg, Vote } from "../shared/types";
import { generateBatch, type Env } from "./tmdb";

interface Meta {
  code: string;
  filters: Filters;
  seed: number;
  nextPage: number;
  exhausted: boolean;
  createdAt: number;
}
interface StoredMember { id: string; name: string; avatar: string; joinedAt: number }

const MAX_MEMBERS = 2;
const REFILL_WHEN_LEFT = 15;

export class Room extends DurableObject<Env> {
  meta: Meta | null = null;
  deck: number[] = [];
  movies: Record<number, Movie> = {};
  members: Record<string, StoredMember> = {};
  votes: Record<string, Record<number, Vote>> = {};
  matches: { movieId: number; at: number }[] = [];
  generating = false;
  lastError: string | null = null;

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
      this.meta = { code, filters, seed: Math.floor(Math.random() * 2 ** 31), nextPage: 1, exhausted: false, createdAt: Date.now() };
      await this.ctx.storage.put("meta", this.meta);
      // Primer lote ya generado al crear la sala.
      await this.refill(true);
      return Response.json({ ok: true });
    }

    if (url.pathname === "/ws") {
      if (req.headers.get("Upgrade") !== "websocket") return new Response("Se esperaba WebSocket", { status: 426 });
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      const userId = (url.searchParams.get("userId") || "").slice(0, 64);
      const name = (url.searchParams.get("name") || "Anónimo").slice(0, 24);
      const avatar = (url.searchParams.get("avatar") || "🍿").slice(0, 8);

      const fail = (code: "notfound" | "full" | "bad", message: string) => {
        server.accept();
        server.send(JSON.stringify({ type: "error", code, message } satisfies ServerMsg));
        server.close(4000, code);
        return new Response(null, { status: 101, webSocket: client });
      };
      if (!userId) return fail("bad", "Falta el usuario");
      if (!this.meta) return fail("notfound", "Esa sala no existe");
      if (!this.members[userId] && Object.keys(this.members).length >= MAX_MEMBERS) return fail("full", "La sala ya tiene 2 personas");

      this.members[userId] = { id: userId, name, avatar, joinedAt: this.members[userId]?.joinedAt || Date.now() };
      await this.ctx.storage.put("members", this.members);

      this.ctx.acceptWebSocket(server, [userId]);
      server.serializeAttachment({ userId });
      server.send(JSON.stringify({ type: "state", state: this.state() } satisfies ServerMsg));
      this.broadcast({ type: "members", members: this.memberList() });
      if (this.needsRefill()) this.ctx.waitUntil(this.refill());
      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response("Not found", { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    const { userId } = (ws.deserializeAttachment() || {}) as { userId?: string };
    if (!userId || !this.meta) return;
    let msg: ClientMsg;
    try { msg = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw)); } catch { return; }

    switch (msg.type) {
      case "ping":
        ws.send(JSON.stringify({ type: "pong" } satisfies ServerMsg));
        return;

      case "vote": {
        const id = Number(msg.movieId);
        if (!id || !["like", "nope", "seen"].includes(msg.vote)) return;
        let newMovie: Movie | undefined;
        if (!this.movies[id] && msg.movie && msg.movie.id === id) {
          // Peli que viene de una búsqueda personal: la guardamos para que le salga al compa.
          newMovie = sanitizeMovie(msg.movie);
          this.movies[id] = newMovie;
        }
        if (!this.movies[id]) return;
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
        const id = Number(msg.movieId);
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
        this.meta.filters = sanitizeFilters(msg.filters);
        this.meta.nextPage = 1;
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

  async webSocketClose(ws: WebSocket, code: number) {
    try { ws.close(code, "bye"); } catch {}
    this.broadcast({ type: "members", members: this.memberList(ws) });
  }

  async webSocketError(ws: WebSocket) {
    this.broadcast({ type: "members", members: this.memberList(ws) });
  }

  // ---------- helpers ----------

  needsRefill() {
    if (!this.meta || this.meta.exhausted || this.generating) return false;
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
      const batch = await generateBatch(this.env, this.meta.filters, exclude, this.meta.nextPage, this.meta.seed);
      for (const m of batch.movies) { this.movies[m.id] = m; this.deck.push(m.id); }
      this.meta.nextPage = batch.nextPage;
      this.meta.exhausted = batch.exhausted;
      await this.ctx.storage.put({ meta: this.meta, deck: this.deck, movies: this.movies });
      this.lastError = null;
    } catch (e) {
      console.error("refill", e);
      this.lastError = (e as Error).message || "Error desconocido";
    } finally {
      this.generating = false;
      this.broadcast({
        type: "deck",
        deck: this.deck,
        movies: this.movies,
        generating: false,
        exhausted: !!this.meta?.exhausted,
        filters: this.meta!.filters,
        error: this.lastError,
      });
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

  broadcast(msg: ServerMsg) {
    const data = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(data); } catch {}
    }
  }
}

function sanitizeMovie(m: Movie): Movie {
  return {
    id: Number(m.id),
    title: String(m.title || "").slice(0, 200),
    year: m.year ? Number(m.year) : null,
    poster: m.poster ? String(m.poster).slice(0, 100) : null,
    backdrop: m.backdrop ? String(m.backdrop).slice(0, 100) : null,
    rating: Number(m.rating) || 0,
    votes: Number(m.votes) || 0,
    genreIds: Array.isArray(m.genreIds) ? m.genreIds.slice(0, 10).map(Number) : [],
    overview: String(m.overview || "").slice(0, 300),
    lang: String(m.lang || "").slice(0, 5),
  };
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
