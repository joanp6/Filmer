// Tipos compartidos entre el Worker y el frontend.

export interface Movie {
  id: number;
  title: string;
  year: number | null;
  poster: string | null; // ruta TMDB, ej. "/abc.jpg"
  backdrop: string | null;
  rating: number; // vote_average
  votes: number; // vote_count
  genreIds: number[];
  overview: string;
  lang: string;
}

export interface MovieDetail extends Movie {
  runtime: number | null;
  tagline: string;
  genres: string[];
  cast: { name: string; character: string; photo: string | null }[];
  directors: string[];
  trailer: string | null; // clave de YouTube
  providers: { id: number; name: string; logo: string | null }[];
  watchLink: string | null;
  certification: string | null;
}

export interface Filters {
  providers: number[];
  genres: number[];
  excludeGenres: number[];
  runtime: "any" | "short" | "medium" | "long";
  yearFrom: number | null;
  yearTo: number | null;
  minRating: number;
  lang: string | null;
  ages: string[]; // certificaciones ES: A, 7, 12, 16, 18
}

export interface SearchQuery extends Filters {
  people: { id: number; name: string }[];
  page: number;
}

export type Vote = "like" | "nope" | "seen";

export interface Member {
  id: string;
  name: string;
  avatar: string;
  online: boolean;
}

export interface RoomState {
  code: string;
  filters: Filters;
  deck: number[]; // orden común de la sala
  movies: Record<number, Movie>;
  members: Member[];
  votes: Record<string, Record<number, Vote>>; // userId -> movieId -> voto
  matches: { movieId: number; at: number }[];
  generating: boolean;
  exhausted: boolean;
  error?: string | null;
}

// Cliente -> servidor
export type ClientMsg =
  | { type: "hello"; secret: string; name: string; avatar: string }
  | { type: "vote"; movieId: number; vote: Vote }
  | { type: "undo"; movieId: number }
  | { type: "filters"; filters: Filters }
  | { type: "reset" }
  | { type: "more" }
  | { type: "ping" };

// Servidor -> cliente
export type ServerMsg =
  | { type: "welcome"; you: string }
  | { type: "state"; state: RoomState }
  | { type: "vote"; userId: string; movieId: number; vote: Vote; movie?: Movie }
  | { type: "unvote"; userId: string; movieId: number }
  | { type: "reset"; userId: string }
  | { type: "match"; movieId: number; at: number }
  | { type: "unmatch"; movieId: number }
  | { type: "members"; members: Member[] }
  | { type: "deck"; deck: number[]; movies: Record<number, Movie>; generating: boolean; exhausted: boolean; filters: Filters; error?: string | null }
  | { type: "generating"; generating: boolean }
  | { type: "error"; code: "notfound" | "full" | "bad" | "slow"; message: string }
  | { type: "pong" };

export const DEFAULT_FILTERS: Filters = {
  providers: [8], // Netflix
  genres: [],
  excludeGenres: [],
  runtime: "any",
  yearFrom: null,
  yearTo: null,
  minRating: 0,
  lang: null,
  ages: [],
};
