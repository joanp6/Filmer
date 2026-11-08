# Filmer

Un "Tinder" de películas: dos personas entran en una sala con un código, deslizan las mismas portadas del catálogo español de streaming y, cuando a las dos les gusta la misma, hay match.

## Cómo funciona

- **Mazo común por sala**: lotes de 100 pelis ordenadas por nota ponderada (media bayesiana de TMDB) y mezcladas dentro de cada tramo de 10. Al acercarse al final se genera el siguiente lote sin repetir nada ya votado.
- **Filtros de sala** (plataforma, géneros incluidos/excluidos, duración, década, nota mínima, idioma original, edad): se aplican a los dos y regeneran el lote.
- **Búsqueda personal** (actor/director + filtros): solo la ves tú; tus likes le aparecen a tu compa entre sus próximas cartas.
- Lo que tu compa ya ha marcado como ✓ se adelanta en tu cola para que los matches lleguen antes.
- Sin registro: cada móvil tiene un ID anónimo con nombre y avatar. El historial de likes se guarda en el móvil y se puede resetear.

## Stack

- Frontend: Vite + React + TypeScript + Framer Motion (PWA instalable).
- Backend: un Cloudflare Worker que sirve la web y la API; cada sala es un Durable Object con WebSockets (tiempo real).
- Datos: API de TMDB (`watch_region=ES`, solo contenido incluido en la suscripción). Disponibilidad según JustWatch.

## Desarrollo

```bash
npm install
echo 'TMDB_TOKEN=mock' > .dev.vars   # datos falsos; o pon tu Read Access Token de TMDB
npm run build && npx wrangler dev    # http://localhost:8787
```

## Despliegue

Cada push a `main` despliega con GitHub Actions. Secretos necesarios en el repo:
`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `TMDB_TOKEN`.

---

Este producto usa la API de TMDB pero no está avalado ni certificado por TMDB.
