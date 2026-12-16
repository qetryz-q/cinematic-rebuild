const KP_BASE = "https://kinopoiskapiunofficial.tech/api";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/api/ping") {
      return Response.json({ ok: true, hasKey: Boolean(env.KP_API_KEY) });
    }

    if (path.startsWith("/api/")) {
      if (!env.KP_API_KEY) {
        return Response.json({ error: "KP_API_KEY не добавлен в Cloudflare" }, { status: 500 });
      }

      try {
        // 1. Популярные фильмы для главной
        if (path === "/api/home") {
          const type = url.searchParams.get("type") || "TOP_POPULAR_ALL";
          const page = url.searchParams.get("page") || "1";
          const data = await kpFetch(`/v2.2/films/collections?type=${type}&page=${page}`, env.KP_API_KEY);
          return Response.json(data);
        }

        // 2. Поиск по названию
        if (path === "/api/search") {
          const q = url.searchParams.get("q") || "";
          if (!q.trim()) return Response.json({ films: [] });
          const data = await kpFetch(`/v2.1/films/search-by-keyword?keyword=${encodeURIComponent(q)}`, env.KP_API_KEY);
          return Response.json(data);
        }

        // 3. Детали конкретного фильма
        if (path.startsWith("/api/movie/")) {
          const id = path.replace("/api/movie/", "").trim();
          const data = await kpFetch(`/v2.2/films/${id}`, env.KP_API_KEY);
          return Response.json(data);
        }

        return Response.json({ error: "Unknown endpoint" }, { status: 404 });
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
