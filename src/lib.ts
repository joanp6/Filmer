import type { Filters, Movie, MovieDetail, SearchQuery } from "../shared/types";

export const img = (path: string | null | undefined, size: "w92" | "w185" | "w342" | "w500" | "w780" = "w500") =>
  path && !path.startsWith("/mock") ? `https://image.tmdb.org/t/p/${size}${path}` : null;

async function get<T>(url: string): Promise<T> {
  const r = await fetch(url);
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Error ${r.status}`);
  return r.json();
}
async function post<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Error ${r.status}`);
  return r.json();
}

export interface Provider { id: number; name: string; logo: string | null }
export interface Genre { id: number; name: string }
export interface Person { id: number; name: string; dept: string; photo: string | null }

let providersP: Promise<Provider[]> | null = null;
let genresP: Promise<Genre[]> | null = null;
const details = new Map<number, Promise<MovieDetail>>();

// Plataformas que mostramos, en este orden. Se buscan por nombre para no depender de IDs.
const CURATED: [RegExp, string][] = [
  [/^netflix$/i, "Netflix"],
  [/^amazon prime video$/i, "Prime Video"],
  [/^disney ?(plus|\+)$/i, "Disney+"],
  [/^(hbo )?max$/i, "Max"],
  [/^filmin$/i, "Filmin"],
  [/^movistar ?(plus|\+)/i, "Movistar+"],
  [/^skyshowtime$/i, "SkyShowtime"],
  [/^apple tv( plus|\+)?$/i, "Apple TV+"],
];

export const api = {
  providers: () =>
    (providersP ||= get<Provider[]>("/api/providers").then((all) => {
      const out: Provider[] = [];
      for (const [re, label] of CURATED) {
        const p = all.find((x) => re.test(x.name.trim()));
        if (p && !out.some((o) => o.id === p.id)) out.push({ ...p, name: label });
      }
      return out.length ? out : all.slice(0, 8);
    }).catch((e) => { providersP = null; throw e; })),
  genres: () => (genresP ||= get<Genre[]>("/api/genres").catch((e) => { genresP = null; throw e; })),
  movie: (id: number) => {
    if (!details.has(id)) {
      const p = get<MovieDetail>(`/api/movie/${id}`);
      p.catch(() => details.delete(id));
      details.set(id, p);
    }
    return details.get(id)!;
  },
  people: (q: string) => get<Person[]>(`/api/person?q=${encodeURIComponent(q)}`),
  search: (q: SearchQuery) => post<{ results: Movie[]; totalPages: number }>("/api/search", q),
  createRoom: (filters: Filters) => post<{ code: string }>("/api/room", { filters }),
};

// ---------- identidad anónima del dispositivo ----------

// `secret` nunca sale del móvil salvo hacia la sala; los demás solo ven un ID derivado de él.
export interface Me { id: string; secret: string; name: string; avatar: string }
export const AVATARS = ["🍿", "🎬", "🦊", "🐼", "🐸", "🦄", "🐙", "🌵", "👽", "🤠", "🧛", "🦖"];

function safeGet(key: string) { try { return localStorage.getItem(key); } catch { return null; } }
function safeSet(key: string, v: string) { try { localStorage.setItem(key, v); } catch {} }
function safeDel(key: string) { try { localStorage.removeItem(key); } catch {} }

const newSecret = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, "0")).join("");

export function loadMe(): Me | null {
  try {
    const m = JSON.parse(safeGet("filmer:me") || "null");
    if (!m?.id) return null;
    if (!m.secret) { m.secret = newSecret(); safeSet("filmer:me", JSON.stringify(m)); } // migración
    return m;
  } catch { return null; }
}
export function saveMe(name: string, avatar: string, prev?: Me | null): Me {
  const me: Me = { id: prev?.id || crypto.randomUUID(), secret: prev?.secret || newSecret(), name: name.trim().slice(0, 24) || "Anónimo", avatar };
  safeSet("filmer:me", JSON.stringify(me));
  return me;
}

// ---------- historial de likes (local, entre salas) ----------

export interface HistoryItem { movie: Movie; at: number; room: string }
const HKEY = "filmer:history";

export function loadHistory(): HistoryItem[] {
  try { return JSON.parse(safeGet(HKEY) || "[]"); } catch { return []; }
}
export function pushHistory(movie: Movie, room: string) {
  const h = loadHistory().filter((x) => x.movie.id !== movie.id);
  h.unshift({ movie, at: Date.now(), room });
  safeSet(HKEY, JSON.stringify(h.slice(0, 60)));
}
export function dropHistory(movieId: number) {
  safeSet(HKEY, JSON.stringify(loadHistory().filter((x) => x.movie.id !== movieId)));
}
export function clearHistory() { safeDel(HKEY); }

export function lastRoom() { return safeGet("filmer:room"); }
export function setLastRoom(code: string | null) { code ? safeSet("filmer:room", code) : safeDel("filmer:room"); }

export const LANGS: [string, string][] = [
  ["es", "Español"], ["en", "Inglés"], ["fr", "Francés"], ["it", "Italiano"],
  ["de", "Alemán"], ["ja", "Japonés"], ["ko", "Coreano"], ["ca", "Catalán"],
];

export function hash(n: number) {
  let x = n | 0;
  x = ((x >> 16) ^ x) * 0x45d9f3b; x = ((x >> 16) ^ x) * 0x45d9f3b; x = (x >> 16) ^ x;
  return Math.abs(x);
}

export function fmtRuntime(min: number | null | undefined) {
  if (!min) return null;
  const h = Math.floor(min / 60), m = min % 60;
  return h ? `${h} h ${m ? `${m} min` : ""}`.trim() : `${m} min`;
}
