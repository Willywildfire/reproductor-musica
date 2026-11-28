from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
import yt_dlp
import httpx
import re

app = FastAPI(title="Offline Music yt-dlp Backend")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health():
    return {"ok": True}


@app.get("/search")
def search(q: str = Query(..., min_length=1)):
    ydl_opts = {
        "quiet": True,
        "extract_flat": True,
        "skip_download": True,
        "noplaylist": True,
    }
    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(f"ytsearch15:{q}", download=False)
            entries = info.get("entries") or []
            results = []
            for e in entries:
                vid = e.get("id")
                if not vid:
                    continue
                results.append(
                    {
                        "source": "youtube",
                        "id": vid,
                        "title": e.get("title") or "Sense títol",
                        "artist": e.get("uploader") or e.get("channel") or "YouTube",
                        "duration": int(e.get("duration") or 0),
                        "thumbnail": f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
                    }
                )
            return {"ok": True, "results": results}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@app.get("/audio")
async def get_audio(id: str = Query(...)):
    if not re.match(r"^[a-zA-Z0-9_-]{11}$", id):
        raise HTTPException(status_code=400, detail="ID de vídeo invàlid")

    ydl_opts = {
        "quiet": True,
        "format": "bestaudio[ext=m4a]/bestaudio/best",
        "noplaylist": True,
    }
    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(f"https://www.youtube.com/watch?v={id}", download=False)
            audio_url = info.get("url")
            ext = info.get("ext", "m4a")
            http_headers = info.get("http_headers") or {}
            if not audio_url:
                raise HTTPException(status_code=502, detail="No s'ha trobat cap àudio")
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc))

    mime = "audio/mp4" if ext == "m4a" else f"audio/{ext}"

    async def stream_generator():
        async with httpx.AsyncClient(follow_redirects=True, timeout=120.0) as client:
            async with client.stream("GET", audio_url, headers=http_headers) as resp:
                resp.raise_for_status()
                async for chunk in resp.aiter_bytes(chunk_size=65536):
                    yield chunk

    return StreamingResponse(stream_generator(), media_type=mime)
