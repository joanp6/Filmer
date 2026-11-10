import { useCallback, useEffect, useRef, useState } from "react";
import type { ClientMsg, Movie, RoomState, ServerMsg } from "../shared/types";
import type { Me } from "./lib";

export type Conn = "connecting" | "open" | "closed";
export interface RoomError { code: "notfound" | "full" | "bad" | "slow"; message: string }

/** Conexión en tiempo real con la sala (WebSocket al Durable Object), con reconexión automática. */
export function useRoom(code: string, me: Me) {
  const [state, setState] = useState<RoomState | null>(null);
  const [conn, setConn] = useState<Conn>("connecting");
  const [error, setError] = useState<RoomError | null>(null);
  const [match, setMatch] = useState<Movie | null>(null);
  const [myId, setMyId] = useState<string | null>(null);
  const myIdRef = useRef<string | null>(null);
  const ws = useRef<WebSocket | null>(null);
  const queue = useRef<string[]>([]);
  const stopped = useRef(false);
  const stateRef = useRef<RoomState | null>(null);
  stateRef.current = state;

  const apply = useCallback((msg: ServerMsg) => {
    if (msg.type === "error") {
      setError({ code: msg.code, message: msg.message });
      if (msg.code !== "slow") stopped.current = true;
      return;
    }
    if (msg.type === "welcome") { myIdRef.current = msg.you; setMyId(msg.you); return; }
    if (msg.type === "match") {
      const m = stateRef.current?.movies[msg.movieId];
      if (m) setMatch(m);
    }
    setState((s) => {
      if (msg.type === "state") return msg.state;
      if (!s) return s;
      switch (msg.type) {
        case "vote": {
          const votes = { ...s.votes, [msg.userId]: { ...(s.votes[msg.userId] || {}), [msg.movieId]: msg.vote } };
          const movies = msg.movie ? { ...s.movies, [msg.movie.id]: msg.movie } : s.movies;
          return { ...s, votes, movies };
        }
        case "unvote": {
          const mine = { ...(s.votes[msg.userId] || {}) };
          delete mine[msg.movieId];
          return { ...s, votes: { ...s.votes, [msg.userId]: mine } };
        }
        case "match":
          return s.matches.some((m) => m.movieId === msg.movieId) ? s : { ...s, matches: [...s.matches, { movieId: msg.movieId, at: msg.at }] };
        case "unmatch":
          return { ...s, matches: s.matches.filter((m) => m.movieId !== msg.movieId) };
        case "members":
          return { ...s, members: msg.members };
        case "deck":
          return { ...s, deck: msg.deck, movies: { ...s.movies, ...msg.movies }, generating: msg.generating, exhausted: msg.exhausted, filters: msg.filters, error: msg.error };
        case "generating":
          return { ...s, generating: msg.generating };
        default:
          return s;
      }
    });
  }, []);

  useEffect(() => {
    stopped.current = false;
    let retry = 0;
    let timer: number | undefined;
    let ping: number | undefined;

    const connect = () => {
      if (stopped.current) return;
      setConn("connecting");
      const proto = location.protocol === "https:" ? "wss" : "ws";
      const sock = new WebSocket(`${proto}://${location.host}/api/room/${code}/ws`);
      ws.current = sock;
      sock.onopen = () => {
        retry = 0;
        setConn("open");
        // Primero nos identificamos; el secreto va dentro del mensaje, nunca en la URL.
        sock.send(JSON.stringify({ type: "hello", secret: me.secret, name: me.name, avatar: me.avatar }));
        for (const m of queue.current.splice(0)) sock.send(m);
        clearInterval(ping);
        ping = window.setInterval(() => sock.readyState === 1 && sock.send(JSON.stringify({ type: "ping" })), 25000);
      };
      sock.onmessage = (e) => { try { apply(JSON.parse(e.data)); } catch {} };
      sock.onclose = () => {
        clearInterval(ping);
        if (ws.current !== sock) return;
        setConn("closed");
        if (stopped.current) return;
        timer = window.setTimeout(connect, Math.min(8000, 500 * 2 ** retry++));
      };
    };
    connect();

    // Al volver a la app (móvil bloqueado), reconectamos al momento.
    const onVis = () => {
      if (document.visibilityState === "visible" && ws.current?.readyState !== WebSocket.OPEN && !stopped.current) {
        clearTimeout(timer);
        retry = 0;
        connect();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stopped.current = true;
      clearTimeout(timer);
      clearInterval(ping);
      document.removeEventListener("visibilitychange", onVis);
      const s = ws.current;
      ws.current = null;
      s?.close();
    };
  }, [code, me.secret, me.name, me.avatar, apply]);

  const send = useCallback((msg: ClientMsg) => {
    const data = JSON.stringify(msg);
    const s = ws.current;
    if (s && s.readyState === WebSocket.OPEN) s.send(data);
    else queue.current.push(data);
  }, []);

  // Votamos de forma optimista para que la carta desaparezca sin esperar a la red.
  const vote = useCallback((movie: Movie, v: "like" | "nope" | "seen") => {
    const me = myIdRef.current;
    if (me) setState((s) => s && {
      ...s,
      votes: { ...s.votes, [me]: { ...(s.votes[me] || {}), [movie.id]: v } },
      movies: s.movies[movie.id] ? s.movies : { ...s.movies, [movie.id]: movie },
    });
    send({ type: "vote", movieId: movie.id, vote: v });
  }, [send]);

  const undo = useCallback((movieId: number) => {
    const me = myIdRef.current;
    if (me) setState((s) => {
      if (!s) return s;
      const mine = { ...(s.votes[me] || {}) };
      delete mine[movieId];
      return { ...s, votes: { ...s.votes, [me]: mine } };
    });
    send({ type: "undo", movieId });
  }, [send]);

  return { state, conn, error, match, myId, clearMatch: () => setMatch(null), send, vote, undo };
}
