// Cloudflare Pages Function: GET /api/yt-stream?id=VIDEO_ID
// Prova múltiples clients de YouTube Innertube + Invidious + Piped des del servidor Cloudflare
// i retorna una URL proxejada (/api/proxy) sense cap bloqueig CORS al navegador.

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Content-Type': 'application/json; charset=utf-8'
};

function pickBestAudio(formats) {
  const audios = (formats || []).filter(
    (f) => f && f.url && (f.mimeType || f.type || '').startsWith('audio/')
  );
  if (!audios.length) return null;

  // Preferim audio/mp4 (m4a/AAC) perquè es reprodueix bé a tots els mòbils i navegadors
  const mp4s = audios
    .filter((f) => (f.mimeType || f.type || '').includes('mp4'))
    .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
  if (mp4s.length) return mp4s[0];

  audios.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
  return audios[0];
}

async function tryInnertubeClient(videoId, clientConfig, userAgent) {
  const res = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': userAgent
    },
    body: JSON.stringify({
      videoId,
      context: { client: clientConfig },
      contentCheckOk: true,
      racyCheckOk: true
    })
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const status = data?.playabilityStatus?.status;
  if (status !== 'OK') {
    throw new Error(data?.playabilityStatus?.reason || status || 'No reproduïble');
  }
  const best = pickBestAudio(data?.streamingData?.adaptiveFormats);
  if (!best) throw new Error('Cap pista d’àudio directa trobada');
  return {
    streamUrl: best.url,
    mimeType: (best.mimeType || 'audio/mp4').split(';')[0],
    duration: Number(data?.videoDetails?.lengthSeconds || 0)
  };
}

async function tryInvidious(videoId) {
  const instances = [
    'https://inv.nadeko.net',
    'https://invidious.nerdvpn.de',
    'https://yewtu.be'
  ];
  for (const base of instances) {
    try {
      const res = await fetch(`${base}/api/v1/videos/${videoId}`);
      if (!res.ok) continue;
      const data = await res.json();
      const best = pickBestAudio(data?.adaptiveFormats);
      if (best) {
        return {
          streamUrl: best.url,
          mimeType: (best.type || 'audio/mp4').split(';')[0],
          duration: Number(data?.lengthSeconds || 0),
          provider: base
        };
      }
    } catch {}
  }
  throw new Error('Cap instància Invidious disponible');
}

async function tryPiped(videoId) {
  const instances = [
    'https://api.piped.private.coffee',
    'https://pipedapi.kavin.rocks',
    'https://pipedapi.adminforge.de'
  ];
  for (const base of instances) {
    try {
      const res = await fetch(`${base}/streams/${videoId}`);
      if (!res.ok) continue;
      const data = await res.json();
      const streams = (data.audioStreams || []).filter((s) => s.url);
      if (!streams.length) continue;
      const m4a = streams
        .filter((s) => (s.mimeType || '').includes('mp4'))
        .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
      const best = m4a[0] || streams.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
      return {
        streamUrl: best.url,
        mimeType: (best.mimeType || 'audio/mp4').split(';')[0],
        duration: Number(data.duration || 0),
        provider: base
      };
    } catch {}
  }
  throw new Error('Cap instància Piped disponible');
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestGet({ request }) {
  const url = new URL(request.url);
  const videoId = (url.searchParams.get('id') || '').trim();

  if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
    return new Response(JSON.stringify({ ok: false, error: 'ID de vídeo invàlid.' }), {
      status: 400,
      headers: CORS_HEADERS
    });
  }

  const errors = [];

  const clients = [
    {
      name: 'ANDROID_VR',
      ua: 'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
      cfg: {
        clientName: 'ANDROID_VR',
        clientVersion: '1.60.19',
        deviceMake: 'Oculus',
        deviceModel: 'Quest 3',
        androidSdkVersion: 32,
        hl: 'ca',
        gl: 'ES'
      }
    },
    {
      name: 'IOS',
      ua: 'com.google.ios.youtube/19.45.4 (iPhone16,2; U; CPU iOS 18_1_0 like Mac OS X;)',
      cfg: {
        clientName: 'IOS',
        clientVersion: '19.45.4',
        deviceMake: 'Apple',
        deviceModel: 'iPhone16,2',
        hl: 'ca',
        gl: 'ES'
      }
    },
    {
      name: 'TV_EMBEDDED',
      ua: 'Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version',
      cfg: {
        clientName: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER',
        clientVersion: '2.0',
        hl: 'ca',
        gl: 'ES'
      }
    }
  ];

  for (const c of clients) {
    try {
      const info = await tryInnertubeClient(videoId, c.cfg, c.ua);
      // Verifiquem que el stream sigui realment accessible abans de retornar-lo
      const testHead = await fetch(info.streamUrl, {
        method: 'GET',
        headers: { Range: 'bytes=0-1023', 'User-Agent': c.ua }
      });
      if (testHead.ok || testHead.status === 206) {
        return new Response(
          JSON.stringify({
            ok: true,
            provider: c.name,
            mimeType: info.mimeType,
            duration: info.duration,
            proxiedUrl: `/api/proxy?url=${encodeURIComponent(info.streamUrl)}`
          }),
          { status: 200, headers: CORS_HEADERS }
        );
      }
      errors.push(`${c.name}: stream HTTP ${testHead.status}`);
    } catch (err) {
      errors.push(`${c.name}: ${err.message}`);
    }
  }

  for (const fn of [
    ['Invidious', tryInvidious],
    ['Piped', tryPiped]
  ]) {
    try {
      const info = await fn[1](videoId);
      return new Response(
        JSON.stringify({
          ok: true,
          provider: info.provider || fn[0],
          mimeType: info.mimeType,
          duration: info.duration,
          proxiedUrl: `/api/proxy?url=${encodeURIComponent(info.streamUrl)}`
        }),
        { status: 200, headers: CORS_HEADERS }
      );
    } catch (err) {
      errors.push(`${fn[0]}: ${err.message}`);
    }
  }

  return new Response(
    JSON.stringify({
      ok: false,
      error:
        'YouTube ha bloquejat la IP pública de Cloudflare per baixar aquest àudio. Configura el teu servidor yt-dlp (carpeta backend-ytdlp del ZIP) a Ajustos o fes servir Audius.',
      details: errors
    }),
    { status: 502, headers: CORS_HEADERS }
  );
}
