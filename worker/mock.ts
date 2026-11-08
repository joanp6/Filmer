// Datos falsos para desarrollo local sin token de TMDB (TMDB_TOKEN=mock).
const GENRES = [
  { id: 28, name: "Acción" }, { id: 35, name: "Comedia" }, { id: 18, name: "Drama" },
  { id: 27, name: "Terror" }, { id: 878, name: "Ciencia ficción" }, { id: 10749, name: "Romance" },
];

function fake(i: number) {
  return {
    id: 1000 + i,
    title: `Película de prueba ${i}`,
    original_title: `Test movie ${i}`,
    release_date: `${1990 + (i % 35)}-05-01`,
    poster_path: `/mock${i}.jpg`,
    backdrop_path: null,
    vote_average: 5 + ((i * 37) % 50) / 10,
    vote_count: 200 + ((i * 131) % 5000),
    genre_ids: [GENRES[i % GENRES.length].id],
    overview: `Sinopsis de prueba de la película ${i}. Alguien hace algo y pasan cosas.`,
    original_language: i % 3 ? "en" : "es",
  };
}

export function mockTmdb(path: string, q: URLSearchParams): any {
  if (path === "/discover/movie") {
    const page = Number(q.get("page") || 1);
    const total = 240;
    const per = 20;
    const results = Array.from({ length: per }, (_, k) => (page - 1) * per + k).filter((i) => i < total).map(fake);
    return { page, results, total_pages: Math.ceil(total / per), total_results: total };
  }
  if (path.startsWith("/movie/")) {
    const id = Number(path.split("/")[2]);
    const f = fake(id - 1000);
    return {
      ...f,
      runtime: 95 + (id % 40),
      tagline: "Una frase de prueba.",
      genres: GENRES.filter((g) => f.genre_ids.includes(g.id)),
      credits: { cast: [{ name: "Actriz Uno", character: "Protagonista" }, { name: "Actor Dos", character: "Secundario" }], crew: [{ job: "Director", name: "Directora Tres" }] },
      videos: { results: [] },
      "watch/providers": { results: { ES: { link: "https://www.themoviedb.org", flatrate: [{ provider_id: 8, provider_name: "Netflix", logo_path: null }] } } },
      release_dates: { results: [] },
    };
  }
  if (path === "/watch/providers/movie") {
    return { results: [
      { provider_id: 8, provider_name: "Netflix", display_priority: 1 },
      { provider_id: 119, provider_name: "Amazon Prime Video", display_priority: 2 },
      { provider_id: 337, provider_name: "Disney Plus", display_priority: 3 },
    ] };
  }
  if (path === "/genre/movie/list") return { genres: GENRES };
  if (path === "/search/person") return { results: [{ id: 1, name: `Persona ${q.get("query")}`, known_for_department: "Acting" }] };
  return {};
}
