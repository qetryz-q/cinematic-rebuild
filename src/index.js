const KP_BASE = "https://kinopoiskapiunofficial.tech/api";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/api/ping") {
      return Response.json({ ok: true, hasKey: Boolean(env.KP_API_KEY) });
    }

    if (path.startsWith("/api/")) {
      if (!env.KP_API_KEY) {
        return Response.json({ error: "KP_API_KEY не добавлен" }, { status: 500 });
      }

      // Проверяем кэш Cloudflare перед запросом к КиноПоиску
      const cache = caches.default;
      const cacheKey = new Request(url.toString(), { method: "GET" });
      const cached = await cache.match(cacheKey);
      if (cached) return cached;

      try {
        let data;
        let ttl = 3600; // по умолчанию 1 час

        if (path === "/api/home") {
          const type = url.searchParams.get("type") || "TOP_POPULAR_ALL";
          const page = url.searchParams.get("page") || "1";
          data = await kpFetch(`/v2.2/films/collections?type=${type}&page=${page}`, env.KP_API_KEY);
          ttl = 21600; // 6 часов
        } else if (path === "/api/search") {
          const q = url.searchParams.get("q") || "";
          if (!q.trim()) return Response.json({ films: [] });
          data = await kpFetch(`/v2.1/films/search-by-keyword?keyword=${encodeURIComponent(q)}`, env.KP_API_KEY);
          ttl = 3600; // 1 час
        } else if (path.startsWith("/api/movie/")) {
          const id = path.replace("/api/movie/", "").trim();
          data = await kpFetch(`/v2.2/films/${id}`, env.KP_API_KEY);
          ttl = 604800; // 7 дней
        } else {
          return Response.json({ error: "Unknown endpoint" }, { status: 404 });
        }

        const response = Response.json(data, {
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

async function kpFetch(endpoint, apiKey) {
  const res = await fetch(`${KP_BASE}${endpoint}`, {
    headers: {
      "X-API-KEY": apiKey,
      "Content-Type": "application/json",
    },
  });
  if (!res.ok) throw new Error(`KP API error: ${res.status}`);
  return res.json();
}
