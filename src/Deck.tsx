import { AnimatePresence, motion, useMotionValue, useTransform, type PanInfo } from "framer-motion";
import { useEffect, useState } from "react";
import type { Movie, MovieDetail } from "../shared/types";
import { api, fmtRuntime, img } from "./lib";

export type Dir = 1 | -1;

interface Props {
  queue: Movie[];
  genreNames: Record<number, string>;
  onVote: (m: Movie, dir: Dir) => void;
  onOpen: (m: Movie) => void;
  onUndo?: () => void;
  canUndo: boolean;
  empty: React.ReactNode;
}

export function Deck({ queue, genreNames, onVote, onOpen, onUndo, canUndo, empty }: Props) {
  const [exitDir, setExitDir] = useState<Dir>(1);
  const top = queue[0];
  const next = queue[1];

  // Precargamos ficha y portada de las siguientes para que todo vaya fluido.
  useEffect(() => {
    for (const m of queue.slice(0, 3)) {
      api.movie(m.id).catch(() => {});
      const u = img(m.poster, "w780");
      if (u) { const i = new Image(); i.src = u; }
    }
  }, [queue.slice(0, 3).map((m) => m.id).join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  const decide = (dir: Dir) => {
    if (!top) return;
    setExitDir(dir);
    onVote(top, dir);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest("input, textarea, select, [role=dialog]")) return;
      if (e.key === "ArrowRight") decide(1);
      else if (e.key === "ArrowLeft") decide(-1);
      else if (e.key === "ArrowUp" && top) onOpen(top);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className="deck-wrap">
      <div className="deck">
        {!top && <div className="deck-empty">{empty}</div>}
        {next && <CardFace key={`b${next.id}`} movie={next} genreNames={genreNames} back />}
        <AnimatePresence custom={exitDir} initial={false}>
          {top && (
            <SwipeCard key={top.id} movie={top} genreNames={genreNames} onDecide={decide} onOpen={() => onOpen(top)} />
          )}
        </AnimatePresence>
      </div>
      <div className="actions">
        <button className="act act-sm" onClick={onUndo} disabled={!canUndo} aria-label="Deshacer el último voto">
          <svg viewBox="0 0 24 24" aria-hidden><path d="M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3" /></svg>
        </button>
        <button className="act act-nope" onClick={() => decide(-1)} disabled={!top} aria-label="No me apetece">
          <svg viewBox="0 0 24 24" aria-hidden><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
        <button className="act act-sm" onClick={() => top && onOpen(top)} disabled={!top} aria-label="Ver ficha">
          <svg viewBox="0 0 24 24" aria-hidden><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7.5v.01" /></svg>
        </button>
        <button className="act act-like" onClick={() => decide(1)} disabled={!top} aria-label="Me apetece">
          <svg viewBox="0 0 24 24" aria-hidden><path d="m5 12.5 4.5 4.5L19 7" /></svg>
        </button>
      </div>
    </div>
  );
}

function SwipeCard({ movie, genreNames, onDecide, onOpen }: { movie: Movie; genreNames: Record<number, string>; onDecide: (d: Dir) => void; onOpen: () => void }) {
  const x = useMotionValue(0);
  const rotate = useTransform(x, [-240, 240], [-14, 14]);
  const like = useTransform(x, [30, 130], [0, 1]);
  const nope = useTransform(x, [-130, -30], [1, 0]);

  const onDragEnd = (_: unknown, info: PanInfo) => {
    const power = info.offset.x + info.velocity.x * 0.2;
    if (power > 120) onDecide(1);
    else if (power < -120) onDecide(-1);
  };

  return (
    <motion.div
      className="card top"
      style={{ x, rotate }}
      drag="x"
      dragSnapToOrigin
      dragElastic={0.9}
      onDragEnd={onDragEnd}
      onTap={(e) => { if (!(e.target as HTMLElement).closest("button")) onOpen(); }}
      initial={{ scale: 0.96, y: 8 }}
      animate={{ scale: 1, y: 0, transition: { duration: 0.18 } }}
      variants={{ exit: (dir: Dir) => ({ x: dir * 520, rotate: dir * 22, opacity: 0, transition: { duration: 0.28, ease: "easeIn" } }) }}
      exit="exit"
      whileDrag={{ cursor: "grabbing" }}
    >
      <CardFace movie={movie} genreNames={genreNames} />
      <motion.div className="stamp stamp-like" style={{ opacity: like }} aria-hidden>
        <svg viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7" /></svg>
      </motion.div>
      <motion.div className="stamp stamp-nope" style={{ opacity: nope }} aria-hidden>
        <svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18" /></svg>
      </motion.div>
    </motion.div>
  );
}

function CardFace({ movie, genreNames, back }: { movie: Movie; genreNames: Record<number, string>; back?: boolean }) {
  const [detail, setDetail] = useState<MovieDetail | null>(null);
  useEffect(() => {
    let live = true;
    api.movie(movie.id).then((d) => live && setDetail(d)).catch(() => {});
    return () => { live = false; };
  }, [movie.id]);
  const poster = img(movie.poster, "w780");
  const genres = movie.genreIds.map((g) => genreNames[g]).filter(Boolean).slice(0, 3);
  const runtime = fmtRuntime(detail?.runtime);

  const inner = (
    <>
      {poster ? <img className="poster" src={poster} alt="" draggable={false} /> : <div className="poster poster-blank">{movie.title}</div>}
      <div className="card-info">
        {detail?.providers.length ? (
          <div className="card-providers">
            {detail.providers.slice(0, 3).map((p) =>
              p.logo ? <img key={p.id} src={img(p.logo, "w92")!} alt={p.name} title={p.name} /> : <span key={p.id}>{p.name}</span>,
            )}
          </div>
        ) : null}
        <h2 className="card-title">{movie.title}</h2>
        <p className="card-meta">
          {movie.year && <span>{movie.year}</span>}
          {runtime && <span>{runtime}</span>}
          <span className="rating">★ {movie.rating.toFixed(1)}</span>
        </p>
        {genres.length > 0 && <p className="card-genres">{genres.join(", ")}</p>}
      </div>
    </>
  );
  return back ? <div className="card back">{inner}</div> : inner;
}
