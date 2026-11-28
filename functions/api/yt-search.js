// Cloudflare Pages Function: GET /api/yt-search?q=...
// Cerca directament a YouTube via Innertube (sense dependre de Piped) amb fallback a Invidious.

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Content-Type': 'application/json; charset=utf-8'
};

function parseDurationText(text) {
  if (!text) return 0;
  const parts = text.split(':').map(Number);
  if (parts.some(Number.isNaN)) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

async function searchInnertube(query) {
  const res = await fetch('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36'
    },
    body: JSON.stringify({
      query,
      context: {
        client: {
          clientName: 'WEB',
          clientVersion: '2.20241120.01.00',
          hl: 'ca',
          gl: 'ES'
        }
      }
    })
  });
  if (!res.ok) throw new Error(`Innertube HTTP ${res.status}`);
  const data = await res.json();

  const sections =
    data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];

  const results = [];
  for (const section of sections) {
    const items = section?.itemSectionRenderer?.contents || [];
    for (const item of items) {
      const v = item?.videoRenderer;
      if (!v || !v.videoId) continue;
      const title =
        v.title?.runs?.map((r) => r.text).join('') ||
        v.title?.simpleText ||
        'Sense títol';
      const artist =
        v.ownerText?.runs?.map((r) => r.text).join('') ||
        v.longBylineText?.runs?.map((r) => r.text).join('') ||
        'YouTube';
      const durText = v.lengthText?.simpleText || '';
      const duration = parseDurationText(durText);
      // Saltem directes sense durada
      if (!duration) continue;

      results.push({
        source: 'youtube',
        id: v.videoId,
        title,
        artist,
        duration,
        thumbnail: `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`
      });
      if (results.length >= 15) break;
    }
    if (results.length >= 15) break;
  }
  return results;
}

async function searchInvidiousFallback(query) {
  const instances = [
    'https://inv.nadeko.net',
    'https://invidious.nerdvpn.de',
    'https://yewtu.be'
  ];
  for (const base of instances) {
    try {
      const res = await fetch(`${base}/api/v1/search?q=${encodeURIComponent(query)}&type=video`);
      if (!res.ok) continue;
      const items = await res.json();
      if (!Array.isArray(items)) continue;
      return items
        .filter((i) => i.videoId && i.lengthSeconds > 0)
        .slice(0, 15)
        .map((i) => ({
          source: 'youtube',
          id: i.videoId,
          title: i.title || 'Sense títol',
          artist: i.author || 'YouTube',
          duration: i.lengthSeconds || 0,
          thumbnail: `https://i.ytimg.com/vi/${i.videoId}/hqdefault.jpg`
        }));
    } catch {}
  }
  return [];
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestGet({ request }) {
  const url = new URL(request.url);
  const q = (url.searchParams.get('q') || '').trim();
  if (!q) {
    return new Response(JSON.stringify({ ok: false, error: 'Falta el paràmetre de cerca.' }), {
      status: 400,
      headers: CORS_HEADERS
    });
  }

  try {
    let results = await searchInnertube(q);
    if (!results.length) {
      results = await searchInvidiousFallback(q);
    }
    return new Response(JSON.stringify({ ok: true, results }), {
      status: 200,
      headers: CORS_HEADERS
    });
  } catch (err) {
    const fallback = await searchInvidiousFallback(q);
    if (fallback.length) {
      return new Response(JSON.stringify({ ok: true, results: fallback }), {
        status: 200,
        headers: CORS_HEADERS
      });
    }
    return new Response(JSON.stringify({ ok: false, error: err.message || 'Error cercant a YouTube' }), {
      status: 502,
      headers: CORS_HEADERS
    });
  }
}
