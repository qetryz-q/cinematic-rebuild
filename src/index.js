const TMDB_BASE = "https://api.themoviedb.org/3";
const CACHE_VER = "v8";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/api/rezka-test") {
      const q = url.searchParams.get("q") || "Матрица";
      const mirrors = [
        "https://hdrezka.ag",
        "https://rezka.ag",
        "https://hdrezka.co",
        "https://hdrezka.me",
        "https://rezka-ua.tv"
      ];
      const results = await Promise.all(mirrors.map(async (m) => {
        try {
          const res = await fetch(`${m}/search/?do=search&subaction=search&q=${encodeURIComponent(q)}`, {
            headers: {
              "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36",
              "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8"
            },
            redirect: "follow"
          });
          const text = await res.text();
          const hasResults = text.includes("b-content__inline_item");
          const isBlocked = text.includes("Just a moment") || text.includes("cf-browser-verification");
          return { mirror: m, status: res.status, hasResults, isBlocked, finalUrl: res.url };
        } catch (e) {
          return { mirror: m, error: e.message };
        }
      }));
      return Response.json({ query: q, results });
    }

    if (path === "/api/ping") {
      return Response.json({ ok: true, build: CACHE_VER, engine: "tmdb", hasTmdb: Boolean(env.TMDB_API_KEY) });
    }

    if (path === "/api/img") {
      const p = url.searchParams.get("p");
      if (!p) return new Response("Missing p", { status: 400 });
      const size = url.searchParams.get("s") || "w500";
      const imgRes = await fetch(`https://image.tmdb.org/t/p/${size}${p}`);
      if (!imgRes.ok) return new Response("Not found", { status: 404 });
      return new Response(imgRes.body, {
        headers: {
          "Content-Type": imgRes.headers.get("Content-Type") || "image/jpeg",
          "Cache-Control": "public, max-age=604800",
        },
      });
    }

    // Поиск RU-балансеров (Alloha, Collaps, Kodik и др.) через Cloudflare Worker
    if (path === "/api/players") {
      const tmdb = url.searchParams.get("tmdb") || "";
      const title = url.searchParams.get("title") || "";
      if (!tmdb && !title) return Response.json({ players: [] });

      const cache = caches.default;
      const cacheKey = new Request(`${url.origin}${url.pathname}${url.search}&_cv=${CACHE_VER}`);
      const cached = await cache.match(cacheKey);
      if (cached) return cached;

      let players = [];
      const endpoints = [];
      if (tmdb) endpoints.push(`https://kinobox.tv/api/players?tmdb=${encodeURIComponent(tmdb)}`);
      if (title) endpoints.push(`https://kinobox.tv/api/players?title=${encodeURIComponent(title)}`);

      for (const ep of endpoints) {
        try {
          const res = await fetch(ep, {
            headers: {
              "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36",
              "Referer": "https://kinobox.tv/",
            },
          });
          if (!res.ok) continue;
          const data = await res.json();
          const list = Array.isArray(data) ? data : (data.data || []);
          const valid = list
            .filter(p => p && p.iframeUrl)
            .map(p => ({
              name: p.type || "Плеер",
              url: p.iframeUrl.startsWith("//") ? `https:${p.iframeUrl}` : p.iframeUrl,
            }));
          if (valid.length) {
            players = valid;
            break;
          }
        } catch {}
      }

      const response = Response.json({ players }, {
        headers: { "Cache-Control": "public, max-age=3600" },
      });
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
      return response;
    }

    if (path.startsWith("/api/")) {
      if (!env.TMDB_API_KEY) {
        return Response.json({ error: "TMDB_API_KEY не добавлен" }, { status: 500 });
      }

      const cache = caches.default;
      const cacheKey = new Request(`${url.origin}${url.pathname}${url.search}${url.search ? "&" : "?"}_cv=${CACHE_VER}`);
      const cached = await cache.match(cacheKey);
      if (cached) return cached;

      try {
        let out;
        let ttl = 3600;
        const today = new Date().toISOString().slice(0, 10);

        if (path === "/api/home") {
          const type = url.searchParams.get("type") || "TOP_POPULAR_ALL";
          let endpoint = "/trending/all/week";
          let forcedMedia = null;
          if (type === "TOP_POPULAR_MOVIES") { endpoint = "/movie/popular"; forcedMedia = "movie"; }
          else if (type === "POPULAR_SERIES") { endpoint = "/tv/popular"; forcedMedia = "tv"; }
          else if (type === "TOP_250_MOVIES") { endpoint = "/movie/top_rated"; forcedMedia = "movie"; }

          const data = await tmdbFetch(endpoint, env.TMDB_API_KEY);
          out = {
            items: (data.results || [])
              .filter(i => {
                const date = i.release_date || i.first_air_date || "";
                const title = i.title || i.name || i.original_title || i.original_name;
                return i.media_type !== "person" && i.poster_path && title && (!date || date <= today);
              })
              .map(i => mapItem(i, forcedMedia)),
          };
          ttl = 10800;
        } else if (path === "/api/search") {
          const q = url.searchParams.get("q") || "";
          if (!q.trim()) return Response.json({ films: [] });
          const data = await tmdbFetch(`/search/multi?query=${encodeURIComponent(q)}`, env.TMDB_API_KEY);
          out = {
            films: (data.results || [])
              .filter(i => i.media_type !== "person" && (i.title || i.name || i.original_title || i.original_name))
              .map(i => mapItem(i)),
          };
          ttl = 1800;
        } else if (path.startsWith("/api/movie/")) {
          const rawId = path.replace("/api/movie/", "").trim();
          const [media, id] = rawId.includes("-") ? rawId.split("-") : ["movie", rawId];
          const d = await tmdbFetch(`/${media}/${id}`, env.TMDB_API_KEY);
          out = {
            tmdbId: Number(id),
            mediaType: media,
            nameRu: d.title || d.name || d.original_title || d.original_name,
            posterUrl: d.poster_path ? `/api/img?s=w500&p=${d.poster_path}` : "",
            coverUrl: d.backdrop_path ? `/api/img?s=w780&p=${d.backdrop_path}` : "",
            year: (d.release_date || d.first_air_date || "").slice(0, 4),
            ratingKinopoisk: d.vote_average ? d.vote_average.toFixed(1) : "",
            filmLength: d.runtime || (d.episode_run_time && d.episode_run_time[0]) || "",
            genres: (d.genres || []).map(g => ({ genre: g.name })),
            description: d.overview || "Описание отсутствует.",
          };
          ttl = 86400;
        } else {
          return Response.json({ error: "Unknown endpoint" }, { status: 404 });
        }

        const response = Response.json(out, {
          headers: { "Cache-Control": `public, max-age=${ttl}` },
        });
        ctx.waitUntil(cache.put(cacheKey, response.clone()));
        return response;
      } catch (err) {
        return Response.json({ error: err.message }, { status: 502 });
      }
    }

    return env.ASSETS.fetch(request);
  },
};

function mapItem(i, forcedMedia = null) {
  const media = forcedMedia || i.media_type || "movie";
  const img = i.poster_path || i.backdrop_path || "";
  return {
    id: `${media}-${i.id}`,
    tmdbId: i.id,
    mediaType: media,
    nameRu: i.title || i.name || i.original_title || i.original_name,
    posterUrlPreview: img ? `/api/img?s=w500&p=${img}` : "",
    ratingKinopoisk: i.vote_average ? i.vote_average.toFixed(1) : "",
    year: (i.release_date || i.first_air_date || "").slice(0, 4),
  };
}

async function tmdbFetch(endpoint, apiKey) {
  const sep = endpoint.includes("?") ? "&" : "?";
  const res = await fetch(`${TMDB_BASE}${endpoint}${sep}api_key=${apiKey}&language=ru-RU`);
  if (!res.ok) throw new Error(`TMDB error: ${res.status}`);
  return res.json();
}
