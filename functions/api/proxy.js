// Cloudflare Pages Function: GET /api/proxy?url=...
// Reenvia el flux d'àudio o caràtula amb capçaleres CORS vàlides i suport de Range (per fer seek).

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': 'Range'
    }
  });
}

export async function onRequestGet({ request }) {
  const reqUrl = new URL(request.url);
  const target = reqUrl.searchParams.get('url');

  if (!target || !/^https?:\/\//i.test(target)) {
    return new Response('URL invàlida', { status: 400 });
  }

  try {
    const targetUrl = new URL(target);
    // Bloquegem hosts locals/privats per seguretat
    if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.)/.test(targetUrl.hostname)) {
      return new Response('Host no permès', { status: 403 });
    }

    const upstreamHeaders = new Headers({
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36'
    });
    const range = request.headers.get('Range');
    if (range) upstreamHeaders.set('Range', range);

    const upstream = await fetch(target, {
      method: 'GET',
      headers: upstreamHeaders,
      redirect: 'follow'
    });

    const outHeaders = new Headers();
    outHeaders.set('Access-Control-Allow-Origin', '*');
    outHeaders.set('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Content-Type');

    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
      const val = upstream.headers.get(h);
      if (val) outHeaders.set(h, val);
    }

    return new Response(upstream.body, {
      status: upstream.status,
      headers: outHeaders
    });
  } catch (err) {
    return new Response(`Error de proxy: ${err.message}`, {
      status: 502,
      headers: { 'Access-Control-Allow-Origin': '*' }
    });
  }
}
