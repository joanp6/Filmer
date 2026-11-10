import { DEFAULT_FILTERS, type Filters, type SearchQuery } from "../shared/types";
import { genres, movieDetail, people, providers, search, tmdb, type Env } from "./tmdb";
import { Room, sanitizeFilters } from "./room";

export { Room };

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LEN = 6; // 32^6 ≈ 1.000 millones de combinaciones
const CODE_RE = /^[A-Z0-9]{6}$/;
const MAX_BODY = 4096;

const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
};

function json(data: unknown, init: ResponseInit & { cache?: number } = {}) {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", init.cache ? `public, max-age=${init.cache}` : "no-store");
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
  return new Response(JSON.stringify(data), { ...init, headers });
}

function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LEN));
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}

async function readBody<T>(req: Request): Promise<T | null> {
  const text = await req.text();
  if (text.length > MAX_BODY) return null;
  try { return JSON.parse(text || "{}") as T; } catch { return null; }
}

/** Límite por IP. Si el binding no existe (desarrollo local), no limita. */
async function limited(limiter: Env["API_LIMITER"], req: Request) {
  if (!limiter) return false;
  const ip = req.headers.get("cf-connecting-ip") || "local";
  const { success } = await limiter.limit({ key: ip });
  return !success;
}

const tooMany = () => json({ error: "Demasiadas peticiones. Espera un minuto y vuelve a intentarlo." }, { status: 429, headers: { "retry-after": "60" } });

async function api(req: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname.replace(/^\/api/, "");
  if (await limited(env.API_LIMITER, req)) return tooMany();

  if (path === "/health") {
    try { await tmdb(env, "/configuration"); return json({ tmdb: "ok" }); }
    catch { return json({ tmdb: "error" }, { status: 503 }); }
  }

  if (path === "/providers") return json(await providers(env), { cache: 86400 });
  if (path === "/genres") return json(await genres(env), { cache: 86400 });

  const movie = path.match(/^\/movie\/(\d{1,9})$/);
  if (movie) return json(await movieDetail(env, Number(movie[1])), { cache: 21600 });

  if (path === "/person") {
    const q = (url.searchParams.get("q") || "").trim().slice(0, 80);
    if (q.length < 2) return json([]);
    return json(await people(env, q), { cache: 3600 });
  }

  if (path === "/search" && req.method === "POST") {
    const body = await readBody<Partial<SearchQuery>>(req);
    if (!body) return json({ error: "Petición no válida" }, { status: 400 });
    const q: SearchQuery = {
      ...sanitizeFilters(body),
      people: Array.isArray(body.people) ? body.people.slice(0, 5).map((p) => ({ id: Math.trunc(Number(p?.id)) || 0, name: String(p?.name ?? "").slice(0, 80) })).filter((p) => p.id > 0) : [],
      page: Math.min(500, Math.max(1, Math.trunc(Number(body.page)) || 1)),
    };
    return json(await search(env, q));
  }

  if (path === "/room" && req.method === "POST") {
    if (await limited(env.ROOM_LIMITER, req)) return tooMany();
    const body = (await readBody<{ filters?: Filters }>(req)) || {};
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

  const ws = path.match(/^\/room\/([A-Za-z0-9]{6})\/ws$/);
  if (ws) {
    const code = ws[1].toUpperCase();
    if (!CODE_RE.test(code)) return json({ error: "Código inválido" }, { status: 400 });
    // Solo aceptamos conexiones abiertas desde la propia web (evita que otra página use tus salas).
    const origin = req.headers.get("origin");
    if (origin && new URL(origin).host !== url.host) return json({ error: "Origen no permitido" }, { status: 403 });
    const stub = env.ROOM.get(env.ROOM.idFromName(code));
    return stub.fetch(new Request("https://room/ws", req));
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
        return json({ error: "TMDB no responde ahora mismo. Vuelve a intentarlo en un momento." }, { status: 502 });
      }
    }
    return env.ASSETS.fetch(req);
  },
} satisfies ExportedHandler<Env>;
