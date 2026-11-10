import { AnimatePresence, motion } from "framer-motion";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_FILTERS, type Filters, type Movie, type SearchQuery } from "../shared/types";
import { Deck, type Dir } from "./Deck";
import {
  api, AVATARS, clearHistory, dropHistory, hash, img, lastRoom, loadHistory, loadMe, pushHistory, saveMe, setLastRoom, type Me,
} from "./lib";
import { DetailSheet, FilterForm, PeoplePicker, Sheet } from "./Sheets";
import { useRoom } from "./useRoom";

const codeFromUrl = () => (new URLSearchParams(location.search).get("sala") || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);

export default function App() {
  const [me, setMe] = useState<Me | null>(loadMe);
  const [room, setRoom] = useState<string | null>(() => {
    const c = codeFromUrl();
    return c.length === 6 ? c : null;
  });
  const [notice, setNotice] = useState<string | null>(null);

  const enter = (code: string) => {
    setRoom(code);
    setLastRoom(code);
    history.replaceState(null, "", `/?sala=${code}`);
  };
  const leave = (msg?: string) => {
    setRoom(null);
    setLastRoom(null);
    history.replaceState(null, "", "/");
    if (msg) setNotice(msg);
  };

  if (!me || !room) return <Home me={me} setMe={setMe} pendingCode={room} onEnter={enter} notice={notice} clearNotice={() => setNotice(null)} />;
  return <RoomView key={room} code={room} me={me} onLeave={leave} />;
}

// ---------------------------------------------------------------- portada

function Home({ me, setMe, pendingCode, onEnter, notice, clearNotice }: {
  me: Me | null; setMe: (m: Me) => void; pendingCode: string | null; onEnter: (c: string) => void; notice: string | null; clearNotice: () => void;
}) {
  const [name, setName] = useState(me?.name || "");
  const [avatar, setAvatar] = useState(me?.avatar || AVATARS[Math.floor(Math.random() * AVATARS.length)]);
  const [code, setCode] = useState(pendingCode || "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const prev = lastRoom();

  const ensureMe = () => {
    if (!name.trim()) { setErr("Escribe tu nombre para que tu compa sepa quién eres."); return null; }
    const m = saveMe(name, avatar, me);
    setMe(m);
    return m;
  };
  const create = async () => {
    clearNotice(); setErr(null);
    if (!ensureMe()) return;
    setBusy(true);
    try { onEnter((await api.createRoom(DEFAULT_FILTERS)).code); }
    catch { setErr("No se ha podido crear la sala. Comprueba tu conexión y vuelve a intentarlo."); }
    finally { setBusy(false); }
  };
  const join = (c = code) => {
    clearNotice(); setErr(null);
    const clean = c.toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (clean.length !== 6) { setErr("El código de sala tiene 6 caracteres."); return; }
    if (!ensureMe()) return;
    onEnter(clean);
  };

  return (
    <main className="home">
      <header className="home-head">
        <h1 className="logo">Filmer</h1>
        <p className="lede">Desliza portadas con tu compa. Cuando a los dos os apetece la misma peli, hay match.</p>
      </header>

      {notice && <p className="banner" role="status">{notice}</p>}

      <section className="home-card">
        <label className="field">
          <span>Tu nombre</span>
          <input className="input" value={name} maxLength={24} onChange={(e) => setName(e.target.value)} placeholder="Joan" autoComplete="nickname" />
        </label>
        <div className="field">
          <span id="avatar-label">Tu avatar</span>
          <div className="avatars" role="radiogroup" aria-labelledby="avatar-label">
            {AVATARS.map((a) => (
              <button key={a} type="button" role="radio" aria-checked={a === avatar} className="avatar" onClick={() => setAvatar(a)}>{a}</button>
            ))}
          </div>
        </div>
      </section>

      {pendingCode ? (
        <section className="home-actions">
          <button className="btn btn-primary" onClick={() => join(pendingCode)}>Entrar en la sala {pendingCode}</button>
        </section>
      ) : (
        <section className="home-actions">
          <button className="btn btn-primary" onClick={create} disabled={busy}>{busy ? "Creando sala…" : "Crear sala"}</button>
          <div className="join">
            <input
              className="input code-input"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6))}
              placeholder="Código"
              aria-label="Código de sala"
              autoCapitalize="characters"
              onKeyDown={(e) => e.key === "Enter" && join()}
            />
            <button className="btn btn-ghost" onClick={() => join()}>Unirme</button>
          </div>
          {prev && <button className="link" onClick={() => join(prev)}>Volver a la sala {prev}</button>}
        </section>
      )}
      {err && <p className="error" role="alert">{err}</p>}
      <footer className="home-foot">Datos e imágenes de TMDB. Esta app usa la API de TMDB pero no está avalada ni certificada por TMDB.</footer>
    </main>
  );
}

// ---------------------------------------------------------------- sala

type Tab = "swipe" | "matches" | "history";

function RoomView({ code, me, onLeave }: { code: string; me: Me; onLeave: (msg?: string) => void }) {
  const { state, conn, error, match, myId, clearMatch, send, vote, undo } = useRoom(code, me);
  const meId = myId || "";
  const [tab, setTab] = useState<Tab>("swipe");
  const [open, setOpen] = useState<Movie | null>(null);
  const [sheet, setSheet] = useState<null | "filters" | "search" | "share" | "reset">(null);
  const [genreNames, setGenreNames] = useState<Record<number, string>>({});
  const [undoStack, setUndoStack] = useState<{ movie: Movie; search: boolean }[]>([]);
  const [search, setSearch] = useState<null | { q: SearchQuery; results: Movie[]; page: number; total: number; loading: boolean }>(null);
  const [seenMatches, setSeenMatches] = useState(0);
  const pinned = useRef<number | null>(null);

  useEffect(() => { api.genres().then((g) => setGenreNames(Object.fromEntries(g.map((x) => [x.id, x.name])))).catch(() => {}); }, []);

  useEffect(() => {
    if (error?.code === "notfound") onLeave(`No hay ninguna sala con el código ${code}. Revisa el código o crea una sala nueva.`);
    if (error?.code === "bad") onLeave("No se ha podido entrar en la sala. Vuelve a intentarlo.");
    if (error?.code === "full") onLeave(`La sala ${code} ya tiene dos personas. Pide a tu compa un código nuevo.`);
  }, [error]); // eslint-disable-line react-hooks/exhaustive-deps

  const partner = state?.members.find((m) => m.id !== meId) || null;
  const mine = state?.votes[meId] || {};
  const theirs = (partner && state?.votes[partner.id]) || {};

  // Cola del mazo común: lo que tu compa ya quiere ver se adelanta (en una posición
  // aleatoria entre las próximas cartas), incluidas las pelis de sus búsquedas personales.
  const deckQueue = useMemo(() => {
    if (!state) return [];
    const liked = Object.entries(theirs).filter(([id, v]) => v === "like" && !mine[+id] && state.movies[+id]).map(([id]) => +id);
    const likedSet = new Set(liked);
    const q = state.deck.filter((id) => !mine[id] && !likedSet.has(id) && state.movies[id]);
    liked.sort((a, b) => hash(a) - hash(b)).forEach((id, i) => q.splice(Math.min(q.length, (hash(id) % 4) + i), 0, id));
    const p = pinned.current;
    if (p && q.includes(p)) { q.splice(q.indexOf(p), 1); q.unshift(p); }
    return q.map((id) => state.movies[id]);
  }, [state, mine, theirs]); // eslint-disable-line react-hooks/exhaustive-deps

  const searchQueue = useMemo(() => (search ? search.results.filter((m) => !mine[m.id]) : []), [search, mine]);
  const queue = search ? searchQueue : deckQueue;
  pinned.current = deckQueue[0]?.id ?? null;

  // Búsqueda personal: cargamos más páginas cuando se acaban.
  useEffect(() => {
    if (!search || search.loading || searchQueue.length > 3 || search.page >= search.total) return;
    loadSearch(search.q, search.page + 1, search.results);
  }, [search, searchQueue.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadSearch = async (q: SearchQuery, page: number, prev: Movie[]) => {
    setSearch({ q, results: prev, page: page - 1, total: Infinity, loading: true });
    try {
      const r = await api.search({ ...q, page });
      const ids = new Set(prev.map((m) => m.id));
      setSearch({ q, results: [...prev, ...r.results.filter((m) => !ids.has(m.id))], page, total: r.totalPages, loading: false });
    } catch {
      setSearch({ q, results: prev, page, total: 0, loading: false });
    }
  };

  const onVote = useCallback((m: Movie, dir: Dir) => {
    pinned.current = null;
    const v = dir === 1 ? "like" : "nope";
    vote(m, v);
    if (v === "like") pushHistory(m, code);
    setUndoStack((s) => [...s.slice(-19), { movie: m, search: !!search }]);
  }, [vote, search, code]);

  const onUndo = () => {
    const last = undoStack[undoStack.length - 1];
    if (!last) return;
    setUndoStack((s) => s.slice(0, -1));
    undo(last.movie.id);
    dropHistory(last.movie.id);
    if (!last.search) pinned.current = last.movie.id;
  };

  const onSeen = (m: Movie) => { vote(m, "seen"); setUndoStack((s) => [...s.slice(-19), { movie: m, search: !!search }]); };

  const pending = partner ? Object.keys(theirs).filter((id) => !mine[+id] && state?.movies[+id]).length : 0;
  const matches = state ? [...state.matches].sort((a, b) => b.at - a.at).map((x) => state.movies[x.movieId]).filter(Boolean) : [];
  const unseen = Math.max(0, matches.length - seenMatches);
  useEffect(() => { if (tab === "matches") setSeenMatches(matches.length); }, [tab, matches.length]);

  if (!state || !myId) {
    return (
      <main className="room loading-screen">
        <h1 className="logo small">Filmer</h1>
        <p>{conn === "closed" ? "Sin conexión. Reintentando…" : `Entrando en la sala ${code}…`}</p>
      </main>
    );
  }

  return (
    <main className="room">
      <header className="topbar">
        <button className="room-code" onClick={() => setSheet("share")} aria-label={`Sala ${code}. Invitar a alguien`}>
          <span className="ticket-label">Sala</span>
          <strong>{code}</strong>
        </button>
        <div className="presence" aria-live="polite">
          {partner ? (
            <span className={`who ${partner.online ? "on" : ""}`} title={partner.online ? "Conectado" : "Desconectado"}>
              <span aria-hidden>{partner.avatar}</span> {partner.name}
            </span>
          ) : (
            <button className="who waiting" onClick={() => setSheet("share")}>Invita a tu compa</button>
          )}
          {conn !== "open" && <span className="offline">Reconectando…</span>}
        </div>
        <div className="top-actions">
          <button className="icon-btn" onClick={() => setSheet("search")} aria-label="Búsqueda personal">
            <svg viewBox="0 0 24 24" aria-hidden><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.2-4.2" /></svg>
          </button>
          <button className="icon-btn" onClick={() => setSheet("filters")} aria-label="Filtros de la sala">
            <svg viewBox="0 0 24 24" aria-hidden><path d="M4 7h10M18 7h2M4 17h4M12 17h8" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="17" r="2" /></svg>
          </button>
        </div>
      </header>

      {tab === "swipe" && (
        <>
          {search ? (
            <div className="mode-bar search-bar">
              <span>Búsqueda personal{search.q.people.length ? `: ${search.q.people.map((p) => p.name).join(", ")}` : ""}</span>
              <button className="link" onClick={() => setSearch(null)}>Volver al lote</button>
            </div>
          ) : pending > 0 ? (
            <p className="mode-bar">{partner?.name} ya ha votado {pending} {pending === 1 ? "peli" : "pelis"} que tú no</p>
          ) : null}
          <Deck
            queue={queue}
            genreNames={genreNames}
            onVote={onVote}
            onOpen={setOpen}
            onUndo={onUndo}
            canUndo={undoStack.length > 0}
            empty={
              search ? (
                search.loading ? <p>Buscando…</p> : <><p>No hay más resultados con esta búsqueda.</p><button className="btn btn-ghost" onClick={() => setSearch(null)}>Volver al lote</button></>
              ) : state.generating ? (
                <p>Preparando el lote…</p>
              ) : state.error ? (
                <><p>No se han podido cargar las pelis de TMDB ({state.error}).</p><button className="btn btn-ghost" onClick={() => send({ type: "more" })}>Reintentar</button></>
              ) : false ? (
                <p>Preparando el siguiente lote…</p>
              ) : state.exhausted ? (
                <><p>Ya habéis visto todas las pelis con estos filtros.</p><button className="btn btn-ghost" onClick={() => setSheet("filters")}>Cambiar filtros</button></>
              ) : (
                <><p>Se ha acabado el lote.</p><button className="btn btn-ghost" onClick={() => send({ type: "more" })}>Cargar más pelis</button></>
              )
            }
          />
        </>
      )}

      {tab === "matches" && (
        <section className="panel">
          <h2 className="panel-title">Matches</h2>
          {matches.length === 0 ? (
            <p className="empty">Todavía no coincidís en ninguna. Seguid deslizando: lo que tu compa quiere ver te aparece antes.</p>
          ) : (
            <>
              {matches.length > 1 && (
                <button className="btn btn-primary roulette" onClick={() => setOpen(matches[Math.floor(Math.random() * matches.length)])}>Elegir una al azar</button>
              )}
              <PosterGrid movies={matches} onOpen={setOpen} />
            </>
          )}
        </section>
      )}

      {tab === "history" && <HistoryPanel onOpen={setOpen} onReset={() => setSheet("reset")} code={code} />}

      <nav className="tabs" aria-label="Secciones">
        <button aria-current={tab === "swipe"} onClick={() => setTab("swipe")}>Deslizar</button>
        <button aria-current={tab === "matches"} onClick={() => setTab("matches")}>
          Matches{matches.length > 0 && <span className={`badge ${unseen ? "new" : ""}`}>{matches.length}</span>}
        </button>
        <button aria-current={tab === "history"} onClick={() => setTab("history")}>Historial</button>
      </nav>

      <DetailSheet
        movie={open}
        onClose={() => setOpen(null)}
        onSeen={open && !mine[open.id] ? onSeen : undefined}
        partnerName={partner?.name}
        partnerLiked={!!open && theirs[open.id] === "like"}
      />
      <FiltersSheet open={sheet === "filters"} initial={state.filters} onClose={() => setSheet(null)} onApply={(f) => { send({ type: "filters", filters: f }); setSearch(null); setSheet(null); }} partnerName={partner?.name} />
      <SearchSheet open={sheet === "search"} base={state.filters} onClose={() => setSheet(null)} onSearch={(q) => { setSheet(null); setTab("swipe"); loadSearch(q, 1, []); }} />
      <ShareSheet open={sheet === "share"} code={code} onClose={() => setSheet(null)} onLeave={() => onLeave()} />
      <Sheet open={sheet === "reset"} onClose={() => setSheet(null)} title="Resetear historial"
        footer={<>
          <button className="btn btn-ghost" onClick={() => setSheet(null)}>Cancelar</button>
          <button className="btn btn-danger" onClick={() => { clearHistory(); send({ type: "reset" }); setUndoStack([]); setSheet(null); }}>Resetear</button>
        </>}>
        <p>Se borran tus likes guardados en este móvil y tus votos en la sala {code}, así que volverán a salirte todas las pelis. Los matches de esta sala también se borran.</p>
      </Sheet>

      <AnimatePresence>{match && <MatchTicket movie={match} partner={partner?.name || "tu compa"} onClose={clearMatch} onSee={() => { clearMatch(); setTab("matches"); }} />}</AnimatePresence>
    </main>
  );
}

function PosterGrid({ movies, onOpen }: { movies: Movie[]; onOpen: (m: Movie) => void }) {
  return (
    <ul className="grid">
      {movies.map((m) => (
        <li key={m.id}>
          <button onClick={() => onOpen(m)} aria-label={m.title}>
            {img(m.poster, "w342") ? <img src={img(m.poster, "w342")!} alt="" loading="lazy" /> : <span className="poster-blank">{m.title}</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

function HistoryPanel({ onOpen, onReset, code }: { onOpen: (m: Movie) => void; onReset: () => void; code: string }) {
  const [items] = useState(loadHistory);
  return (
    <section className="panel">
      <h2 className="panel-title">Tus últimos likes</h2>
      {items.length === 0 ? (
        <p className="empty">Aquí aparecen las pelis a las que das ✓, de esta sala y de las anteriores.</p>
      ) : (
        <PosterGrid movies={items.map((i) => i.movie)} onOpen={onOpen} />
      )}
      <button className="btn btn-ghost reset" onClick={onReset}>Resetear historial</button>
      <p className="attribution">Tus likes se guardan solo en este móvil. Sala actual: {code}.</p>
    </section>
  );
}

function FiltersSheet({ open, initial, onClose, onApply, partnerName }: { open: boolean; initial: Filters; onClose: () => void; onApply: (f: Filters) => void; partnerName?: string }) {
  const [f, setF] = useState(initial);
  useEffect(() => { if (open) setF(initial); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Sheet open={open} onClose={onClose} title="Filtros de la sala"
      footer={<>
        <button className="btn btn-ghost" onClick={() => setF({ ...DEFAULT_FILTERS, providers: [] })}>Quitar filtros</button>
        <button className="btn btn-primary" onClick={() => onApply(f)}>Aplicar a la sala</button>
      </>}>
      <p className="hint">Los filtros cambian el lote {partnerName ? `para ti y para ${partnerName}` : "para los dos"}. Las pelis que ya habéis votado no vuelven a salir.</p>
      <FilterForm value={f} onChange={setF} />
    </Sheet>
  );
}

function SearchSheet({ open, base, onClose, onSearch }: { open: boolean; base: Filters; onClose: () => void; onSearch: (q: SearchQuery) => void }) {
  const [q, setQ] = useState<SearchQuery>({ ...base, people: [], page: 1 });
  useEffect(() => { if (open) setQ((p) => ({ ...base, people: p.people, page: 1 })); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Sheet open={open} onClose={onClose} title="Búsqueda personal"
      footer={<button className="btn btn-primary wide" onClick={() => onSearch(q)}>Buscar pelis</button>}>
      <p className="hint">Solo cambia lo que ves tú. Las que te gusten le aparecerán a tu compa entre sus próximas cartas.</p>
      <PeoplePicker value={q.people} onChange={(people) => setQ({ ...q, people })} />
      <FilterForm value={q} onChange={(f) => setQ({ ...q, ...f })} />
    </Sheet>
  );
}

function ShareSheet({ open, code, onClose, onLeave }: { open: boolean; code: string; onClose: () => void; onLeave: () => void }) {
  const url = `${location.origin}/?sala=${code}`;
  const text = `Elige peli conmigo en Filmer. Sala ${code}: ${url}`;
  const [copied, setCopied] = useState(false);
  const share = async () => {
    if (navigator.share) { try { await navigator.share({ title: "Filmer", text: `Elige peli conmigo en Filmer. Sala ${code}`, url }); return; } catch {} }
    try { await navigator.clipboard.writeText(url); setCopied(true); } catch {}
  };
  return (
    <Sheet open={open} onClose={onClose} title={`Sala ${code}`}>
      <div className="share">
        <p className="share-code" aria-label={`Código ${code.split("").join(" ")}`}>{code}</p>
        <p className="hint">Pásale este código o el enlace a tu compa. Cada sala es para dos personas.</p>
        <button className="btn btn-primary wide" onClick={share}>{copied ? "Enlace copiado" : "Compartir enlace"}</button>
        <a className="btn btn-ghost wide" href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer">Enviar por WhatsApp</a>
        <button className="link" onClick={onLeave}>Salir de la sala</button>
      </div>
    </Sheet>
  );
}

function MatchTicket({ movie, partner, onClose, onSee }: { movie: Movie; partner: string; onClose: () => void; onSee: () => void }) {
  useEffect(() => { try { navigator.vibrate?.([30, 40, 60]); } catch {} }, []);
  return (
    <motion.div className="match-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} role="dialog" aria-modal="true" aria-label="Match">
      <motion.div
        className="ticket"
        initial={{ y: 60, rotate: -6, scale: 0.9 }}
        animate={{ y: 0, rotate: -2, scale: 1, transition: { type: "spring", damping: 14, stiffness: 180 } }}
        exit={{ y: 40, opacity: 0 }}
      >
        <div className="ticket-main">
          <p className="ticket-kicker">Entrada para dos</p>
          <h2 className="ticket-title">¡Match!</h2>
          <p className="ticket-sub">A ti y a {partner} os apetece</p>
          <p className="ticket-movie">{movie.title}</p>
        </div>
        <div className="ticket-stub">
          {img(movie.poster, "w342") ? <img src={img(movie.poster, "w342")!} alt="" /> : <span className="poster-blank">{movie.title}</span>}
        </div>
      </motion.div>
      <div className="match-actions">
        <button className="btn btn-primary" onClick={onSee}>Ver matches</button>
        <button className="btn btn-ghost light" onClick={onClose}>Seguir deslizando</button>
      </div>
    </motion.div>
  );
}
