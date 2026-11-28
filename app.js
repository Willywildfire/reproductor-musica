// ===== 1. Registre del Service Worker i persistència d'emmagatzematge =====
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(console.error);
  });
}
if (navigator.storage && navigator.storage.persist) {
  navigator.storage.persist().catch(() => {});
}

// ===== 2. IndexedDB =====
const DB_NAME = 'OfflineMusicDB';
const DB_VERSION = 1;
let db = null;

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const database = e.target.result;
      if (!database.objectStoreNames.contains('tracks')) {
        database.createObjectStore('tracks', { keyPath: 'id', autoIncrement: true });
      }
      if (!database.objectStoreNames.contains('playlists')) {
        database.createObjectStore('playlists', { keyPath: 'id', autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function dbGetAll(storeName) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function dbPut(storeName, item) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).put(item);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function dbDelete(storeName, id) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

// ===== 3. Estat de l'aplicació =====
let tracks = [];
let playlists = [];
let activePlaylistId = 'all';
let searchQuery = '';
let currentTrackId = null;
let currentAudioUrl = null;
let coverUrlCache = new Map();
let isShuffle = false;
let repeatMode = 'off'; // 'off' | 'all' | 'one'
let isSeeking = false;
let editingTrackId = null;

// Elements DOM
const audio = document.getElementById('audio-player');
const fileInput = document.getElementById('file-input');
const searchInput = document.getElementById('search-input');
const playlistBar = document.getElementById('playlist-bar');
const playlistHeader = document.getElementById('playlist-header');
const currentPlaylistTitle = document.getElementById('current-playlist-title');
const deletePlaylistBtn = document.getElementById('delete-playlist-btn');
const newPlaylistBtn = document.getElementById('new-playlist-btn');
const trackListEl = document.getElementById('track-list');
const emptyStateEl = document.getElementById('empty-state');
const statusBanner = document.getElementById('status-banner');

const playerCover = document.getElementById('player-cover');
const playerTitle = document.getElementById('player-title');
const playerArtist = document.getElementById('player-artist');
const playBtn = document.getElementById('play-btn');
const prevBtn = document.getElementById('prev-btn');
const nextBtn = document.getElementById('next-btn');
const shuffleBtn = document.getElementById('shuffle-btn');
const repeatBtn = document.getElementById('repeat-btn');
const seekBar = document.getElementById('seek-bar');
const currentTimeEl = document.getElementById('current-time');
const totalTimeEl = document.getElementById('total-time');

const editModal = document.getElementById('edit-modal');
const editTitleInput = document.getElementById('edit-title');
const editArtistInput = document.getElementById('edit-artist');
const editCancelBtn = document.getElementById('edit-cancel');
const editSaveBtn = document.getElementById('edit-save');

const playlistModal = document.getElementById('playlist-modal');
const playlistModalList = document.getElementById('playlist-modal-list');
const playlistModalClose = document.getElementById('playlist-modal-close');

// ===== 4. Utilitats i lector bàsic d'etiquetes ID3v2 =====
function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function showStatus(msg) {
  statusBanner.textContent = msg;
  statusBanner.classList.remove('hidden');
}

function hideStatus() {
  statusBanner.classList.add('hidden');
}

function getCoverUrl(track) {
  if (!track || !track.coverBlob) return './icon-512.png';
  if (!coverUrlCache.has(track.id)) {
    coverUrlCache.set(track.id, URL.createObjectURL(track.coverBlob));
  }
  return coverUrlCache.get(track.id);
}

function getAudioDuration(file) {
  return new Promise((resolve) => {
    const tempAudio = new Audio();
    const url = URL.createObjectURL(file);
    const timeout = setTimeout(() => {
      URL.revokeObjectURL(url);
      resolve(0);
    }, 4000);

    tempAudio.onloadedmetadata = () => {
      clearTimeout(timeout);
      const dur = Number.isFinite(tempAudio.duration) ? tempAudio.duration : 0;
      URL.revokeObjectURL(url);
      resolve(dur);
    };
    tempAudio.onerror = () => {
      clearTimeout(timeout);
      URL.revokeObjectURL(url);
      resolve(0);
    };
    tempAudio.src = url;
  });
}

async function parseID3v2(file) {
  const result = { title: '', artist: '', coverBlob: null };
  try {
    const headerBuf = await file.slice(0, 10).arrayBuffer();
    const h = new DataView(headerBuf);
    if (h.byteLength < 10) return result;
    const tag = String.fromCharCode(h.getUint8(0), h.getUint8(1), h.getUint8(2));
    if (tag !== 'ID3') return result;

    const version = h.getUint8(3);
    const tagSize =
      ((h.getUint8(6) & 0x7f) << 21) |
      ((h.getUint8(7) & 0x7f) << 14) |
      ((h.getUint8(8) & 0x7f) << 7) |
      (h.getUint8(9) & 0x7f);

    const maxRead = Math.min(tagSize, 2 * 1024 * 1024);
    const bodyBuf = await file.slice(10, 10 + maxRead).arrayBuffer();
    const bytes = new Uint8Array(bodyBuf);
    const view = new DataView(bodyBuf);

    let offset = 0;
    while (offset + 10 < bytes.length) {
      const frameId = String.fromCharCode(
        bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]
      );
      if (!/^[A-Z0-9]{4}$/.test(frameId)) break;

      const size = version === 4
        ? ((bytes[offset + 4] & 0x7f) << 21) |
          ((bytes[offset + 5] & 0x7f) << 14) |
          ((bytes[offset + 6] & 0x7f) << 7) |
          (bytes[offset + 7] & 0x7f)
        : view.getUint32(offset + 4, false);

      offset += 10;
      if (size <= 0 || offset + size > bytes.length) break;

      const frameBytes = bytes.slice(offset, offset + size);
      if (frameId === 'TIT2' || frameId === 'TPE1') {
        const text = decodeID3Text(frameBytes).trim();
        if (frameId === 'TIT2' && text) result.title = text;
        if (frameId === 'TPE1' && text) result.artist = text;
      } else if (frameId === 'APIC' && !result.coverBlob) {
        const encoding = frameBytes[0];
        let idx = 1;
        let mime = '';
        while (idx < frameBytes.length && frameBytes[idx] !== 0) {
          mime += String.fromCharCode(frameBytes[idx++]);
        }
        idx += 2;
        if (encoding === 1 || encoding === 2) {
          while (idx + 1 < frameBytes.length && !(frameBytes[idx] === 0 && frameBytes[idx + 1] === 0)) idx += 2;
          idx += 2;
        } else {
          while (idx < frameBytes.length && frameBytes[idx] !== 0) idx++;
          idx += 1;
        }
        if (idx < frameBytes.length) {
          result.coverBlob = new Blob([frameBytes.slice(idx)], { type: mime || 'image/jpeg' });
        }
      }
      offset += size;
    }
  } catch {
    // Si falla el parseig, fem servir el nom del fitxer
  }
  return result;
}

function decodeID3Text(bytes) {
  if (!bytes.length) return '';
  const enc = bytes[0];
  const payload = bytes.slice(1);
  try {
    if (enc === 0) return new TextDecoder('iso-8859-1').decode(payload).replace(/\0/g, '');
    if (enc === 1) return new TextDecoder('utf-16').decode(payload).replace(/\0/g, '');
    if (enc === 2) return new TextDecoder('utf-16be').decode(payload).replace(/\0/g, '');
    return new TextDecoder('utf-8').decode(payload).replace(/\0/g, '');
  } catch {
    return new TextDecoder().decode(payload).replace(/\0/g, '');
  }
}

function parseFilename(name) {
  const clean = name.replace(/\.[^/.]+$/, '');
  const parts = clean.split(' - ');
  if (parts.length >= 2) {
    return { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() };
  }
  return { artist: 'Artista desconegut', title: clean.trim() };
}

// ===== 5. Importació de fitxers =====
fileInput.addEventListener('change', async (e) => {
  const files = Array.from(e.target.files || []);
  if (!files.length) return;

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    showStatus(`Important ${i + 1} de ${files.length}: ${file.name}...`);
    const id3 = await parseID3v2(file);
    const fallback = parseFilename(file.name);
    const duration = await getAudioDuration(file);

    await dbPut('tracks', {
      title: id3.title || fallback.title,
      artist: id3.artist || fallback.artist,
      duration,
      blob: file,
      coverBlob: id3.coverBlob,
      addedAt: Date.now()
    });
  }

  fileInput.value = '';
  hideStatus();
  await reloadData();
});

// ===== 6. Filtratge i renderitzat =====
function getVisibleTracks() {
  let list = tracks;
  if (activePlaylistId !== 'all') {
    const pl = playlists.find((p) => p.id === activePlaylistId);
    const idSet = new Set(pl ? pl.trackIds : []);
    list = tracks.filter((t) => idSet.has(t.id));
  }
  if (searchQuery) {
    const q = searchQuery.toLowerCase();
    list = list.filter(
      (t) => t.title.toLowerCase().includes(q) || t.artist.toLowerCase().includes(q)
    );
  }
  return list;
}

function renderPlaylists() {
  playlistBar.innerHTML = '';

  const allChip = document.createElement('button');
  allChip.className = `chip ${activePlaylistId === 'all' ? 'active' : ''}`;
  allChip.textContent = `Totes (${tracks.length})`;
  allChip.onclick = () => {
    activePlaylistId = 'all';
    renderAll();
  };
  playlistBar.appendChild(allChip);

  playlists.forEach((pl) => {
    const chip = document.createElement('button');
    chip.className = `chip ${activePlaylistId === pl.id ? 'active' : ''}`;
    chip.textContent = `${pl.name} (${pl.trackIds.length})`;
    chip.onclick = () => {
      activePlaylistId = pl.id;
      renderAll();
    };
    playlistBar.appendChild(chip);
  });

  if (activePlaylistId === 'all') {
    playlistHeader.classList.add('hidden');
  } else {
    const pl = playlists.find((p) => p.id === activePlaylistId);
    if (pl) {
      currentPlaylistTitle.textContent = `Llista: ${pl.name}`;
      playlistHeader.classList.remove('hidden');
    }
  }
}

function renderTracks() {
  const visible = getVisibleTracks();
  trackListEl.innerHTML = '';
  emptyStateEl.classList.toggle('hidden', visible.length > 0);

  visible.forEach((track) => {
    const li = document.createElement('li');
    li.className = `track-item ${track.id === currentTrackId ? 'active' : ''}`;

    const cover = document.createElement('img');
    cover.className = 'cover';
    cover.src = getCoverUrl(track);
    cover.alt = '';

    const info = document.createElement('div');
    info.className = 'track-info';
    const titleEl = document.createElement('div');
    titleEl.className = 'track-title';
    titleEl.textContent = track.title;
    const artistEl = document.createElement('div');
    artistEl.className = 'track-artist';
    artistEl.textContent = track.artist;
    info.append(titleEl, artistEl);

    const dur = document.createElement('span');
    dur.className = 'track-duration';
    dur.textContent = formatTime(track.duration);

    const actions = document.createElement('div');
    actions.className = 'track-actions';

    const plBtn = document.createElement('button');
    plBtn.className = 'mini-btn';
    plBtn.title = 'Afegir a llista';
    plBtn.textContent = '➕';
    plBtn.onclick = (e) => {
      e.stopPropagation();
      openPlaylistModal(track.id);
    };

    const editBtn = document.createElement('button');
    editBtn.className = 'mini-btn';
    editBtn.title = 'Editar';
    editBtn.textContent = '✏️';
    editBtn.onclick = (e) => {
      e.stopPropagation();
      openEditModal(track);
    };

    const delBtn = document.createElement('button');
    delBtn.className = 'mini-btn';
    delBtn.title = 'Eliminar';
    delBtn.textContent = '🗑️';
    delBtn.onclick = async (e) => {
      e.stopPropagation();
      if (!confirm(`Eliminar "${track.title}" del dispositiu?`)) return;
      await deleteTrack(track.id);
    };

    actions.append(plBtn, editBtn, delBtn);
    li.append(cover, info, dur, actions);
    li.onclick = () => playTrackById(track.id);
    trackListEl.appendChild(li);
  });
}

function renderAll() {
  renderPlaylists();
  renderTracks();
}

// ===== 7. Reproducció i Media Session API =====
function playTrackById(id) {
  const track = tracks.find((t) => t.id === id);
  if (!track) return;

  if (currentAudioUrl) {
    URL.revokeObjectURL(currentAudioUrl);
  }
  currentAudioUrl = URL.createObjectURL(track.blob);
  currentTrackId = track.id;

  audio.src = currentAudioUrl;
  audio.play().catch(console.error);

  const coverUrl = getCoverUrl(track);
  playerCover.src = coverUrl;
  playerTitle.textContent = track.title;
  playerArtist.textContent = track.artist;
  playBtn.textContent = '⏸';

  updateMediaSession(track, coverUrl);
  renderTracks();
}

function updateMediaSession(track, coverUrl) {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: track.title,
    artist: track.artist,
    artwork: [{ src: coverUrl, sizes: '512x512', type: 'image/png' }]
  });

  navigator.mediaSession.setActionHandler('play', () => audio.play());
  navigator.mediaSession.setActionHandler('pause', () => audio.pause());
  navigator.mediaSession.setActionHandler('previoustrack', playPrev);
  navigator.mediaSession.setActionHandler('nexttrack', playNext);
  navigator.mediaSession.setActionHandler('seekto', (details) => {
    if (details.seekTime != null && Number.isFinite(audio.duration)) {
      audio.currentTime = details.seekTime;
    }
  });
}

function togglePlay() {
  if (!currentTrackId) {
    const visible = getVisibleTracks();
    if (visible.length) playTrackById(visible[0].id);
    return;
  }
  if (audio.paused) audio.play();
  else audio.pause();
}

function playNext() {
  const queue = getVisibleTracks();
  if (!queue.length) return;

  if (isShuffle && queue.length > 1) {
    let next;
    do {
      next = queue[Math.floor(Math.random() * queue.length)];
    } while (next.id === currentTrackId);
    playTrackById(next.id);
    return;
  }

  const idx = queue.findIndex((t) => t.id === currentTrackId);
  if (idx === -1) {
    playTrackById(queue[0].id);
  } else if (idx + 1 < queue.length) {
    playTrackById(queue[idx + 1].id);
  } else if (repeatMode === 'all') {
    playTrackById(queue[0].id);
  }
}

function playPrev() {
  if (audio.currentTime > 3) {
    audio.currentTime = 0;
    return;
  }
  const queue = getVisibleTracks();
  if (!queue.length) return;
  const idx = queue.findIndex((t) => t.id === currentTrackId);
  const prevIdx = idx <= 0 ? queue.length - 1 : idx - 1;
  playTrackById(queue[prevIdx].id);
}

audio.addEventListener('play', () => {
  playBtn.textContent = '⏸';
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
});

audio.addEventListener('pause', () => {
  playBtn.textContent = '▶';
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
});

audio.addEventListener('ended', () => {
  if (repeatMode === 'one') {
    audio.currentTime = 0;
    audio.play();
  } else {
    playNext();
  }
});

audio.addEventListener('timeupdate', () => {
  if (isSeeking || !Number.isFinite(audio.duration)) return;
  seekBar.max = audio.duration;
  seekBar.value = audio.currentTime;
  currentTimeEl.textContent = formatTime(audio.currentTime);
  totalTimeEl.textContent = formatTime(audio.duration);
});

seekBar.addEventListener('input', () => {
  isSeeking = true;
  currentTimeEl.textContent = formatTime(Number(seekBar.value));
});

seekBar.addEventListener('change', () => {
  audio.currentTime = Number(seekBar.value);
  isSeeking = false;
});

playBtn.addEventListener('click', togglePlay);
nextBtn.addEventListener('click', playNext);
prevBtn.addEventListener('click', playPrev);

shuffleBtn.addEventListener('click', () => {
  isShuffle = !isShuffle;
  shuffleBtn.classList.toggle('active', isShuffle);
});

repeatBtn.addEventListener('click', () => {
  if (repeatMode === 'off') {
    repeatMode = 'all';
    repeatBtn.textContent = '🔁';
    repeatBtn.classList.add('active');
  } else if (repeatMode === 'all') {
    repeatMode = 'one';
    repeatBtn.textContent = '🔂';
    repeatBtn.classList.add('active');
  } else {
    repeatMode = 'off';
    repeatBtn.textContent = '🔁';
    repeatBtn.classList.remove('active');
  }
});

// ===== 8. Gestió d'edició, eliminació i playlists =====
function openEditModal(track) {
  editingTrackId = track.id;
  editTitleInput.value = track.title;
  editArtistInput.value = track.artist;
  editModal.classList.remove('hidden');
}

editCancelBtn.onclick = () => editModal.classList.add('hidden');
editSaveBtn.onclick = async () => {
  const track = tracks.find((t) => t.id === editingTrackId);
  if (!track) return;
  track.title = editTitleInput.value.trim() || track.title;
  track.artist = editArtistInput.value.trim() || 'Artista desconegut';
  await dbPut('tracks', track);
  if (currentTrackId === track.id) {
    playerTitle.textContent = track.title;
    playerArtist.textContent = track.artist;
  }
  editModal.classList.add('hidden');
  await reloadData();
};

async function deleteTrack(id) {
  await dbDelete('tracks', id);
  if (coverUrlCache.has(id)) {
    URL.revokeObjectURL(coverUrlCache.get(id));
    coverUrlCache.delete(id);
  }
  for (const pl of playlists) {
    if (pl.trackIds.includes(id)) {
      pl.trackIds = pl.trackIds.filter((tid) => tid !== id);
      await dbPut('playlists', pl);
    }
  }
  if (currentTrackId === id) {
    audio.pause();
    audio.src = '';
    currentTrackId = null;
    playerTitle.textContent = 'Cap pista seleccionada';
    playerArtist.textContent = '—';
    playerCover.src = './icon.svg';
  }
  await reloadData();
}

newPlaylistBtn.onclick = async () => {
  const name = prompt('Nom de la nova llista de reproducció:');
  if (!name || !name.trim()) return;
  await dbPut('playlists', { name: name.trim(), trackIds: [] });
  await reloadData();
};

deletePlaylistBtn.onclick = async () => {
  if (activePlaylistId === 'all') return;
  if (!confirm('Eliminar aquesta llista? (Les cançons no s’esborraran)')) return;
  await dbDelete('playlists', activePlaylistId);
  activePlaylistId = 'all';
  await reloadData();
};

function openPlaylistModal(trackId) {
  playlistModalList.innerHTML = '';

  if (!playlists.length) {
    const emptyMsg = document.createElement('p');
    emptyMsg.style.color = '#9898ad';
    emptyMsg.style.fontSize = '0.85rem';
    emptyMsg.textContent = 'Primer crea una llista amb el botó "+ Llista".';
    playlistModalList.appendChild(emptyMsg);
  } else {
    playlists.forEach((pl) => {
      const exists = pl.trackIds.includes(trackId);
      const btn = document.createElement('button');
      btn.className = 'playlist-option';
      const nameSpan = document.createElement('span');
      nameSpan.textContent = pl.name;
      const statusSpan = document.createElement('span');
      statusSpan.textContent = exists ? '✓ A la llista' : '+ Afegir';
      btn.append(nameSpan, statusSpan);
      btn.onclick = async () => {
        if (exists) {
          pl.trackIds = pl.trackIds.filter((id) => id !== trackId);
        } else {
          pl.trackIds.push(trackId);
        }
        await dbPut('playlists', pl);
        await reloadData();
        openPlaylistModal(trackId);
      };
      playlistModalList.appendChild(btn);
    });
  }
  playlistModal.classList.remove('hidden');
}

playlistModalClose.onclick = () => playlistModal.classList.add('hidden');

searchInput.addEventListener('input', (e) => {
  searchQuery = e.target.value.trim();
  renderTracks();
});

// ===== 9. Inicialització =====
async function reloadData() {
  tracks = await dbGetAll('tracks');
  playlists = await dbGetAll('playlists');
  renderAll();
}

(async function init() {
  db = await openDB();
  await reloadData();
})();
