import type { Filters, Movie, MovieDetail, SearchQuery } from "../shared/types";
import { mockTmdb } from "./mock";

interface RateLimiter { limit(o: { key: string }): Promise<{ success: boolean }> }

export interface Env {
  ROOM: DurableObjectNamespace;
  ASSETS: Fetcher;
  TMDB_TOKEN?: string;
  API_LIMITER?: RateLimiter;
  ROOM_LIMITER?: RateLimiter;
}

const API = "https://api.themoviedb.org/3";
const LANG = "es-ES";
const REGION = "ES";

// Caché en memoria del isolate (TMDB cambia poco; ahorra llamadas).
const memo = new Map<string, { at: number; data: unknown }>();
const TTL = 6 * 60 * 60 * 1000;

export async function tmdb<T = any>(env: Env, path: string, params: Record<string, string | number | undefined> = {}): Promise<T> {
  const url = new URL(API + path);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
  const key = url.toString();
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.data as T;

  let data: unknown;
  const token = (env.TMDB_TOKEN || "").trim();
  if (!token || token === "mock") {
    data = mockTmdb(path, url.searchParams);
  } else {
    // Vale tanto el "API Read Access Token" (eyJ…, va en cabecera) como la clave corta v3 (va en la URL).
    const bearer = token.startsWith("eyJ");
    const target = new URL(key);
    if (!bearer) target.searchParams.set("api_key", token);
    const res = await fetch(target.toString(), {
      headers: bearer ? { Authorization: `Bearer ${token}`, accept: "application/json" } : { accept: "application/json" },
    });
    if (!res.ok) throw new Error(`TMDB ${res.status} en ${path}`);
    data = await res.json();
  }
  if (memo.size > 500) memo.clear();
  memo.set(key, { at: Date.now(), data });
  return data as T;
}

export function toMovie(r: any): Movie {
  const date: string = r.release_date || "";
  const overview: string = r.overview || "";
  return {
    id: r.id,
    title: r.title || r.original_title || "Sin título",
    year: date ? Number(date.slice(0, 4)) : null,
    poster: r.poster_path || null,
    backdrop: r.backdrop_path || null,
    rating: Math.round((r.vote_average || 0) * 10) / 10,
    votes: r.vote_count || 0,
    genreIds: r.genre_ids || (r.genres ? r.genres.map((g: any) => g.id) : []),
    overview: overview.length > 300 ? overview.slice(0, 297).trimEnd() + "…" : overview,
    lang: r.original_language || "",
  };
}

export function discoverParams(f: Filters, extra: Record<string, string | number | undefined> = {}) {
  const p: Record<string, string | number | undefined> = {
    language: LANG,
    watch_region: REGION,
    with_watch_monetization_types: "flatrate",
    include_adult: "false",
    include_video: "false",
  };
  if (f.providers.length) p.with_watch_providers = f.providers.join("|");
  if (f.genres.length) p.with_genres = f.genres.join("|");
  if (f.excludeGenres.length) p.without_genres = f.excludeGenres.join(",");
  if (f.runtime === "short") p["with_runtime.lte"] = 90;
  if (f.runtime === "medium") { p["with_runtime.gte"] = 90; p["with_runtime.lte"] = 120; }
  if (f.runtime === "long") p["with_runtime.gte"] = 120;
  if (f.yearFrom) p["primary_release_date.gte"] = `${f.yearFrom}-01-01`;
  if (f.yearTo) p["primary_release_date.lte"] = `${f.yearTo}-12-31`;
  if (f.minRating > 0) p["vote_average.gte"] = f.minRating;
  if (f.lang) p.with_original_language = f.lang;
  if (f.ages.length) { p.certification_country = REGION; p.certification = f.ages.join("|"); }
  return { ...p, ...extra };
}

// Nota ponderada (media bayesiana): evita que una peli con 3 votos y un 9 salga la primera.
export function weighted(m: Movie) {
  const k = 300, C = 6.6;
  return (m.votes / (m.votes + k)) * m.rating + (k / (m.votes + k)) * C;
}

export function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

const PAGES_PER_BATCH = 6;
const BATCH_SIZE = 100;
const PAGE_WINDOW = 15; // cada lote elige páginas al azar entre las ~300 mejor valoradas aún no usadas
const ORDER_NOISE = 2; // cuánto azar meter en el orden (la nota ponderada va de ~6 a ~9)

/**
 * Genera un lote: cada sala elige páginas distintas al azar dentro de las mejor valoradas
 * y las ordena con azar ponderado (las buenas tienden a salir antes, pero no siempre igual).
 */
export async function generateBatch(env: Env, filters: Filters, exclude: Set<number>, usedPages: number[], seed: number) {
  let minVotes = 150;
  const params = (page: number) => discoverParams(filters, { sort_by: "vote_average.desc", "vote_count.gte": minVotes, page });
  const first = await tmdb(env, "/discover/movie", params(1));
  if (first.total_results < 60) minVotes = 15; // filtros muy estrictos: relajamos
  const probe = minVotes === 150 ? first : await tmdb(env, "/discover/movie", params(1));
  const totalPages = Math.min(probe.total_pages || 0, 500);

  const used = new Set(usedPages);
  const rand = rng(seed + used.size * 7919 + 1);
  const pool: Movie[] = [];
  const seenHere = new Set<number>();

  // Pedimos páginas al azar hasta tener suficientes candidatas nuevas.
  for (let i = 0; i < PAGES_PER_BATCH * 3 && pool.length < BATCH_SIZE * 1.15; i++) {
    const window = Math.min(totalPages, used.size + PAGE_WINDOW);
    const candidates: number[] = [];
    for (let p = 1; p <= window; p++) if (!used.has(p)) candidates.push(p);
    if (!candidates.length) break;
    const page = candidates[Math.floor(rand() * candidates.length)];
    used.add(page);
    const data = page === 1 ? probe : await tmdb(env, "/discover/movie", params(page));
    for (const r of data.results || []) {
      if (!r.poster_path || exclude.has(r.id) || seenHere.has(r.id)) continue;
      seenHere.add(r.id);
      pool.push(toMovie(r));
    }
  }
  const exhausted = used.size >= totalPages;

  // Orden con azar ponderado: nota ponderada + ruido aleatorio de la sala.
  const keyed = pool.map((m) => ({ m, k: weighted(m) + rand() * ORDER_NOISE }));
  keyed.sort((a, b) => b.k - a.k);
  const picked = keyed.slice(0, BATCH_SIZE).map((x) => x.m);
  return { movies: picked, exhausted, usedPages: [...used] };
}

export async function search(env: Env, q: SearchQuery) {
  const extra: Record<string, string | number | undefined> = { sort_by: "popularity.desc", "vote_count.gte": 10, page: q.page || 1 };
  if (q.people.length) extra.with_people = q.people.map((p) => p.id).join("|");
  const data = await tmdb(env, "/discover/movie", discoverParams(q, extra));
  return {
    results: (data.results || []).filter((r: any) => r.poster_path).map(toMovie) as Movie[],
    totalPages: Math.min(data.total_pages || 0, 500),
  };
}

export async function movieDetail(env: Env, id: number): Promise<MovieDetail> {
  const r = await tmdb(env, `/movie/${id}`, {
    language: LANG,
    append_to_response: "credits,videos,watch/providers,release_dates",
    include_video_language: "es,en",
  });
  const base = toMovie(r);
  base.overview = r.overview || "";
  const vids: any[] = r.videos?.results || [];
  const yt = vids.filter((v) => v.site === "YouTube" && (v.type === "Trailer" || v.type === "Teaser"));
  const trailer = (yt.find((v) => v.iso_639_1 === "es" && v.type === "Trailer") || yt.find((v) => v.type === "Trailer") || yt[0])?.key || null;
  const es = r["watch/providers"]?.results?.[REGION];
  const cert = (r.release_dates?.results || []).find((x: any) => x.iso_3166_1 === REGION)?.release_dates?.find((d: any) => d.certification)?.certification || null;
  return {
    ...base,
    runtime: r.runtime || null,
    tagline: r.tagline || "",
    genres: (r.genres || []).map((g: any) => g.name),
    cast: (r.credits?.cast || []).slice(0, 8).map((c: any) => ({ name: c.name, character: c.character || "", photo: c.profile_path || null })),
    directors: (r.credits?.crew || []).filter((c: any) => c.job === "Director").map((c: any) => c.name),
    trailer,
    // Quitamos variantes duplicadas ("Netflix Standard with Ads", canales de Amazon…).
    providers: (es?.flatrate || [])
      .filter((p: any) => !/with ads|amazon channel|apple tv channel/i.test(p.provider_name || ""))
      .map((p: any) => ({ id: p.provider_id, name: p.provider_name, logo: p.logo_path || null })),
    watchLink: es?.link || null,
    certification: cert,
  };
}

export async function providers(env: Env) {
  const data = await tmdb(env, "/watch/providers/movie", { language: LANG, watch_region: REGION });
  return (data.results || [])
    .map((p: any) => ({ id: p.provider_id, name: p.provider_name, logo: p.logo_path || null, priority: p.display_priorities?.[REGION] ?? p.display_priority ?? 999 }))
    .sort((a: any, b: any) => a.priority - b.priority);
}

export async function genres(env: Env) {
  const data = await tmdb(env, "/genre/movie/list", { language: LANG });
  return (data.genres || []) as { id: number; name: string }[];
}

export async function people(env: Env, query: string) {
  const data = await tmdb(env, "/search/person", { query, language: LANG, include_adult: "false" });
  return (data.results || []).slice(0, 8).map((p: any) => ({
    id: p.id,
    name: p.name,
    dept: p.known_for_department || "",
    photo: p.profile_path || null,
  }));
}
