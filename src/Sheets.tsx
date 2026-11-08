import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import type { Filters, Movie, MovieDetail } from "../shared/types";
import { api, fmtRuntime, img, LANGS, type Genre, type Person, type Provider } from "./lib";

export function Sheet({ open, onClose, title, children, footer }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode; footer?: React.ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open, onClose]);
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
          <motion.div
            className="sheet"
            role="dialog"
            aria-modal="true"
            aria-label={title}
            initial={{ y: "100%" }}
            animate={{ y: 0, transition: { type: "spring", damping: 30, stiffness: 320 } }}
            exit={{ y: "100%", transition: { duration: 0.2 } }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sheet-head">
              <h2>{title}</h2>
              <button className="icon-btn" onClick={onClose} aria-label="Cerrar">
                <svg viewBox="0 0 24 24" aria-hidden><path d="M6 6l12 12M18 6 6 18" /></svg>
              </button>
            </div>
            <div className="sheet-body">{children}</div>
            {footer && <div className="sheet-foot">{footer}</div>}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

// ---------- ficha de película ----------

export function DetailSheet({ movie, onClose, onSeen, partnerName, partnerLiked }: { movie: Movie | null; onClose: () => void; onSeen?: (m: Movie) => void; partnerName?: string; partnerLiked?: boolean }) {
  const [d, setD] = useState<MovieDetail | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    setD(null); setErr(false);
    if (!movie) return;
    let live = true;
    api.movie(movie.id).then((x) => live && setD(x)).catch(() => live && setErr(true));
    return () => { live = false; };
  }, [movie?.id]);

  const m = d || movie;
  return (
    <Sheet open={!!movie} onClose={onClose} title={movie?.title || ""}>
      {m && (
        <div className="detail">
          {img(m.backdrop, "w780") && <img className="detail-backdrop" src={img(m.backdrop, "w780")!} alt="" />}
          <h3 className="detail-title">{m.title}</h3>
          {d?.tagline && <p className="detail-tagline">{d.tagline}</p>}
          <p className="detail-meta">
            {m.year && <span>{m.year}</span>}
            {d?.runtime && <span>{fmtRuntime(d.runtime)}</span>}
            {d?.certification && <span className="cert">{d.certification === "A" ? "TP" : `+${d.certification}`}</span>}
            <span className="rating">★ {m.rating.toFixed(1)} <small>({m.votes.toLocaleString("es-ES")} votos)</small></span>
          </p>
          {partnerLiked && partnerName && <p className="detail-hint">A {partnerName} le apetece esta.</p>}
          {d?.genres.length ? <div className="chips static">{d.genres.map((g) => <span key={g} className="chip">{g}</span>)}</div> : null}
          <p className="detail-overview">{m.overview || "Sin sinopsis en español."}</p>

          {d && d.providers.length > 0 && (
            <section>
              <h4>Dónde verla</h4>
              <div className="providers-row">
                {d.providers.map((p) => (
                  <span key={p.id} className="provider">
                    {p.logo && <img src={img(p.logo, "w92")!} alt="" />}
                    {p.name}
                  </span>
                ))}
              </div>
            </section>
          )}
          {d && d.directors.length > 0 && (
            <section>
              <h4>Dirección</h4>
              <p>{d.directors.join(", ")}</p>
            </section>
          )}
          {d && d.cast.length > 0 && (
            <section>
              <h4>Reparto</h4>
              <ul className="cast">
                {d.cast.map((c) => (
                  <li key={c.name + c.character}>
                    {img(c.photo, "w185") ? <img src={img(c.photo, "w185")!} alt="" loading="lazy" /> : <span className="cast-blank">{c.name[0]}</span>}
                    <strong>{c.name}</strong>
                    <span>{c.character}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {err && <p className="muted">No se ha podido cargar la ficha completa. Vuelve a abrirla en un momento.</p>}
          <div className="detail-actions">
            {d?.trailer && <a className="btn btn-ghost" href={`https://www.youtube.com/watch?v=${d.trailer}`} target="_blank" rel="noreferrer">Ver tráiler</a>}
            {onSeen && <button className="btn btn-ghost" onClick={() => { onSeen(m); onClose(); }}>Ya la he visto</button>}
            {d?.watchLink && <a className="btn btn-ghost" href={d.watchLink} target="_blank" rel="noreferrer">Más en TMDB</a>}
          </div>
          <p className="attribution">Disponibilidad en España según JustWatch. Datos e imágenes de TMDB.</p>
        </div>
      )}
    </Sheet>
  );
}

// ---------- formulario de filtros (sala y búsqueda personal) ----------

const RUNTIMES: [Filters["runtime"], string][] = [["any", "Cualquiera"], ["short", "Menos de 90 min"], ["medium", "90–120 min"], ["long", "Más de 2 h"]];
const DECADES = [1970, 1980, 1990, 2000, 2010, 2020];
const AGES: [string, string][] = [["A", "Todos los públicos"], ["7", "+7"], ["12", "+12"], ["16", "+16"], ["18", "+18"]];

export function FilterForm({ value, onChange }: { value: Filters; onChange: (f: Filters) => void }) {
  const [providers, setProviders] = useState<Provider[]>([]);
  const [genres, setGenres] = useState<Genre[]>([]);
  useEffect(() => {
    api.providers().then(setProviders).catch(() => {});
    api.genres().then(setGenres).catch(() => {});
  }, []);
  const set = (patch: Partial<Filters>) => onChange({ ...value, ...patch });
  const toggle = (arr: number[], id: number) => (arr.includes(id) ? arr.filter((x) => x !== id) : [...arr, id]);

  const decade = value.yearFrom && value.yearTo && value.yearTo - value.yearFrom === 9 ? value.yearFrom : null;

  return (
    <div className="filters">
      <fieldset>
        <legend>Plataformas</legend>
        <p className="hint">Si no marcas ninguna, salen todas.</p>
        <div className="chips">
          {providers.map((p) => (
            <button key={p.id} type="button" className="chip" aria-pressed={value.providers.includes(p.id)} onClick={() => set({ providers: toggle(value.providers, p.id) })}>
              {p.logo && <img src={img(p.logo, "w92")!} alt="" />}
              {p.name}
            </button>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend>Géneros</legend>
        <p className="hint">Toca una vez para pedirlo y otra para descartarlo.</p>
        <div className="chips">
          {genres.map((g) => {
            const inc = value.genres.includes(g.id), exc = value.excludeGenres.includes(g.id);
            return (
              <button
                key={g.id}
                type="button"
                className={`chip ${exc ? "chip-exclude" : ""}`}
                aria-pressed={inc || exc}
                aria-label={`${g.name}: ${inc ? "incluido" : exc ? "descartado" : "sin filtro"}`}
                onClick={() =>
                  inc ? set({ genres: toggle(value.genres, g.id), excludeGenres: [...value.excludeGenres, g.id] })
                  : exc ? set({ excludeGenres: toggle(value.excludeGenres, g.id) })
                  : set({ genres: [...value.genres, g.id] })
                }
              >
                {exc && <span aria-hidden>✕ </span>}{g.name}
              </button>
            );
          })}
        </div>
      </fieldset>

      <fieldset>
        <legend>Duración</legend>
        <div className="chips">
          {RUNTIMES.map(([k, label]) => (
            <button key={k} type="button" className="chip" aria-pressed={value.runtime === k} onClick={() => set({ runtime: k })}>{label}</button>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend>Década</legend>
        <div className="chips">
          <button type="button" className="chip" aria-pressed={!value.yearFrom && !value.yearTo} onClick={() => set({ yearFrom: null, yearTo: null })}>Todas</button>
          {DECADES.map((d) => (
            <button key={d} type="button" className="chip" aria-pressed={decade === d} onClick={() => set({ yearFrom: d, yearTo: d + 9 })}>{`${String(d).slice(2)}s`}</button>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend>Nota mínima: {value.minRating ? `★ ${value.minRating}` : "sin mínimo"}</legend>
        <input type="range" min={0} max={8} step={0.5} value={value.minRating} onChange={(e) => set({ minRating: Number(e.target.value) })} aria-label="Nota mínima" />
      </fieldset>

      <fieldset>
        <legend>Idioma original</legend>
        <select value={value.lang || ""} onChange={(e) => set({ lang: e.target.value || null })}>
          <option value="">Cualquiera</option>
          {LANGS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </fieldset>

      <fieldset>
        <legend>Edad recomendada</legend>
        <div className="chips">
          {AGES.map(([k, l]) => (
            <button key={k} type="button" className="chip" aria-pressed={value.ages.includes(k)} onClick={() => set({ ages: value.ages.includes(k) ? value.ages.filter((a) => a !== k) : [...value.ages, k] })}>{l}</button>
          ))}
        </div>
      </fieldset>
    </div>
  );
}

// ---------- búsqueda de actor / director ----------

export function PeoplePicker({ value, onChange }: { value: { id: number; name: string }[]; onChange: (p: { id: number; name: string }[]) => void }) {
  const [q, setQ] = useState("");
  const [res, setRes] = useState<Person[]>([]);
  const t = useRef<number>();
  useEffect(() => {
    clearTimeout(t.current);
    if (q.trim().length < 2) { setRes([]); return; }
    t.current = window.setTimeout(() => api.people(q).then(setRes).catch(() => setRes([])), 250);
  }, [q]);
  return (
    <fieldset>
      <legend>Actor, actriz o director</legend>
      {value.length > 0 && (
        <div className="chips">
          {value.map((p) => (
            <button key={p.id} type="button" className="chip" aria-pressed onClick={() => onChange(value.filter((x) => x.id !== p.id))} aria-label={`Quitar ${p.name}`}>
              {p.name} <span aria-hidden>✕</span>
            </button>
          ))}
        </div>
      )}
      <input className="input" placeholder="Escribe un nombre, ej. Penélope Cruz" value={q} onChange={(e) => setQ(e.target.value)} />
      {res.length > 0 && (
        <ul className="people">
          {res.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => { if (!value.some((v) => v.id === p.id)) onChange([...value, { id: p.id, name: p.name }]); setQ(""); setRes([]); }}>
                {img(p.photo, "w92") ? <img src={img(p.photo, "w92")!} alt="" /> : <span className="cast-blank">{p.name[0]}</span>}
                <span>{p.name}</span>
                <small>{p.dept === "Directing" ? "Dirección" : p.dept === "Acting" ? "Interpretación" : p.dept}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}
