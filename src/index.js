const TMDB_BASE = "https://api.themoviedb.org/3";
const REZKA_MIRRORS = ["https://hdrezka-home.tv", "https://rezka-ua.tv", "https://rezka.ag", "https://hdrezka.me"];
const CACHE_VER = "v9";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/api/proxy") {
      const target = url.searchParams.get("url");
      if (!target || !/^https?:\/\//.test(target)) return new Response("Bad url", { status: 400 });
      const headers = new Headers({
        "User-Agent": "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36",
        "Referer": "https://rezka.ag/"
      });
      const range = request.headers.get("Range");
      if (range) headers.set("Range", range);
      const upstream = await fetch(target, { headers, redirect: "follow" });
      const resHeaders = new Headers();
      for (const h of ["content-type", "content-length", "content-range", "accept-ranges"]) {
        const v = upstream.headers.get(h);
        if (v) resHeaders.set(h, v);
      }
      resHeaders.set("Access-Control-Allow-Origin", "*");
      return new Response(upstream.body, { status: upstream.status, headers: resHeaders });
    }

    const path = url.pathname;

    if (path === "/api/ping") {
      return Response.json({ ok: true, build: CACHE_VER, engine: "tmdb+rezka", hasTmdb: Boolean(env.TMDB_API_KEY) });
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

    // 1. Поиск фильма на Rezka и получение списка озвучек
    if (path === "/api/rezka/info") {
      const title = url.searchParams.get("title") || "";
      const year = url.searchParams.get("year") || "";
      if (!title) return Response.json({ error: "No title" }, { status: 400 });

      try {
        const searchRes = await fetch(`${REZKA_MIRRORS[0]}/search/?do=search&subaction=search&q=${encodeURIComponent(title)}`, {
          headers: { "User-Agent": UA, "Accept-Language": "ru-RU,ru;q=0.9" },
        });
        const searchHtml = await searchRes.text();

        // Ищем карточки в выдаче (надёжный разбор по блокам)
        const chunks = searchHtml.split('b-content__inline_item"').slice(1);
        const candidates = [];
        for (const chunk of chunks) {
          const urlMatch = chunk.match(/data-url="([^"]+)"/) || chunk.match(/b-content__inline_item-link[\s\S]*?<a[^>]+href="([^"]+)"/);
          const titleMatch = chunk.match(/b-content__inline_item-link[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/);
          if (urlMatch) {
            const name = titleMatch ? titleMatch[1].replace(/<[^>]+>/g, "").trim() : "";
            const meta = chunk.slice(0, 800).replace(/<[^>]+>/g, " ");
            candidates.push({ url: urlMatch[1], name, meta });
          }
        }

        if (!candidates.length) {
          return Response.json({ found: false, debug: { status: searchRes.status, len: searchHtml.length } });
        }

        // Предпочитаем совпадение по году
        const best = (year && candidates.find(c => c.meta.includes(year))) || candidates[0];
        const relPath = best.url.replace(/^https?:\/\/[^/]+/, "");
        let pageHtml = "", pageUrl = "", activeMirror = REZKA_MIRRORS[0], initMatch = null, trBlock = null, pageStatus = 0;

        for (const mirror of REZKA_MIRRORS) {
          try {
            const tryUrl = `${mirror}${relPath}`;
            const pageRes = await fetch(tryUrl, {
              headers: { "User-Agent": UA, "Accept-Language": "ru-RU,ru;q=0.9" },
            });
            const html = await pageRes.text();
            const im = html.match(/initCDN(?:Movies|Series)Events\(\s*(\d+)\s*,\s*(\d+)/);
            pageHtml = html; pageUrl = tryUrl; activeMirror = mirror; initMatch = im; pageStatus = pageRes.status;
            trBlock = html.match(/<ul id="translators-list"[\s\S]*?<\/ul>/);
            if (im) break;
          } catch {}
        }

        const isSeries = pageHtml.includes("initCDNSeriesEvents");
        const urlIdMatch = pageUrl.match(/\/(\d+)-/);
        const postId = (initMatch && initMatch[1]) || (pageHtml.match(/data-id="(\d+)"/) || [])[1] || (urlIdMatch && urlIdMatch[1]);
        const defaultTid = (initMatch && initMatch[2]) || "110";

        if (!postId) return Response.json({ found: false, debug: { pageUrl, pageLen: pageHtml.length } });

        const translators = [];
        if (trBlock) {
          const liRegex = /<li[^>]*data-translator_id="(\d+)"[^>]*>([\s\S]*?)<\/li>/g;
          let tm;
          while ((tm = liRegex.exec(trBlock[0])) !== null) {
            const name = tm[2].replace(/<[^>]+>/g, "").trim();
            if (name) translators.push({ id: tm[1], name });
          }
        }
        if (!translators.length) {
          translators.push({ id: defaultTid, name: "Основная озвучка" });
        }

        return Response.json({
          found: true, postId, isSeries, translators, pageUrl, mirror: activeMirror,
          debug: {
            pageStatus,
            pageLen: pageHtml.length,
            hasInit: Boolean(initMatch),
            hasTrList: Boolean(trBlock),
            hasGeoBlock: pageHtml.includes("недоступно в вашем регионе") || pageHtml.includes("copyright")
          }
        });
      } catch (err) {
        return Response.json({ found: false, error: err.message });
      }
    }

    // 2. Получение прямых ссылок на видеопоток для выбранной озвучки
    if (path === "/api/rezka/stream") {
      const id = url.searchParams.get("id");
      const tid = url.searchParams.get("tid");
      const isSeries = url.searchParams.get("series") === "1";
      const season = url.searchParams.get("s") || "1";
      const episode = url.searchParams.get("e") || "1";
      if (!id || !tid) return Response.json({ error: "Missing id/tid" }, { status: 400 });

      try {
        const body = isSeries
          ? `id=${id}&translator_id=${tid}&season=${season}&episode=${episode}&action=get_stream`
          : `id=${id}&translator_id=${tid}&action=get_movie`;

        const activeMirror = url.searchParams.get("mirror") || REZKA_MIRRORS[0];
        const res = await fetch(`${activeMirror}/ajax/get_cdn_series/?t=${Date.now()}`, {
          method: "POST",
          headers: {
            "User-Agent": UA,
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
            "X-Requested-With": "XMLHttpRequest",
            "Referer": `${activeMirror}/`,
          },
          body,
        });
        const data = await res.json();
        if (!data.success || !data.url) {
          return Response.json({ ok: false, message: data.message || "Поток не найден" });
        }

        const decoded = decodeRezkaUrl(data.url);
        const streams = parseStreams(decoded);
        const subtitles = parseSubtitles(data.subtitle || "");

        return Response.json({ ok: true, streams, subtitles });
      } catch (err) {
        return Response.json({ ok: false, error: err.message });
      }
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

function decodeRezkaUrl(str) {
  if (!str) return "";
  if (!str.startsWith("#h")) return str;
  let s = str.slice(2);
  const trash = ["@", "#", "!", "^", "$"];
  const codes = [];
  for (const a of trash) {
    for (const b of trash) {
      codes.push(btoa(a + b));
      for (const c of trash) codes.push(btoa(a + b + c));
    }
  }
  s = s.replace(/\/\/_\/\//g, "");
  for (const code of codes) {
    if (s.includes(code)) s = s.split(code).join("");
  }
  try {
    return atob(s);
  } catch {
    return "";
  }
}

function parseStreams(decoded) {
  const streams = [];
  if (!decoded) return streams;
  const parts = decoded.split(",");
  for (const part of parts) {
    const m = part.match(/^\[([^\]]+)\](.+)$/);
    if (!m) continue;
    const quality = m[1].trim();
    const urls = m[2].split(" or ").map(u => u.trim()).filter(Boolean);
    const hls = urls.find(u => u.includes(".m3u8")) || urls[0];
    const mp4 = urls.find(u => u.includes(".mp4")) || "";
    if (hls) streams.push({ quality, hls, mp4 });
  }
  return streams.reverse(); // Сначала высокое качество (1080p)
}

function parseSubtitles(subStr) {
  if (!subStr || typeof subStr !== "string") return [];
  return subStr.split(",").map(part => {
    const m = part.match(/^\[([^\]]+)\](.+)$/);
    return m ? { lang: m[1].trim(), url: m[2].trim() } : null;
  }).filter(Boolean);
}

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
