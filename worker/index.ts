import { DEFAULT_FILTERS, type Filters, type SearchQuery } from "../shared/types";
import { genres, movieDetail, people, providers, search, type Env } from "./tmdb";
import { Room, sanitizeFilters } from "./room";

export { Room };

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_RE = /^[A-Z0-9]{4}$/;

function json(data: unknown, init: ResponseInit & { cache?: number } = {}) {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", init.cache ? `public, max-age=${init.cache}` : "no-store");
  return new Response(JSON.stringify(data), { ...init, headers });
}

function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}

async function api(req: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname.replace(/^\/api/, "");

  if (path === "/health") {
    const token = env.TMDB_TOKEN || "";
    const kind = !token ? "falta" : token === "mock" ? "mock" : token.startsWith("eyJ") ? "read_access_token" : `clave_corta_${token.length}_caracteres`;
    try {
      const r = await fetch("https://api.themoviedb.org/3/configuration", { headers: { Authorization: `Bearer ${token}`, accept: "application/json" } });
      return json({ tmdb: r.ok ? "ok" : `error ${r.status}`, token: kind });
    } catch (e) {
      return json({ tmdb: `sin conexión: ${(e as Error).message}`, token: kind });
    }
  }
  if (path === "/providers") return json(await providers(env), { cache: 86400 });
  if (path === "/genres") return json(await genres(env), { cache: 86400 });

  const movie = path.match(/^\/movie\/(\d+)$/);
  if (movie) return json(await movieDetail(env, Number(movie[1])), { cache: 21600 });

  if (path === "/person") {
    const q = (url.searchParams.get("q") || "").trim().slice(0, 80);
    if (q.length < 2) return json([]);
    return json(await people(env, q), { cache: 3600 });
  }

  if (path === "/search" && req.method === "POST") {
    const body = (await req.json()) as Partial<SearchQuery>;
    const q: SearchQuery = {
      ...sanitizeFilters(body),
      people: Array.isArray(body.people) ? body.people.slice(0, 5).map((p) => ({ id: Number(p.id), name: String(p.name).slice(0, 80) })) : [],
      page: Math.min(500, Math.max(1, Number(body.page) || 1)),
    };
    return json(await search(env, q));
  }

  if (path === "/room" && req.method === "POST") {
    const body = (await req.json().catch(() => ({}))) as { filters?: Filters };
    const filters = sanitizeFilters(body.filters || DEFAULT_FILTERS);
    for (let i = 0; i < 5; i++) {
      const code = newCode();
      const stub = env.ROOM.get(env.ROOM.idFromName(code));
      const res = await stub.fetch("https://room/init", { method: "POST", body: JSON.stringify({ code, filters }) });
      if (res.ok) return json({ code });
      if (res.status !== 409) return json({ error: "No se pudo crear la sala" }, { status: 500 });
    }
    return json({ error: "No se pudo crear la sala" }, { status: 500 });
  }

  const ws = path.match(/^\/room\/([A-Za-z0-9]{4})\/ws$/);
  if (ws) {
    const code = ws[1].toUpperCase();
    if (!CODE_RE.test(code)) return json({ error: "Código inválido" }, { status: 400 });
    const stub = env.ROOM.get(env.ROOM.idFromName(code));
    const target = new URL("https://room/ws");
    target.search = url.search;
    return stub.fetch(new Request(target, req));
  }

  return json({ error: "No encontrado" }, { status: 404 });
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        return await api(req, env, url);
      } catch (e) {
        console.error(e);
        return json({ error: `Error hablando con TMDB: ${(e as Error).message}` }, { status: 502 });
      }
    }
    return env.ASSETS.fetch(req);
  },
} satisfies ExportedHandler<Env>;
