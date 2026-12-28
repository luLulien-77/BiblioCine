
import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";

/* ============================================================
   BiblioCiné - Gestionnaire personnel de films
   React + TMDB + localStorage + PWA-ready
   ============================================================ */

/* ---------------- CONSTANTES ---------------- */
const LS_KEY = "bibliocine.data.v1";
const DATA_VERSION = 1;
const TMDB_API = "https://api.themoviedb.org/3";
const TMDB_IMG = "https://image.tmdb.org/t/p/";
const REFRESH_MS = 24 * 60 * 60 * 1000; // 24 h

const DEFAULT_PLATFORMS = [
  { id: 8, name: "Netflix", color: "#e50914", active: true },
  { id: 119, name: "Prime Video", color: "#00a8e1", active: false },
  { id: 337, name: "Disney+", color: "#113ccf", active: false },
  { id: 444, name: "Canal+", color: "#14142b", active: false },
  { id: 1899, name: "Max", color: "#3b1ee0", active: false },
  { id: 350, name: "Apple TV+", color: "#2b2b2b", active: false },
  { id: 531, name: "Paramount+", color: "#0064ff", active: false },
];

const GENRES = [
  [28, "Action"], [12, "Aventure"], [16, "Animation"], [35, "Comédie"],
  [80, "Policier"], [99, "Documentaire"], [18, "Drame"], [10751, "Familial"],
  [14, "Fantastique"], [36, "Histoire"], [27, "Horreur"], [10402, "Musique"],
  [9648, "Mystère"], [10749, "Romance"], [878, "Science-fiction"],
  [53, "Thriller"], [10752, "Guerre"], [37, "Western"],
];
const GENRE_NAME = Object.fromEntries(GENRES);

const STATUS = {
  included: { label: "Inclus (abonnement)", cls: "bg-emerald-900/50 text-emerald-300 border border-emerald-600/40" },
  elsewhere: { label: "Sur un autre abonnement", cls: "bg-sky-900/50 text-sky-300 border border-sky-600/40" },
  rentbuy: { label: "Location / Achat", cls: "bg-amber-900/40 text-amber-300 border border-amber-600/40" },
  none: { label: "Indisponible", cls: "bg-zinc-800 text-zinc-400 border border-zinc-700" },
  unchecked: { label: "Non vérifié", cls: "bg-zinc-800/60 text-zinc-500 border border-zinc-800" },
};

const GOLD = "#d4af37";

/* ---------------- UTILITAIRES ---------------- */
const clone = (o) => JSON.parse(JSON.stringify(o));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const fmtRuntime = (m) => (!m ? "?" : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`);
const fmtDate = (iso) => { try { return new Date(iso).toLocaleDateString("fr-FR"); } catch (e) { return "?"; } };
const fmtDateTime = (iso) => { try { return new Date(iso).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }); } catch (e) { return "?"; } };
const yearOf = (m) => (m.release_date ? m.release_date.slice(0, 4) : "?");
const norm = (s) => (s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const esc = (s) => (s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function lastRating(h) {
  const v = (h.viewings || []).filter((x) => x.rating != null);
  return v.length ? v[v.length - 1].rating : null;
}
function personalAvg(data) {
  const rs = data.history.map(lastRating).filter((r) => r != null);
  return rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : null;
}

/* ---------------- STOCKAGE LOCAL (versionné) ---------------- */
const DEFAULT_DATA = () => ({
  version: DATA_VERSION,
  apiKey: "",
  platforms: clone(DEFAULT_PLATFORMS),
  wishlist: [],   // [{id, title, ...movie, priority, addedAt, avail:{providers, checked, lastChecked}}]
  history: [],    // [{id, data:{...movie}, viewings:[{date,rating,comment,at}], favorite}]
  rankManual: [], // [tmdbId...] ordre manuel
  unknownImport: [], // [{raw, title, year}]
  importRaw: null,   // sauvegarde de la liste d'origine pendant l'import
  prefs: {},
});

function loadData() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return DEFAULT_DATA();
    const d = JSON.parse(raw);
    return { ...DEFAULT_DATA(), ...d, version: DATA_VERSION };
  } catch (e) {
    console.error("Erreur de chargement localStorage", e);
    return DEFAULT_DATA();
  }
}
function saveData(d) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(d)); }
  catch (e) { console.error("Erreur de sauvegarde localStorage", e); }
}

/* ---------------- FILE DE REQUÊTES TMDB (limitation) ---------------- */
let _active = 0;
const _queue = [];
function schedule(fn) {
  return new Promise((res, rej) => { _queue.push({ fn, res, rej }); _pump(); });
}
function _pump() {
  while (_active < 4 && _queue.length) {
    const { fn, res, rej } = _queue.shift();
    _active++;
    fn().then(res, rej).finally(() => { _active--; _pump(); });
  }
}

/* ---------------- SERVICE TMDB ---------------- */
const _memCache = new Map(); // clé -> {t, data}
function cacheGet(key, ttl) {
  const e = _memCache.get(key);
  if (e && Date.now() - e.t < ttl) return e.data;
  return null;
}
function cacheSet(key, data) { _memCache.set(key, { t: Date.now(), data }); }

async function tmdb(path, params = {}, apiKey) {
  if (!apiKey) throw new Error("Clé API TMDB manquante");
  const qs = new URLSearchParams({ language: "fr-FR", ...params, api_key: apiKey });
  const url = `${TMDB_API}${path}?${qs.toString()}`;
  const r = await fetch(url);
  if (r.status === 401) throw new Error("Clé API TMDB invalide (code 401)");
  if (r.status === 404) throw new Error("Ressource TMDB introuvable (404)");
  if (!r.ok) throw new Error(`Erreur TMDB (${r.status})`);
  return r.json();
}
// requêtes de liste avec cache mémoire 5 min
async function tmdbList(path, params, apiKey) {
  const key = path + JSON.stringify(params);
  const c = cacheGet(key, 5 * 60 * 1000);
  if (c) return c;
  const data = await schedule(() => tmdb(path, params, apiKey));
  cacheSet(key, data);
  return data;
}

async function fetchProviders(movieId, apiKey) {
  const key = `prov:${movieId}`;
  const c = cacheGet(key, 6 * 60 * 60 * 1000);
  if (c) return c;
  const d = await schedule(() => tmdb(`/movie/${movieId}/watch/providers`, {}, apiKey));
  const fr = (d.results && d.results.FR) || {};
  const out = {
    flatrate: (fr.flatrate || []).map((p) => ({ provider_id: p.provider_id, provider_name: p.provider_name })),
    rent: (fr.rent || []).map((p) => ({ provider_id: p.provider_id, provider_name: p.provider_name })),
    buy: (fr.buy || []).map((p) => ({ provider_id: p.provider_id, provider_name: p.provider_name })),
  };
  cacheSet(key, out);
  return out;
}

async function fetchDetails(movieId, apiKey) {
  const d = await schedule(() => tmdb(
    `/movie/${movieId}`,
    { append_to_response: "credits,videos,watch/providers" },
    apiKey
  ));
  return d;
}

function normalizeMovie(m) {
  const dirs = ((m.credits && m.credits.crew) || []).filter((c) => c.job === "Director").map((c) => c.name);
  const cast = ((m.credits && m.credits.cast) || []).slice(0, 5).map((c) => c.name);
  const vid = ((m.videos && m.videos.results) || []).find((v) => v.site === "YouTube" && (v.type === "Trailer" || v.type === "Teaser"));
  const fr = (m["watch/providers"] && m["watch/providers"].results && m["watch/providers"].results.FR) || {};
  return {
    id: m.id,
    title: m.title || m.original_title,
    original_title: m.original_title,
    poster_path: m.poster_path || null,
    overview: m.overview || "",
    release_date: m.release_date || null,
    year: m.release_date ? m.release_date.slice(0, 4) : null,
    runtime: m.runtime || null,
    genres: (m.genres || []).map((g) => ({ id: g.id, name: g.name })),
    vote_average: m.vote_average || 0,
    vote_count: m.vote_count || 0,
    director: dirs.join(", "),
    cast,
    trailerKey: vid ? vid.key : null,
    providers: {
      flatrate: (fr.flatrate || []).map((p) => ({ provider_id: p.provider_id, provider_name: p.provider_name })),
      rent: (fr.rent || []).map((p) => ({ provider_id: p.provider_id, provider_name: p.provider_name })),
      buy: (fr.buy || []).map((p) => ({ provider_id: p.provider_id, provider_name: p.provider_name })),
    },
  };
}

/* ---------------- LOGIQUE DISPONIBILITÉS ---------------- */
function activeIds(data) { return data.platforms.filter((p) => p.active).map((p) => p.id); }

function itemStatus(item, myIds) {
  const av = item.avail;
  if (!av || !av.checked) return "unchecked";
  const pr = av.providers || {};
  const mine = (pr.flatrate || []).filter((p) => myIds.includes(p.provider_id));
  if (mine.length) return "included";
  if ((pr.flatrate || []).length) return "elsewhere";
  if ((pr.rent || []).length || (pr.buy || []).length) return "rentbuy";
  return "none";
}
function platformsFor(item, kind) {
  const av = item.avail;
  if (!av || !av.checked) return [];
  return (av.providers && av.providers[kind]) || [];
}

// Actualisation en arrière-plan des disponibilités > 24 h
async function refreshAvailabilities(data, setData, apiKey, force = false, onProgress) {
  const now = Date.now();
  const targets = data.wishlist.filter(
    (it) => force || !it.avail || !it.avail.checked || !it.avail.lastChecked || now - it.avail.lastChecked > REFRESH_MS
  );
  let done = 0;
  for (const it of targets) {
    try {
      const providers = await fetchProviders(it.id, apiKey);
      setData((d) => ({
        ...d,
        wishlist: d.wishlist.map((w) =>
          w.id === it.id ? { ...w, avail: { providers, checked: true, lastChecked: Date.now() } } : w
        ),
      }));
    } catch (e) { /* on ignore et on continue : l'item reste "Non vérifié" */ }
    done++;
    if (onProgress) onProgress(done, targets.length);
  }
  return targets.length;
}

/* ---------------- PRÉFÉRENCES & SCORE ---------------- */
function computePrefs(data) {
  const gCount = {};
  data.history.forEach((h) => {
    const r = lastRating(h);
    if ((r != null && r >= 7) || h.favorite) {
      ((h.data && h.data.genres) || []).forEach((g) => {
        gCount[g.id] = (gCount[g.id] || 0) + (h.favorite ? 2 : 1) + (r || 0) / 10;
      });
    }
  });
  const favGenres = Object.entries(gCount).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id]) => Number(id));
  return { favGenres, favNames: favGenres.map((id) => GENRE_NAME[id]).filter(Boolean) };
}
function itemScore(item, prefs) {
  let s = 0;
  const gids = (item.genres || []).map((g) => g.id);
  s += gids.filter((g) => prefs.favGenres.includes(g)).length * 2;
  s += ((item.priority || 3) - 3) * 1.5;
  s += (item.vote_average || 0) / 2;
  if (item.avail && item.avail.checked) s += 1;
  return s;
}

/* ---------------- OPÉRATIONS MÉTIER (liste / historique) ---------------- */
function addToList(data, movie) {
  if (data.wishlist.some((w) => w.id === movie.id) || data.history.some((h) => h.id === movie.id)) {
    return { data, added: false, dup: true };
  }
  const providers = movie.providers || null;
  const item = {
    ...movie,
    priority: 3,
    addedAt: new Date().toISOString(),
    avail: providers ? { providers, checked: true, lastChecked: Date.now() } : null,
  };
  return { data: { ...data, wishlist: [item, ...data.wishlist] }, added: true, dup: false };
}
function removeFromList(data, id) {
  return { ...data, wishlist: data.wishlist.filter((w) => w.id !== id) };
}
function markWatched(data, item, viewing) {
  const history = [...data.history];
  const ex = history.find((h) => h.id === item.id);
  if (ex) {
    ex.data = { ...ex.data, ...item };
    ex.viewings = [...(ex.viewings || []), viewing];
  } else {
    history.unshift({
      id: item.id,
      data: { ...item },
      viewings: [viewing],
      favorite: false,
      addedAt: new Date().toISOString(),
      avail: item.avail || null,
    });
  }
  return {
    ...data,
    wishlist: data.wishlist.filter((w) => w.id !== item.id),
    history,
    rankManual: (data.rankManual || []).filter((id) => id !== item.id),
  };
}
function rewatch(data, id) {
  const h = data.history.find((x) => x.id === id);
  if (!h || data.wishlist.some((w) => w.id === id)) return data;
  return {
    ...data,
    wishlist: [{ ...h.data, priority: 3, addedAt: new Date().toISOString(), avail: h.avail || null }, ...data.wishlist],
  };
}
function deleteHistory(data, id) {
  return { ...data, history: data.history.filter((h) => h.id !== id), rankManual: (data.rankManual || []).filter((x) => x !== id) };
}

/* ---------------- COMPOSANTS UI DE BASE ---------------- */
function Btn({ children, onClick, variant = "ghost", className = "", disabled, title }) {
  const base = "inline-flex items-center justify-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors duration-150 disabled:opacity-40 disabled:cursor-not-allowed";
  const styles = {
    gold: "bg-amber-500 text-black hover:bg-amber-400",
    outline: "border border-zinc-700 text-zinc-200 hover:border-amber-500 hover:text-amber-300",
    ghost: "text-zinc-300 hover:text-amber-300 hover:bg-zinc-800/70",
    danger: "text-red-400 hover:bg-red-900/30 border border-red-900/50",
  };
  return (
    <button title={title} disabled={disabled} onClick={onClick} className={`${base} ${styles[variant]} ${className}`}>
      {children}
    </button>
  );
}
function Badge({ children, className = "" }) {
  return <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] leading-4 ${className}`}>{children}</span>;
}
function Spinner({ label }) {
  return (
    <div className="flex items-center justify-center gap-3 py-10 text-zinc-400">
      <span className="inline-block h-5 w-5 animate-spin rounded-full border-2 border-zinc-600 border-t-amber-400" />
      {label && <span className="text-sm">{label}</span>}
    </div>
  );
}
function EmptyState({ icon = "🎬", title, sub }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/40 py-14 text-center">
      <div className="text-4xl">{icon}</div>
      <div className="font-medium text-zinc-300">{title}</div>
      {sub && <div className="max-w-sm text-sm text-zinc-500">{sub}</div>}
    </div>
  );
}
function Poster({ path, name, className = "" }) {
  if (!path) {
    return (
      <div className={`flex items-center justify-center bg-gradient-to-br from-zinc-800 to-zinc-900 text-center text-xs text-zinc-500 ${className}`}>
        <span className="px-2">Pas d'affiche<br />{name}</span>
      </div>
    );
  }
  return (
    <img
      src={`${TMDB_IMG}w500${path}`}
      alt={name}
      loading="lazy"
      className={`bg-zinc-900 object-cover ${className}`}
      onError={(e) => { e.currentTarget.style.visibility = "hidden"; }}
    />
  );
}
function Stars10({ value, onChange }) {
  return (
    <div className="flex flex-wrap gap-1">
      {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
        <button
          key={n}
          onClick={() => onChange(n)}
          className={`h-7 w-7 rounded-md text-xs font-semibold transition-colors ${
            value && n <= value ? "bg-amber-500 text-black" : "bg-zinc-800 text-zinc-400 hover:bg-zinc-700"
          }`}
        >{n}</button>
      ))}
    </div>
  );
}
function PrioritySelect({ value, onChange }) {
  const labels = { 1: "Basse", 2: "Moyenne−", 3: "Normale", 4: "Moyenne+", 5: "Haute" };
  return (
    <select
      value={value || 3}
      onChange={(e) => onChange(Number(e.target.value))}
      onClick={(e) => e.stopPropagation()}
      className="rounded-md border border-zinc-700 bg-zinc-900 px-1.5 py-1 text-xs text-zinc-200 outline-none focus:border-amber-500"
    >
      {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{`Priorité ${n} · ${labels[n]}`}</option>)}
    </select>
  );
}
function PlatformDot({ p, size = "h-6 w-6", title }) {
  return (
    <span
      title={title || p.name}
      className={`inline-flex ${size} shrink-0 items-center justify-center rounded-full text-[9px] font-bold text-white ring-1 ring-white/10`}
      style={{ backgroundColor: p.color || "#52525b" }}
    >
      {p.name.slice(0, 2).toUpperCase()}
    </span>
  );
}
function Modal({ open, onClose, children, wide }) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/80 p-3 backdrop-blur-sm sm:p-6"
      style={{
        paddingTop: "calc(0.75rem + env(safe-area-inset-top))",
        paddingLeft: "calc(0.75rem + env(safe-area-inset-left))",
        paddingRight: "calc(0.75rem + env(safe-area-inset-right))",
        paddingBottom: "calc(0.75rem + env(safe-area-inset-bottom))",
      }}
      onClick={onClose}
    >
      <div
        className={`w-full ${wide ? "max-w-4xl" : "max-w-2xl"} rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl`}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}
function SectionTitle({ children, right }) {
  return (
    <div className="mb-3 flex items-center justify-between gap-3">
      <h2 className="text-lg font-semibold tracking-tight text-zinc-100">{children}</h2>
      {right}
    </div>
  );
}
function StatCard({ label, value, accent }) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
      <div className="text-2xl font-bold" style={{ color: accent || GOLD }}>{value}</div>
      <div className="mt-0.5 text-xs text-zinc-500">{label}</div>
    </div>
  );
}
function ProviderList({ providers, kind, myIds }) {
  if (!providers || !providers.length) return <span className="text-xs text-zinc-600">—</span>;
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {providers.map((p) => {
        const mine = myIds.includes(p.provider_id);
        return (
          <Badge key={p.provider_id} className={mine
            ? "bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/40"
            : "bg-zinc-800/80 text-zinc-400 ring-1 ring-zinc-700"}>
            {mine ? "★ " : ""}{p.provider_name}
          </Badge>
        );
      })}
    </span>
  );
}
function Toast({ toasts }) {
  return (
    <div className="pointer-events-none fixed bottom-4 left-1/2 z-[60] flex -translate-x-1/2 flex-col items-center gap-2">
      {toasts.map((t) => (
        <div key={t.id} className="rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2 text-sm text-zinc-100 shadow-xl">
          {t.msg}
        </div>
      ))}
    </div>
  );
}

/* ============================================================
   FICHE DÉTAILLÉE FILM (modale)
   ============================================================ */
function MovieDetail({ movie, data, setData, toast, onClose, apiKey }) {
  const [full, setFull] = useState(null);
  const [err, setErr] = useState(null);
  const [rate, setRate] = useState(7);
  const [comment, setComment] = useState("");
  const [showRate, setShowRate] = useState(false);

  const inList = data.wishlist.some((w) => w.id === movie.id);
  const inHist = data.history.some((h) => h.id === movie.id);
  const myIds = activeIds(data);

  useEffect(() => {
    let alive = true;
    setFull(null); setErr(null);
    fetchDetails(movie.id, apiKey)
      .then((d) => { if (alive) setFull(normalizeMovie(d)); })
      .catch((e) => { if (alive) setErr(e.message); });
    return () => { alive = false; };
  }, [movie.id]);

  const m = full || movie;
  const prov = full ? full.providers : (movie.avail && movie.avail.providers) || movie.providers;

  const doAdd = () => {
    const src = full || movie;
    const { added, dup } = addToList(data, src);
    if (added) setData(addToList(data, src).data);
    toast(dup ? "Déjà dans votre liste ou votre historique" : "Ajouté à Ma liste");
  };
  const doWatch = () => {
    const src = full || movie;
    setData(markWatched(data, src, {
      date: new Date().toISOString().slice(0, 10),
      rating: rate,
      comment: comment.trim(),
      at: new Date().toISOString(),
    }));
    toast("Marqué comme vu ✓");
    onClose();
  };

  return (
    <Modal open onClose={onClose} wide>
      <div className="relative">
        <button onClick={onClose} className="absolute right-3 top-3 z-10 rounded-full bg-black/60 px-2.5 py-1 text-sm text-zinc-300 hover:text-white">✕</button>
        <div className="flex flex-col gap-5 p-5 sm:flex-row">
          <Poster path={m.poster_path} name={m.title} className="h-72 w-48 shrink-0 self-center rounded-xl shadow-lg sm:self-start" />
          <div className="min-w-0 flex-1">
            <h2 className="text-xl font-bold text-white">{m.title}</h2>
            {m.original_title && m.original_title !== m.title && (
              <div className="text-sm text-zinc-500">{m.original_title}</div>
            )}
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-zinc-400">
              <span>{m.year || "?"}</span>
              <span>·</span><span>{fmtRuntime(m.runtime)}</span>
              <span>·</span>
              <span className="font-semibold" style={{ color: GOLD }}>★ {m.vote_average ? m.vote_average.toFixed(1) : "?"}</span>
              <span className="text-xs text-zinc-600">({m.vote_count || 0} votes TMDB)</span>
            </div>
            {m.genres && m.genres.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {m.genres.map((g) => <Badge key={g.id} className="bg-zinc-800/80 text-zinc-300">{g.name}</Badge>)}
              </div>
            )}
            {m.director && <div className="mt-3 text-sm text-zinc-400"><span className="text-zinc-500">Réalisation :</span> {m.director}</div>}
            {m.cast && m.cast.length > 0 && <div className="text-sm text-zinc-400"><span className="text-zinc-500">Avec :</span> {m.cast.join(", ")}</div>}
            <p className="mt-3 text-sm leading-relaxed text-zinc-300">
              {m.overview || (full ? "Pas de synopsis disponible." : "Chargement du synopsis…")}
            </p>
            {err && <div className="mt-3 rounded-lg border border-red-900/50 bg-red-950/40 p-3 text-sm text-red-300">{err}</div>}

            {/* Bande-annonce */}
            {m.trailerKey && (
              <div className="mt-4 overflow-hidden rounded-xl border border-zinc-800">
                <iframe
                  title="Bande-annonce"
                  width="100%" height="220"
                  src={`https://www.youtube.com/embed/${m.trailerKey}`}
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  allowFullScreen
                />
              </div>
            )}

            {/* Disponibilités complètes */}
            <div className="mt-4 space-y-2">
              {prov && (prov.flatrate || prov.rent || prov.buy) ? (
                <>
                  <div className="text-xs font-semibold uppercase tracking-wider text-zinc-500">Disponibilité en France</div>
                  <div className="flex items-start gap-2 text-sm"><span className="w-20 shrink-0 text-zinc-400">Streaming</span><ProviderList providers={prov.flatrate} myIds={myIds} /></div>
                  <div className="flex items-start gap-2 text-sm"><span className="w-20 shrink-0 text-zinc-400">Location</span><ProviderList providers={prov.rent} myIds={myIds} /></div>
                  <div className="flex items-start gap-2 text-sm"><span className="w-20 shrink-0 text-zinc-400">Achat</span><ProviderList providers={prov.buy} myIds={myIds} /></div>
                </>
              ) : (
                <div className="text-sm text-zinc-500">{full ? "Aucune disponibilité streaming connue en France." : "Chargement des disponibilités…"}</div>
              )}
            </div>

            {/* Actions */}
            <div className="mt-5 flex flex-wrap items-center gap-2">
              {!inHist && !inList && <Btn variant="gold" onClick={doAdd}>+ Ajouter à Ma liste</Btn>}
              {inList && <Badge className="bg-amber-500/15 px-3 py-1.5 text-amber-300 ring-1 ring-amber-500/40">Déjà dans Ma liste</Badge>}
              {!inHist && (
                <Btn variant="outline" onClick={() => setShowRate((s) => !s)}>Marquer comme vu</Btn>
              )}
              {inHist && <Badge className="bg-emerald-900/50 px-3 py-1.5 text-emerald-300">Vu ✓</Badge>}
            </div>

            {showRate && !inHist && (
              <div className="mt-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
                <div className="mb-2 text-sm font-medium text-zinc-300">Votre note sur 10</div>
                <Stars10 value={rate} onChange={setRate} />
                <textarea
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder="Votre commentaire (optionnel)"
                  rows={2}
                  className="mt-3 w-full rounded-lg border border-zinc-700 bg-zinc-950 p-2 text-sm text-zinc-200 outline-none focus:border-amber-500"
                />
                <div className="mt-2"><Btn variant="gold" onClick={doWatch}>Valider : transférer vers l'historique</Btn></div>
              </div>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}

/* ============================================================
   RECHERCHE TMDB
   ============================================================ */
function SearchView({ data, setData, toast, openDetail, apiKey }) {
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState(null);
  const [searched, setSearched] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 400);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    if (debounced.length < 2) { setResults([]); setSearched(false); return; }
    let alive = true;
    setLoading(true); setErr(null);
    tmdbList("/search/movie", { query: debounced, include_adult: "false", page: 1 }, apiKey)
      .then((d) => {
        if (!alive) return;
        setResults(d.results || []);
        setSearched(true);
        setLoading(false);
      })
      .catch((e) => { if (alive) { setErr(e.message); setLoading(false); } });
    return () => { alive = false; };
  }, [debounced]);

  const known = (id) => data.wishlist.some((w) => w.id === id) || data.history.some((h) => h.id === id);

  return (
    <div>
      <SectionTitle>Rechercher un film</SectionTitle>
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Titre du film… (recherche TMDB en direct)"
        className="w-full rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-3 text-zinc-100 placeholder-zinc-600 outline-none focus:border-amber-500"
      />
      {loading && <Spinner label="Recherche TMDB en cours…" />}
      {err && <div className="mt-4 rounded-lg border border-red-900/50 bg-red-950/40 p-3 text-sm text-red-300">Erreur : {err}</div>}
      {!loading && !err && searched && results.length === 0 && (
        <div className="mt-6"><EmptyState icon="🔍" title="Aucun résultat" sub={`Aucun film TMDB ne correspond à « ${debounced} ».`} /></div>
      )}
      <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
        {results.map((r) => (
          <div key={r.id} className="group overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/60 transition-transform hover:-translate-y-0.5 hover:border-amber-600/40">
            <button className="block w-full text-left" onClick={() => openDetail(normalizeMovie({ ...r, genres: [] }))}>
              <Poster path={r.poster_path} name={r.title} className="aspect-[2/3] w-full" />
              <div className="p-2.5">
                <div className="truncate text-sm font-medium text-zinc-100">{r.title}</div>
                <div className="mt-0.5 flex items-center gap-2 text-xs text-zinc-500">
                  <span>{r.release_date ? r.release_date.slice(0, 4) : "?"}</span>
                  <span style={{ color: GOLD }}>★ {r.vote_average ? r.vote_average.toFixed(1) : "?"}</span>
                </div>
              </div>
            </button>
            <div className="border-t border-zinc-800 px-2.5 py-2">
              {known(r.id)
                ? <span className="text-xs text-emerald-400">✓ Dans BiblioCiné</span>
                : (
                  <Btn variant="outline" className="w-full" onClick={async () => {
                    try {
                      const d = await fetchDetails(r.id, apiKey);
                      const nm = normalizeMovie(d);
                      const res = addToList(data, nm);
                      if (res.added) setData(res.data);
                      toast(res.dup ? "Film déjà présent" : `« ${nm.title} » ajouté à Ma liste`);
                    } catch (e) { toast("Erreur TMDB : " + e.message); }
                  }}>+ Ajouter</Btn>
                )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ============================================================
   MA LISTE
   ============================================================ */
function MyList({ data, setData, toast, openDetail }) {
  const [q, setQ] = useState("");
  const [genre, setGenre] = useState("all");
  const [status, setStatus] = useState("all");
  const [sort, setSort] = useState("added");
  const myIds = activeIds(data);
  const [refreshing, setRefreshing] = useState(false);

  const list = useMemo(() => {
    let l = data.wishlist.map((it) => ({ ...it, st: itemStatus(it, myIds) }));
    if (q.trim()) l = l.filter((it) => norm(it.title).includes(norm(q)));
    if (genre !== "all") l = l.filter((it) => (it.genres || []).some((g) => String(g.id) === genre));
    if (status !== "all") l = l.filter((it) => it.st === status);
    const by = {
      added: (a, b) => (b.addedAt || "").localeCompare(a.addedAt || ""),
      year: (a, b) => (b.year || 0) - (a.year || 0),
      tmdb: (a, b) => (b.vote_average || 0) - (a.vote_average || 0),
      prio: (a, b) => (b.priority || 3) - (a.priority || 3),
      title: (a, b) => (a.title || "").localeCompare(b.title || "", "fr"),
    };
    return l.sort(by[sort]);
  }, [data.wishlist, q, genre, status, sort, myIds.join()]);

  const doRefresh = async () => {
    if (!data.wishlist.length) { toast("Liste vide"); return; }
    setRefreshing(true);
    await refreshAvailabilities(data, setData, data.apiKey, true);
    setRefreshing(false);
    toast("Disponibilités actualisées ✓");
  };

  return (
    <div>
      <SectionTitle right={
        <Btn variant="outline" onClick={doRefresh} disabled={refreshing}>
          {refreshing ? "Actualisation…" : "↻ Actualiser les disponibilités"}
        </Btn>
      }>Ma liste ({data.wishlist.length})</SectionTitle>

      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rechercher dans ma liste…" className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-200 outline-none focus:border-amber-500" />
        <select value={genre} onChange={(e) => setGenre(e.target.value)} className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-200 outline-none focus:border-amber-500">
          <option value="all">Tous les genres</option>
          {GENRES.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <select value={status} onChange={(e) => setStatus(e.target.value)} className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-200 outline-none focus:border-amber-500">
          <option value="all">Toutes disponibilités</option>
          {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
        <select value={sort} onChange={(e) => setSort(e.target.value)} className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-200 outline-none focus:border-amber-500">
          <option value="added">Trier : date d'ajout</option>
          <option value="year">Trier : année</option>
          <option value="tmdb">Trier : note TMDB</option>
          <option value="prio">Trier : priorité</option>
          <option value="title">Trier : titre</option>
        </select>
      </div>

      {list.length === 0 ? (
        <EmptyState icon="🍿" title="Aucun film dans la liste" sub="Ajoutez des films via la recherche TMDB ou l'import de liste." />
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {list.map((it) => (
            <div key={it.id} className="flex gap-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 transition-colors hover:border-zinc-600">
              <button onClick={() => openDetail(it)} className="shrink-0">
                <Poster path={it.poster_path} name={it.title} className="h-36 w-24 rounded-lg" />
              </button>
              <div className="flex min-w-0 flex-1 flex-col">
                <button onClick={() => openDetail(it)} className="truncate text-left font-medium text-zinc-100 hover:text-amber-300">{it.title}</button>
                <div className="mt-0.5 text-xs text-zinc-500">
                  {it.year || "?"} · {fmtRuntime(it.runtime)} · <span style={{ color: GOLD }}>★ {it.vote_average ? it.vote_average.toFixed(1) : "?"}</span>
                </div>
                <div className="mt-1.5"><Badge className={STATUS[it.st].cls}>{STATUS[it.st].label}</Badge></div>
                <div className="mt-1 text-[11px] text-zinc-600">
                  {it.st === "included"
                    ? platformsFor(it, "flatrate").filter((p) => myIds.includes(p.provider_id)).map((p) => p.provider_name).join(", ")
                    : it.st === "unchecked" ? "Jamais vérifié" : "Voir la fiche pour le détail"}
                </div>
                <div className="mt-1 text-[11px] text-zinc-600">
                  Ajouté le {fmtDate(it.addedAt)} · vérifié {it.avail && it.avail.lastChecked ? fmtDateTime(it.avail.lastChecked) : "jamais"}
                </div>
                <div className="mt-auto flex items-center justify-between gap-2 pt-2">
                  <PrioritySelect value={it.priority} onChange={(v) => setData((d) => ({ ...d, wishlist: d.wishlist.map((w) => w.id === it.id ? { ...w, priority: v } : w) }))} />
                  <div className="flex gap-1">
                    <Btn variant="outline" onClick={() => setData(markWatched(data, it, { date: new Date().toISOString().slice(0, 10), rating: null, comment: "", at: new Date().toISOString() }))} title="Marquer comme vu (note à ajouter dans l'historique)">Vu</Btn>
                    <Btn variant="danger" onClick={() => { setData(removeFromList(data, it.id)); toast("Film retiré de la liste"); }} title="Supprimer de ma liste">✕</Btn>
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ============================================================
   CATÉGORIES (auto par genre TMDB)
   ============================================================ */
function Categories({ data, openDetail }) {
  const [sel, setSel] = useState(null);
  const myIds = activeIds(data);

  const counts = useMemo(() => {
    const c = {};
    data.wishlist.forEach((it) => (it.genres || []).forEach((g) => { c[g.id] = (c[g.id] || 0) + 1; }));
    return Object.entries(c).map(([id, n]) => ({ id: Number(id), name: (data.wishlist.find((w) => (w.genres || []).some((g) => g.id === Number(id))).genres.find((g) => g.id === Number(id)) || {}).name || GENRE_NAME[id] || "Genre " + id, n })).sort((a, b) => b.n - a.n);
  }, [data.wishlist]);

  if (sel) {
    const films = data.wishlist.filter((it) => (it.genres || []).some((g) => g.id === sel.id));
    return (
      <div>
        <Btn variant="ghost" onClick={() => setSel(null)}>← Toutes les catégories</Btn>
        <SectionTitle>{sel.name} ({films.length} film{films.length > 1 ? "s" : ""})</SectionTitle>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {films.map((it) => (
            <button key={it.id} onClick={() => openDetail(it)} className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/60 text-left transition-transform hover:-translate-y-0.5 hover:border-amber-600/40">
              <Poster path={it.poster_path} name={it.title} className="aspect-[2/3] w-full" />
              <div className="p-2.5">
                <div className="truncate text-sm font-medium text-zinc-100">{it.title}</div>
                <div className="text-xs text-zinc-500">{it.year} · ★ {it.vote_average ? it.vote_average.toFixed(1) : "?"}</div>
              </div>
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div>
      <SectionTitle>Catégories par genre</SectionTitle>
      {counts.length === 0
        ? <EmptyState icon="🗂️" title="Aucune catégorie" sub="Les catégories se créent automatiquement à partir des genres TMDB de vos films à regarder." />
        : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
            {counts.map((c) => (
              <button key={c.id} onClick={() => setSel(c)} className="rounded-xl border border-zinc-800 bg-gradient-to-br from-zinc-900 to-zinc-950 p-5 text-left transition-colors hover:border-amber-600/40">
                <div className="text-2xl font-bold" style={{ color: GOLD }}>{c.n}</div>
                <div className="mt-1 font-medium text-zinc-200">{c.name}</div>
                <div className="text-xs text-zinc-500">film{c.n > 1 ? "s" : ""} à regarder</div>
              </button>
            ))}
          </div>
        )}
    </div>
  );
}

/* ============================================================
   TABLEAU DE BORD
   ============================================================ */
function Dashboard({ data, setData, openDetail, goTo, toast, apiKey }) {
  const myIds = activeIds(data);
  const prefs = useMemo(() => computePrefs(data), [data.history]);
  const [refreshing, setRefreshing] = useState(false);

  const stats = useMemo(() => {
    const wl = data.wishlist.map((it) => ({ ...it, st: itemStatus(it, myIds) }));
    return {
      toWatch: wl.length,
      watched: data.history.length,
      included: wl.filter((i) => i.st === "included").length,
      unavailable: wl.filter((i) => i.st === "none" || i.st === "rentbuy").length,
      favs: data.history.filter((h) => h.favorite).length,
      avg: personalAvg(data),
    };
  }, [data, myIds.join()]);

  const tonight = data.wishlist.filter((it) => itemStatus(it, myIds) === "included").slice(0, 8);
  const recents = [...data.history]
    .flatMap((h) => (h.viewings || []).map((v) => ({ ...h, lastView: v })))
    .sort((a, b) => (b.lastView.at || "").localeCompare(a.lastView.at || "")).slice(0, 5);
  const best = [...data.history].map((h) => ({ ...h, r: lastRating(h) }))
    .filter((h) => h.r != null).sort((a, b) => b.r - a.r).slice(0, 5);

  const doRefresh = async () => {
    setRefreshing(true);
    const n = await refreshAvailabilities(data, setData, apiKey, true);
    setRefreshing(false);
    toast(n ? `${n} film(s) actualisé(s) ✓` : "Rien à actualiser (tout est récent)");
  };

  return (
    <div className="space-y-8">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">Tableau de bord</h1>
          <p className="text-sm text-zinc-500">Votre cinémathèque personnelle</p>
        </div>
        <Btn variant="outline" onClick={doRefresh} disabled={refreshing}>{refreshing ? "Actualisation…" : "↻ Actualiser"}</Btn>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <StatCard label="Films à regarder" value={stats.toWatch} />
        <StatCard label="Films visionnés" value={stats.watched} />
        <StatCard label="Dispo. abonnements" value={stats.included} accent="#34d399" />
        <StatCard label="Indisponibles / payants" value={stats.unavailable} accent="#f87171" />
        <StatCard label="Favoris" value={stats.favs} accent="#fbbf24" />
        <StatCard label="Note moyenne perso" value={stats.avg != null ? stats.avg.toFixed(1) + " / 10" : "—"} />
      </div>

      <section>
        <SectionTitle right={<button onClick={() => goTo("tonight")} className="text-sm text-amber-400 hover:text-amber-300">Tout voir →</button>}>
          📺 Disponible ce soir
        </SectionTitle>
        {tonight.length === 0
          ? <EmptyState icon="🌙" title="Rien de disponible sur vos abonnements" sub="Actualisez les disponibilités, vérifiez vos abonnements, ou consultez « Ce soir ? » pour des suggestions externes." />
          : (
            <div className="flex gap-3 overflow-x-auto pb-2" style={{ scrollbarWidth: "thin" }}>
              {tonight.map((it) => (
                <button key={it.id} onClick={() => openDetail(it)} className="w-32 shrink-0 text-left transition-transform hover:-translate-y-0.5">
                  <Poster path={it.poster_path} name={it.title} className="aspect-[2/3] w-full rounded-lg" />
                  <div className="mt-1.5 truncate text-sm text-zinc-200">{it.title}</div>
                  <div className="text-[11px] text-zinc-500">
                    {platformsFor(it, "flatrate").filter((p) => myIds.includes(p.provider_id)).map((p) => p.provider_name).join(", ")}
                  </div>
                </button>
              ))}
            </div>
          )}
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <section>
          <SectionTitle>🕒 Derniers films visionnés</SectionTitle>
          {recents.length === 0
            ? <EmptyState icon="🎞️" title="Pas encore d'historique" sub="Marquez un film comme vu pour le retrouver ici." />
            : (
              <div className="space-y-2">
                {recents.map((h) => (
                  <button key={h.id + h.lastView.at} onClick={() => openDetail(h.data)} className="flex w-full items-center gap-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-2.5 text-left hover:border-zinc-600">
                    <Poster path={h.data.poster_path} name={h.data.title} className="h-16 w-11 rounded" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-zinc-100">{h.data.title}</div>
                      <div className="text-xs text-zinc-500">Vu le {fmtDate(h.lastView.date)}</div>
                    </div>
                    {h.lastView.rating != null && <Badge className="bg-amber-500/15 text-amber-300">{h.lastView.rating}/10</Badge>}
                  </button>
                ))}
              </div>
            )}
        </section>

        <section>
          <SectionTitle>🏆 Vos meilleurs films</SectionTitle>
          {best.length === 0
            ? <EmptyState icon="⭐" title="Aucune note personnelle" sub="Notez les films vus pour construire votre classement." />
            : (
              <div className="space-y-2">
                {best.map((h, i) => (
                  <button key={h.id} onClick={() => openDetail(h.data)} className="flex w-full items-center gap-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-2.5 text-left hover:border-zinc-600">
                    <span className="w-6 text-center font-bold" style={{ color: GOLD }}>{i + 1}</span>
                    <Poster path={h.data.poster_path} name={h.data.title} className="h-16 w-11 rounded" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-zinc-100">{h.data.title}</div>
                      <div className="text-xs text-zinc-500">{h.data.year}</div>
                    </div>
                    <Badge className="bg-amber-500/15 text-amber-300">{h.r}/10</Badge>
                  </button>
                ))}
              </div>
            )}
        </section>
      </div>

      {prefs.favNames.length > 0 && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 text-sm text-zinc-400">
          <span className="text-zinc-300">Vos genres préférés (déduits de vos notes et favoris) :</span>{" "}
          {prefs.favNames.join(", ")}. Retrouvez des suggestions dans <button onClick={() => goTo("discover")} className="text-amber-400 hover:underline">Découvrir</button> et <button onClick={() => goTo("tonight")} className="text-amber-400 hover:underline">Ce soir ?</button>
        </div>
      )}
    </div>
  );
}

/* ============================================================
   HISTORIQUE (Films vus)
   ============================================================ */
function HistoryView({ data, setData, openDetail, toast }) {
  const [openId, setOpenId] = useState(null);
  const [vDate, setVDate] = useState(new Date().toISOString().slice(0, 10));
  const [vRating, setVRating] = useState(7);
  const [vComment, setVComment] = useState("");
  const [q, setQ] = useState("");

  const addViewing = (id) => {
    setData((d) => ({
      ...d,
      history: d.history.map((h) => h.id === id ? {
        ...h,
        viewings: [...(h.viewings || []), { date: vDate, rating: vRating, comment: vComment.trim(), at: new Date().toISOString() }],
      } : h),
    }));
    setVDate(new Date().toISOString().slice(0, 10)); setVRating(7); setVComment("");
    toast("Séance de visionnage ajoutée ✓");
  };
  const toggleFav = (id) => setData((d) => ({ ...d, history: d.history.map((h) => h.id === id ? { ...h, favorite: !h.favorite } : h) }));

  const list = data.history
    .filter((h) => !q.trim() || norm(h.data.title).includes(norm(q)))
    .slice()
    .sort((a, b) => ((b.viewings || []).slice(-1)[0]?.at || "").localeCompare((a.viewings || []).slice(-1)[0]?.at || ""));

  return (
    <div>
      <SectionTitle>Films vus ({data.history.length})</SectionTitle>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rechercher dans l'historique…" className="mb-4 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-200 outline-none focus:border-amber-500 sm:max-w-md" />
      {list.length === 0 ? (
        <EmptyState icon="🎞️" title="Historique vide" sub="Marquez un film comme vu depuis Ma liste ou une fiche film." />
      ) : (
        <div className="space-y-3">
          {list.map((h) => {
            const r = lastRating(h);
            const open = openId === h.id;
            return (
              <div key={h.id} className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3">
                <div className="flex gap-3">
                  <button onClick={() => openDetail(h.data)} className="shrink-0">
                    <Poster path={h.data.poster_path} name={h.data.title} className="h-28 w-20 rounded-lg" />
                  </button>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <button onClick={() => openDetail(h.data)} className="truncate font-medium text-zinc-100 hover:text-amber-300">{h.data.title}</button>
                      {h.favorite && <span title="Favori" style={{ color: GOLD }}>★</span>}
                      <Badge className="bg-amber-500/15 text-amber-300">{r != null ? `${r}/10` : "Non noté"}</Badge>
                    </div>
                    <div className="mt-0.5 text-xs text-zinc-500">{h.data.year} · {h.viewings.length} visionnage{h.viewings.length > 1 ? "s" : ""} · dernier le {fmtDate(h.viewings[h.viewings.length - 1].date)}</div>
                    {h.viewings[h.viewings.length - 1].comment && (
                      <div className="mt-1 text-sm italic text-zinc-400">« {h.viewings[h.viewings.length - 1].comment} »</div>
                    )}
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <Btn variant="outline" onClick={() => setOpenId(open ? null : h.id)}>+ Nouvelle séance</Btn>
                      <Btn variant="ghost" onClick={() => { setData(rewatch(data, h.id)); toast("Remis dans Ma liste à revoir"); }}>À revoir ↺</Btn>
                      <Btn variant="ghost" onClick={() => toggleFav(h.id)}>{h.favorite ? "Retirer favori" : "Ajouter favori ★"}</Btn>
                      <Btn variant="danger" onClick={() => { if (window.confirm(`Supprimer « ${h.data.title} » de l'historique ?`)) { setData(deleteHistory(data, h.id)); toast("Film retiré de l'historique"); } }}>Supprimer</Btn>
                    </div>
                  </div>
                </div>
                {open && (
                  <div className="mt-3 rounded-lg border border-zinc-800 bg-zinc-950 p-3">
                    <div className="grid gap-2 sm:grid-cols-2">
                      <label className="text-xs text-zinc-500">Date
                        <input type="date" value={vDate} onChange={(e) => setVDate(e.target.value)} className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-200 outline-none focus:border-amber-500" />
                      </label>
                      <div className="text-xs text-zinc-500">Note sur 10
                        <div className="mt-1"><Stars10 value={vRating} onChange={setVRating} /></div>
                      </div>
                    </div>
                    <textarea value={vComment} onChange={(e) => setVComment(e.target.value)} rows={2} placeholder="Commentaire" className="mt-2 w-full rounded-md border border-zinc-700 bg-zinc-900 p-2 text-sm text-zinc-200 outline-none focus:border-amber-500" />
                    <div className="mt-2"><Btn variant="gold" onClick={() => addViewing(h.id)}>Enregistrer la séance</Btn></div>
                    {(h.viewings || []).length > 0 && (
                      <div className="mt-3 space-y-1">
                        {h.viewings.map((v, i) => (
                          <div key={i} className="text-xs text-zinc-500">
                            {fmtDate(v.date)} · {v.rating != null ? `${v.rating}/10` : "non noté"}{v.comment ? ` · « ${v.comment} »` : ""}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ============================================================
   MON CLASSEMENT
   ============================================================ */
function Ranking({ data, setData, openDetail }) {
  const [mode, setMode] = useState("desc");
  const [f, setF] = useState({ genre: "all", yMin: "", yMax: "", pMin: 0, tMin: 0, plat: "all", favOnly: false, vFrom: "", vTo: "", dMax: "" });
  const [dragIdx, setDragIdx] = useState(null);
  const myIds = activeIds(data);

  const films = useMemo(() => {
    let l = data.history.map((h) => {
      const r = lastRating(h);
      const lv = (h.viewings || []).slice(-1)[0];
      return {
        ...h.data, histId: h.id, r, fav: !!h.favorite, nViews: (h.viewings || []).length,
        lastView: lv ? lv.date : null,
        st: itemStatus({ avail: h.avail }, myIds),
      };
    });
    if (f.genre !== "all") l = l.filter((m) => (m.genres || []).some((g) => String(g.id) === f.genre));
    if (f.yMin) l = l.filter((m) => Number(m.year || 0) >= Number(f.yMin));
    if (f.yMax) l = l.filter((m) => Number(m.year || 9999) <= Number(f.yMax));
    if (f.pMin) l = l.filter((m) => m.r != null && m.r >= f.pMin);
    if (f.tMin) l = l.filter((m) => (m.vote_average || 0) >= f.tMin);
    if (f.plat !== "all") {
      const pid = Number(f.plat);
      l = l.filter((m) => {
        const av = { avail: data.history.find((h) => h.id === m.histId)?.avail };
        const st = itemStatus(av, [pid]);
        return st === "included";
      });
    }
    if (f.favOnly) l = l.filter((m) => m.fav);
    if (f.vFrom) l = l.filter((m) => m.lastView && m.lastView >= f.vFrom);
    if (f.vTo) l = l.filter((m) => m.lastView && m.lastView <= f.vTo);
    if (f.dMax) l = l.filter((m) => (m.runtime || 9999) <= Number(f.dMax));
    const tm = (a, b) => (b.vote_average || 0) - (a.vote_average || 0);
    const rankMap = new Map((data.rankManual || []).map((id, i) => [id, i]));
    const by = {
      desc: (a, b) => (b.r ?? -1) - (a.r ?? -1) || tm(a, b),
      asc: (a, b) => (a.r ?? 99) - (b.r ?? 99) || tm(a, b),
      manual: (a, b) => (rankMap.get(a.histId) ?? 1e9) - (rankMap.get(b.histId) ?? 1e9) || (b.r ?? -1) - (a.r ?? -1),
      date: (a, b) => (b.lastView || "").localeCompare(a.lastView || ""),
      alpha: (a, b) => (a.title || "").localeCompare(b.title || "", "fr"),
      year: (a, b) => (b.year || 0) - (a.year || 0),
    };
    return l.sort(by[mode]);
  }, [data.history, data.rankManual, mode, JSON.stringify(f), myIds.join()]);

  const applyManualOrder = (visibleIds) => {
    const vis = new Set(visibleIds);
    let k = 0;
    const out = (data.rankManual || []).map((id) => (vis.has(id) ? visibleIds[k++] : id));
    while (k < visibleIds.length) out.push(visibleIds[k++]);
    data.history.forEach((h) => { if (!out.includes(h.id)) out.push(h.id); });
    setData((d) => ({ ...d, rankManual: out }));
  };
  const onDrop = (j) => {
    if (dragIdx == null || dragIdx === j) { setDragIdx(null); return; }
    const ids = films.map((m) => m.histId);
    const [moved] = ids.splice(dragIdx, 1);
    ids.splice(j, 0, moved);
    applyManualOrder(ids);
    setDragIdx(null);
  };

  return (
    <div>
      <SectionTitle>Mon classement ({films.length} film{films.length > 1 ? "s" : ""})</SectionTitle>
      <div className="mb-3 flex flex-wrap gap-1.5">
        {[["desc", "Note ↓"], ["asc", "Note ↑"], ["manual", "Manuel (glisser-déposer)"], ["date", "Date de visionnage"], ["alpha", "Alphabétique"], ["year", "Année"]].map(([k, lbl]) => (
          <button key={k} onClick={() => setMode(k)}
            className={`rounded-lg px-3 py-1.5 text-sm transition-colors ${mode === k ? "text-black" : "border border-zinc-700 text-zinc-300 hover:border-amber-500"}`}
            style={mode === k ? { backgroundColor: GOLD } : {}}>{lbl}</button>
        ))}
      </div>
      <div className="mb-4 grid grid-cols-2 gap-2 rounded-xl border border-zinc-800 bg-zinc-900/40 p-3 sm:grid-cols-4 lg:grid-cols-8">
        <select value={f.genre} onChange={(e) => setF({ ...f, genre: e.target.value })} className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200 outline-none focus:border-amber-500">
          <option value="all">Genre : tous</option>
          {GENRES.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <input type="number" placeholder="Année min" value={f.yMin} onChange={(e) => setF({ ...f, yMin: e.target.value })} className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200 outline-none focus:border-amber-500" />
        <input type="number" placeholder="Année max" value={f.yMax} onChange={(e) => setF({ ...f, yMax: e.target.value })} className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200 outline-none focus:border-amber-500" />
        <select value={f.pMin} onChange={(e) => setF({ ...f, pMin: Number(e.target.value) })} className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200 outline-none focus:border-amber-500">
          <option value={0}>Note perso ≥ 0</option>
          {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => <option key={n} value={n}>{`Note perso ≥ ${n}`}</option>)}
        </select>
        <select value={f.tMin} onChange={(e) => setF({ ...f, tMin: Number(e.target.value) })} className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200 outline-none focus:border-amber-500">
          <option value={0}>Note TMDB ≥ 0</option>
          {[3, 5, 6, 7, 8, 9].map((n) => <option key={n} value={n}>{`Note TMDB ≥ ${n}`}</option>)}
        </select>
        <select value={f.plat} onChange={(e) => setF({ ...f, plat: e.target.value })} className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200 outline-none focus:border-amber-500">
          <option value="all">Plateforme : toutes</option>
          {data.platforms.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <label className="flex items-center gap-2 text-xs text-zinc-300">
          <input type="checkbox" checked={f.favOnly} onChange={(e) => setF({ ...f, favOnly: e.target.checked })} className="accent-amber-500" /> Favoris
        </label>
        <div className="flex gap-1">
          <input type="date" title="Vu à partir du" value={f.vFrom} onChange={(e) => setF({ ...f, vFrom: e.target.value })} className="w-1/2 rounded-md border border-zinc-700 bg-zinc-900 px-1 py-1.5 text-[11px] text-zinc-200 outline-none focus:border-amber-500" />
          <input type="date" title="Vu jusqu'au" value={f.vTo} onChange={(e) => setF({ ...f, vTo: e.target.value })} className="w-1/2 rounded-md border border-zinc-700 bg-zinc-900 px-1 py-1.5 text-[11px] text-zinc-200 outline-none focus:border-amber-500" />
        </div>
        <input type="number" placeholder="Durée max (min)" value={f.dMax} onChange={(e) => setF({ ...f, dMax: e.target.value })} className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200 outline-none focus:border-amber-500 sm:col-span-2 lg:col-span-1" />
      </div>

      {films.length === 0 ? (
        <EmptyState icon="🏆" title="Aucun film classé" sub="Voyez et notez des films pour construire votre classement personnel." />
      ) : (
        <div className="space-y-1.5">
          {films.map((m, i) => (
            <div
              key={m.histId}
              draggable={mode === "manual"}
              onDragStart={() => setDragIdx(i)}
              onDragOver={(e) => { if (mode === "manual") e.preventDefault(); }}
              onDrop={() => onDrop(i)}
              className={`flex items-center gap-3 rounded-xl border p-2.5 transition-colors ${dragIdx === i ? "border-amber-500 bg-zinc-900" : "border-zinc-800 bg-zinc-900/60"} ${mode === "manual" ? "cursor-grab active:cursor-grabbing" : ""} hover:border-zinc-600`}
            >
              <span className="w-7 text-center text-lg font-bold" style={{ color: GOLD }}>{i + 1}</span>
              {mode === "manual" && <span className="text-zinc-600" title="Glisser pour réordonner">⠿</span>}
              <button onClick={() => openDetail(m)} className="shrink-0"><Poster path={m.poster_path} name={m.title} className="h-16 w-11 rounded" /></button>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <button onClick={() => openDetail(m)} className="truncate text-sm font-medium text-zinc-100 hover:text-amber-300">{m.title}</button>
                  {m.fav && <span style={{ color: GOLD }} title="Favori">★</span>}
                </div>
                <div className="text-xs text-zinc-500">
                  {m.year} · {fmtRuntime(m.runtime)} · TMDB ★ {m.vote_average ? m.vote_average.toFixed(1) : "?"} · {m.nViews} visionnage{m.nViews > 1 ? "s" : ""}{m.lastView ? ` · dernier ${fmtDate(m.lastView)}` : ""}
                </div>
              </div>
              <Badge className={`shrink-0 ${STATUS[m.st].cls}`}>{STATUS[m.st].label}</Badge>
              <Badge className="shrink-0 bg-amber-500/15 text-amber-300">{m.r != null ? `${m.r}/10` : "—"}</Badge>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ============================================================
   DÉCOUVRIR (recommandations TMDB)
   ============================================================ */
function Discover({ data, setData, openDetail, toast, apiKey }) {
  const TABS = [["popular", "Populaires"], ["top", "Mieux notés"], ["new", "Nouveautés"], ["similar", "Similaires à vos goûts"], ["genres", "Vos genres favoris"]];
  const [tab, setTab] = useState("popular");
  const [items, setItems] = useState(null);
  const [err, setErr] = useState(null);
  const [prov, setProv] = useState({});
  const prefs = useMemo(() => computePrefs(data), [data.history]);

  useEffect(() => {
    let alive = true;
    setItems(null); setErr(null); setProv({});
    (async () => {
      try {
        let res;
        if (tab === "popular") res = await tmdbList("/movie/popular", { page: 1 }, apiKey);
        else if (tab === "top") res = await tmdbList("/movie/top_rated", { page: 1 }, apiKey);
        else if (tab === "new") res = await tmdbList("/movie/now_playing", { page: 1 }, apiKey);
        else if (tab === "similar") {
          const favs = data.history.filter((h) => h.favorite || (lastRating(h) || 0) >= 8);
          if (!favs.length) { if (alive) setItems([]); return; }
          const seed = favs[Math.floor(Math.random() * favs.length)];
          res = await tmdbList(`/movie/${seed.id}/similar`, { page: 1 }, apiKey);
        } else if (tab === "genres") {
          if (!prefs.favGenres.length) { if (alive) setItems([]); return; }
          res = await tmdbList("/discover/movie", { with_genres: prefs.favGenres.join("|"), sort_by: "popularity.desc", "vote_count.gte": "200", page: 1 }, apiKey);
        }
        const known = new Set([...data.wishlist.map((w) => w.id), ...data.history.map((h) => h.id)]);
        const list = (res.results || []).filter((m) => m.poster_path && !known.has(m.id)).slice(0, 18);
        if (alive) setItems(list);
        // enrichissement disponibilités (arrière-plan)
        list.forEach((m) => {
          fetchProviders(m.id, apiKey).then((p) => { if (alive) setProv((prev) => ({ ...prev, [m.id]: p })); }).catch(() => {});
        });
      } catch (e) { if (alive) setErr(e.message); }
    })();
    return () => { alive = false; };
  }, [tab]);

  const addMovie = async (id) => {
    try {
      const d = await fetchDetails(id, apiKey);
      const nm = normalizeMovie(d);
      const r = addToList(data, nm);
      if (r.added) setData(r.data);
      toast(r.dup ? "Film déjà présent" : `« ${nm.title} » ajouté à Ma liste`);
      setItems((l) => (l || []).filter((m) => m.id !== id));
    } catch (e) { toast("Erreur TMDB : " + e.message); }
  };

  return (
    <div>
      <SectionTitle>Découvrir</SectionTitle>
      <div className="mb-4 flex flex-wrap gap-1.5">
        {TABS.map(([k, lbl]) => (
          <button key={k} onClick={() => setTab(k)}
            className={`rounded-lg px-3 py-1.5 text-sm transition-colors ${tab === k ? "text-black" : "border border-zinc-700 text-zinc-300 hover:border-amber-500"}`}
            style={tab === k ? { backgroundColor: GOLD } : {}}>{lbl}</button>
        ))}
      </div>
      {tab === "similar" && data.history.filter((h) => h.favorite || (lastRating(h) || 0) >= 8).length === 0 && (
        <div className="mb-4 rounded-lg border border-zinc-800 bg-zinc-900/60 p-3 text-sm text-zinc-400">
          Ajoutez des favoris ou notez des films ≥ 8/10 pour activer les suggestions « similaires ».
        </div>
      )}
      {tab === "genres" && prefs.favNames.length === 0 && (
        <div className="mb-4 rounded-lg border border-zinc-800 bg-zinc-900/60 p-3 text-sm text-zinc-400">
          Vos genres favoris se déduisent de vos notes (≥ 7) et de vos favoris. Notez quelques films !
        </div>
      )}
      {err && <div className="rounded-lg border border-red-900/50 bg-red-950/40 p-3 text-sm text-red-300">Erreur : {err}</div>}
      {!items && !err && <Spinner label="Chargement TMDB…" />}
      {items && items.length === 0 && !err && <EmptyState icon="✨" title="Rien à proposer pour l'instant" sub="Notez des films et revenez : les suggestions s'affineront." />}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
        {(items || []).map((m) => {
          const p = prov[m.id];
          const mine = p && (p.flatrate || []).some((x) => activeIds(data).includes(x.provider_id));
          return (
            <div key={m.id} className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/60 transition-transform hover:-translate-y-0.5 hover:border-amber-600/40">
              <button className="block w-full text-left" onClick={() => openDetail(normalizeMovie({ ...m, genres: [] }))}>
                <Poster path={m.poster_path} name={m.title} className="aspect-[2/3] w-full" />
                <div className="p-2.5">
                  <div className="truncate text-sm font-medium text-zinc-100">{m.title}</div>
                  <div className="text-xs text-zinc-500">{m.release_date ? m.release_date.slice(0, 4) : "?"} · <span style={{ color: GOLD }}>★ {m.vote_average ? m.vote_average.toFixed(1) : "?"}</span></div>
                  {p && <div className="mt-1 text-[11px]">{mine
                    ? <span className="text-emerald-400">✓ Sur vos abonnements</span>
                    : (p.flatrate || []).length ? <span className="text-sky-400">Sur : {(p.flatrate || []).map((x) => x.provider_name).join(", ")}</span>
                    : <span className="text-zinc-600">Location / achat uniquement</span>}
                  </div>}
                </div>
              </button>
              <div className="border-t border-zinc-800 px-2.5 py-2">
                <Btn variant="outline" className="w-full" onClick={() => addMovie(m.id)}>+ Ajouter</Btn>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ============================================================
   CE SOIR ? (3 modes)
   ============================================================ */
function Tonight({ data, setData, openDetail, toast, apiKey, goTo }) {
  const [mode, setMode] = useState("surprise");
  const myIds = activeIds(data);
  const prefs = useMemo(() => computePrefs(data), [data.history]);
  const [pick, setPick] = useState(null);
  const shownRef = useRef([]);
  const [g, setG] = useState({ genre: "all", maxDur: "", minTmdb: 0, plat: "all" });
  const [ext, setExt] = useState(null); // suggestions externes
  const [extErr, setExtErr] = useState(null);

  const pool = useMemo(() => {
    return data.wishlist
      .filter((it) => itemStatus(it, myIds) === "included")
      .map((it) => ({ ...it, score: itemScore(it, prefs) }));
  }, [data.wishlist, myIds.join()]);

  const filtered = useMemo(() => {
    let l = pool;
    if (g.genre !== "all") l = l.filter((it) => (it.genres || []).some((x) => String(x.id) === g.genre));
    if (g.maxDur) l = l.filter((it) => (it.runtime || 9999) <= Number(g.maxDur));
    if (g.minTmdb) l = l.filter((it) => (it.vote_average || 0) >= g.minTmdb);
    if (g.plat !== "all") l = l.filter((it) => platformsFor(it, "flatrate").some((p) => p.provider_id === Number(g.plat)));
    return l;
  }, [pool, JSON.stringify(g)]);

  const surprise = useCallback(() => {
    if (!pool.length) { setPick(null); return; }
    // tirage pondéré, sans répéter les derniers proposés
    const recent = new Set(shownRef.current.slice(-3));
    let cand = pool.filter((p) => !recent.has(p.id));
    if (!cand.length) cand = pool;
    const weights = cand.map((p) => Math.max(0.5, p.score));
    const total = weights.reduce((a, b) => a + b, 0);
    let x = Math.random() * total, idx = 0;
    for (let i = 0; i < cand.length; i++) { x -= weights[i]; if (x <= 0) { idx = i; break; } }
    const chosen = cand[idx];
    shownRef.current = [...shownRef.current, chosen.id].slice(-10);
    setPick(chosen);
  }, [pool]);

  useEffect(() => { if (mode === "surprise") surprise(); }, [mode, pool.length === 0]);

  // Si rien dans ma liste n'est dispo : suggestions TMDB sur mes abonnements
  useEffect(() => {
    if (pool.length > 0 || !apiKey) { setExt(null); return; }
    let alive = true;
    setExt(null); setExtErr(null);
    (async () => {
      try {
        const params = {
          watch_region: "FR",
          with_watch_providers: activeIds(data).join("|") || "8",
          sort_by: "popularity.desc",
          "vote_count.gte": "150",
          page: "1",
        };
        if (prefs.favGenres.length) params.with_genres = prefs.favGenres.slice(0, 3).join("|");
        const res = await tmdbList("/discover/movie", params, apiKey);
        const known = new Set([...data.wishlist.map((w) => w.id), ...data.history.map((h) => h.id)]);
        if (alive) setExt((res.results || []).filter((m) => m.poster_path && !known.has(m.id)).slice(0, 12));
      } catch (e) { if (alive) setExtErr(e.message); }
    })();
    return () => { alive = false; };
  }, [pool.length === 0, apiKey]);

  const markSeen = (item) => {
    setData(markWatched(data, item, { date: new Date().toISOString().slice(0, 10), rating: null, comment: "", at: new Date().toISOString() }));
    toast(`« ${item.title} » marqué comme vu (notez-le dans Films vus)`);
    setPick(null);
  };
  const addExt = async (m) => {
    try {
      const d = await fetchDetails(m.id, apiKey);
      const nm = normalizeMovie(d);
      const r = addToList(data, nm);
      if (r.added) setData(r.data);
      toast(r.dup ? "Déjà présent" : `« ${nm.title} » ajouté à Ma liste`);
      setExt((l) => (l || []).filter((x) => x.id !== m.id));
    } catch (e) { toast("Erreur TMDB : " + e.message); }
  };

  return (
    <div>
      <SectionTitle>🌙 Que puis-je regarder ce soir ?</SectionTitle>
      <div className="mb-4 flex flex-wrap gap-1.5">
        {[["surprise", "🎲 Surprise-moi"], ["envies", "💗 Mes envies du moment"], ["best", "🥇 Le meilleur disponible"]].map(([k, lbl]) => (
          <button key={k} onClick={() => setMode(k)}
            className={`rounded-lg px-3 py-1.5 text-sm transition-colors ${mode === k ? "text-black" : "border border-zinc-700 text-zinc-300 hover:border-amber-500"}`}
            style={mode === k ? { backgroundColor: GOLD } : {}}>{lbl}</button>
        ))}
      </div>

      <div className="mb-4 text-sm text-zinc-500">
        {pool.length} film{pool.length > 1 ? "s" : ""} de votre liste disponible{pool.length > 1 ? "s" : ""} en streaming inclus sur vos abonnements (location et achat exclus).
      </div>

      {pool.length === 0 ? (
        <div>
          <EmptyState icon="🌙" title="Aucun film de votre liste n'est disponible ce soir" sub="Voici des films correspondant à vos goûts et disponibles sur vos abonnements. Ajoutez-les à votre liste pour les retrouver ici." />
          {extErr && <div className="mt-3 rounded-lg border border-red-900/50 bg-red-950/40 p-3 text-sm text-red-300">Erreur : {extErr}</div>}
          {!ext && !extErr && <Spinner label="Recherche de suggestions sur vos plateformes…" />}
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
            {(ext || []).map((m) => (
              <div key={m.id} className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/60">
                <button className="block w-full text-left" onClick={() => openDetail(normalizeMovie({ ...m, genres: [] }))}>
                  <Poster path={m.poster_path} name={m.title} className="aspect-[2/3] w-full" />
                  <div className="p-2.5">
                    <div className="truncate text-sm font-medium text-zinc-100">{m.title}</div>
                    <div className="text-xs text-zinc-500">{m.release_date ? m.release_date.slice(0, 4) : "?"} · ★ {m.vote_average ? m.vote_average.toFixed(1) : "?"}</div>
                  </div>
                </button>
                <div className="border-t border-zinc-800 px-2.5 py-2"><Btn variant="outline" className="w-full" onClick={() => addExt(m)}>+ Ma liste</Btn></div>
              </div>
            ))}
          </div>
          <div className="mt-3 text-sm text-zinc-500">
            Vérifiez aussi <button onClick={() => goTo("providers")} className="text-amber-400 hover:underline">vos abonnements actifs</button>.
          </div>
        </div>
      ) : mode === "envies" ? (
        <div>
          <div className="mb-4 grid grid-cols-2 gap-2 rounded-xl border border-zinc-800 bg-zinc-900/40 p-3 sm:grid-cols-4">
            <select value={g.genre} onChange={(e) => setG({ ...g, genre: e.target.value })} className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200 outline-none focus:border-amber-500">
              <option value="all">Genre : tous</option>
              {GENRES.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
            <input type="number" placeholder="Durée max (min)" value={g.maxDur} onChange={(e) => setG({ ...g, maxDur: e.target.value })} className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200 outline-none focus:border-amber-500" />
            <select value={g.minTmdb} onChange={(e) => setG({ ...g, minTmdb: Number(e.target.value) })} className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200 outline-none focus:border-amber-500">
              <option value={0}>Note TMDB min</option>
              {[5, 6, 7, 8].map((n) => <option key={n} value={n}>{`≥ ${n}`}</option>)}
            </select>
            <select value={g.plat} onChange={(e) => setG({ ...g, plat: e.target.value })} className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200 outline-none focus:border-amber-500">
              <option value="all">Plateforme : toutes</option>
              {data.platforms.filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
          {filtered.length === 0 ? (
            <EmptyState icon="🎛️" title="Aucun film ne correspond à ces critères" sub="Assouplissez un filtre, ou actualisez les disponibilités." />
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
              {filtered.map((it) => (
                <div key={it.id} className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/60">
                  <button className="block w-full text-left" onClick={() => openDetail(it)}>
                    <Poster path={it.poster_path} name={it.title} className="aspect-[2/3] w-full" />
                    <div className="p-2.5">
                      <div className="truncate text-sm font-medium text-zinc-100">{it.title}</div>
                      <div className="text-xs text-zinc-500">{it.year} · {fmtRuntime(it.runtime)} · ★ {it.vote_average ? it.vote_average.toFixed(1) : "?"}</div>
                      <div className="text-[11px] text-emerald-400">{platformsFor(it, "flatrate").filter((p) => myIds.includes(p.provider_id)).map((p) => p.provider_name).join(", ")}</div>
                    </div>
                  </button>
                  <div className="border-t border-zinc-800 p-2"><Btn variant="outline" className="w-full" onClick={() => setPick(it)}>Choisir ce film</Btn></div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : mode === "best" ? (
        <div className="space-y-2">
          {[...filtered].sort((a, b) => b.score - a.score).slice(0, 10).map((it, i) => (
            <div key={it.id} className="flex items-center gap-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-2.5">
              <span className="w-6 text-center font-bold" style={{ color: GOLD }}>{i + 1}</span>
              <button onClick={() => openDetail(it)}><Poster path={it.poster_path} name={it.title} className="h-16 w-11 rounded" /></button>
              <div className="min-w-0 flex-1">
                <button onClick={() => openDetail(it)} className="truncate text-sm font-medium text-zinc-100 hover:text-amber-300">{it.title}</button>
                <div className="text-xs text-zinc-500">
                  {it.year} · {fmtRuntime(it.runtime)} · TMDB ★ {it.vote_average ? it.vote_average.toFixed(1) : "?"} · priorité {it.priority || 3}/5 · ajouté le {fmtDate(it.addedAt)}
                </div>
                <div className="text-[11px] text-emerald-400">{platformsFor(it, "flatrate").filter((p) => myIds.includes(p.provider_id)).map((p) => p.provider_name).join(", ")}</div>
              </div>
              <Btn variant="outline" onClick={() => setPick(it)}>Voir</Btn>
            </div>
          ))}
        </div>
      ) : (
        pick && (
          <div className="mx-auto max-w-xl overflow-hidden rounded-2xl border border-amber-600/30 bg-gradient-to-b from-zinc-900 to-zinc-950 shadow-xl">
            <div className="flex gap-4 p-5">
              <button onClick={() => openDetail(pick)}><Poster path={pick.poster_path} name={pick.title} className="h-56 w-40 rounded-xl" /></button>
              <div className="min-w-0 flex-1">
                <Badge className="bg-amber-500/15 text-amber-300">Suggestion du soir</Badge>
                <h3 className="mt-2 text-xl font-bold text-white">{pick.title}</h3>
                <div className="mt-1 text-sm text-zinc-400">
                  {pick.year} · {fmtRuntime(pick.runtime)} · TMDB ★ {pick.vote_average ? pick.vote_average.toFixed(1) : "?"} · priorité {pick.priority || 3}/5
                </div>
                <div className="mt-1 text-xs text-zinc-500">Genres : {(pick.genres || []).map((x) => x.name).join(", ") || "?"} · ajouté le {fmtDate(pick.addedAt)}</div>
                <div className="mt-2 text-sm text-emerald-400">
                  Disponible sur : {platformsFor(pick, "flatrate").filter((p) => myIds.includes(p.provider_id)).map((p) => p.provider_name).join(", ")}
                </div>
                <div className="mt-4 flex flex-wrap gap-2">
                  <Btn variant="gold" onClick={surprise}>🎲 Un autre film</Btn>
                  <Btn variant="outline" onClick={() => openDetail(pick)}>Voir la fiche</Btn>
                  <Btn variant="outline" onClick={() => markSeen(pick)}>Marquer comme vu</Btn>
                </div>
              </div>
            </div>
          </div>
        )
      )}

      {pick && mode !== "surprise" && (
        <div className="mt-6 mx-auto max-w-xl overflow-hidden rounded-2xl border border-amber-600/30 bg-zinc-900 p-5">
          <div className="flex gap-4">
            <button onClick={() => openDetail(pick)}><Poster path={pick.poster_path} name={pick.title} className="h-40 w-28 rounded-lg" /></button>
            <div className="min-w-0 flex-1">
              <h3 className="text-lg font-bold text-white">{pick.title}</h3>
              <div className="text-sm text-zinc-400">{pick.year} · {fmtRuntime(pick.runtime)} · ★ {pick.vote_average ? pick.vote_average.toFixed(1) : "?"} · priorité {pick.priority || 3}/5</div>
              <div className="text-xs text-zinc-500">Ajouté le {fmtDate(pick.addedAt)} · {(pick.genres || []).map((x) => x.name).join(", ")}</div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Btn variant="outline" onClick={() => openDetail(pick)}>Voir la fiche du film</Btn>
                <Btn variant="gold" onClick={() => markSeen(pick)}>Marquer comme vu</Btn>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ============================================================
   MES ABONNEMENTS
   ============================================================ */
function ProvidersPage({ data, setData, toast }) {
  const [name, setName] = useState("");
  const [pid, setPid] = useState("");
  const toggle = (id) => setData((d) => ({ ...d, platforms: d.platforms.map((p) => p.id === id ? { ...p, active: !p.active } : p) }));
  const addCustom = () => {
    const id = Number(pid);
    if (!name.trim() || !Number.isInteger(id) || id <= 0) { toast("Nom et identifiant TMDB numériques requis"); return; }
    if (data.platforms.some((p) => p.id === id)) { toast("Cette plateforme existe déjà"); return; }
    setData((d) => ({ ...d, platforms: [...d.platforms, { id, name: name.trim(), color: "#52525b", active: true }] }));
    setName(""); setPid("");
    toast("Plateforme ajoutée ✓");
  };
  const removeCustom = (id) => setData((d) => ({ ...d, platforms: d.platforms.filter((p) => p.id !== id) }));

  return (
    <div>
      <SectionTitle>Mes abonnements</SectionTitle>
      <p className="mb-4 max-w-2xl text-sm text-zinc-500">
        Activez les plateformes incluses dans vos abonnements. Elles déterminent les films marqués
        « Inclus (abonnement) » dans Ma liste, la matrice de disponibilité et la rubrique « Ce soir ? ».
        La location et l'achat ne sont jamais considérés comme inclus.
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {data.platforms.map((p) => (
          <div key={p.id} className="flex items-center gap-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
            <PlatformDot p={p} size="h-10 w-10" />
            <div className="min-w-0 flex-1">
              <div className="font-medium text-zinc-100">{p.name}</div>
              <div className="text-xs text-zinc-500">ID TMDB : {p.id}{p.active ? " · actif" : " · inactif"}</div>
            </div>
            <button
              onClick={() => toggle(p.id)}
              className={`relative h-6 w-11 rounded-full transition-colors ${p.active ? "bg-amber-500" : "bg-zinc-700"}`}
              title={p.active ? "Désactiver" : "Activer"}
            >
              <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${p.active ? "left-[22px]" : "left-0.5"}`} />
            </button>
            {!DEFAULT_PLATFORMS.some((d) => d.id === p.id) && (
              <Btn variant="danger" onClick={() => removeCustom(p.id)} title="Supprimer cette plateforme personnalisée">✕</Btn>
            )}
          </div>
        ))}
      </div>

      <div className="mt-6 max-w-xl rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
        <div className="mb-2 font-medium text-zinc-200">Ajouter une autre plateforme</div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Nom (ex. Arte, ADN…)" className="flex-1 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-200 outline-none focus:border-amber-500" />
          <input value={pid} onChange={(e) => setPid(e.target.value)} placeholder="ID fournisseur TMDB (nombre)" className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-200 outline-none focus:border-amber-500 sm:w-56" />
          <Btn variant="gold" onClick={addCustom}>Ajouter</Btn>
        </div>
        <div className="mt-2 text-xs text-zinc-600">
          L'identifiant est le « provider_id » TMDB du fournisseur pour la France (ex. Netflix = 8, Prime Video = 119).
          Il figure dans la réponse de l'API Watch Providers ; les plateformes détectées sur vos films apparaissent avec leur ID dans la fiche du film.
        </div>
      </div>
    </div>
  );
}

/* ============================================================
   MATRICE DE DISPONIBILITÉ
   ============================================================ */
function Matrix({ data, openDetail }) {
  const myIds = activeIds(data);
  const items = data.wishlist;
  const cols = data.platforms; // toutes, actives ou non

  const cell = (it, p) => {
    const av = it.avail;
    if (!av || !av.checked) return <span className="text-zinc-600" title="Non vérifié">–</span>;
    const inFlat = (av.providers.flatrate || []).some((x) => x.provider_id === p.id);
    if (inFlat) return <span className="text-emerald-400" title="Inclus dans un abonnement">✓</span>;
    const inRent = (av.providers.rent || []).some((x) => x.provider_id === p.id);
    if (inRent) return <span className="text-amber-400" title="Disponible à la location">L</span>;
    const inBuy = (av.providers.buy || []).some((x) => x.provider_id === p.id);
    if (inBuy) return <span className="text-sky-400" title="Disponible à l'achat">A</span>;
    return <span className="text-red-500/70" title="Pas de streaming inclus">✗</span>;
  };

  return (
    <div>
      <SectionTitle>Matrice de disponibilité ({items.length} film{items.length > 1 ? "s" : ""})</SectionTitle>
      <div className="mb-3 flex flex-wrap gap-3 text-xs text-zinc-500">
        <span><span className="text-emerald-400">✓</span> streaming inclus</span>
        <span><span className="text-red-500/70">✗</span> pas de streaming inclus</span>
        <span><span className="text-amber-400">L</span> location</span>
        <span><span className="text-sky-400">A</span> achat</span>
        <span>– non vérifié</span>
        <span className="text-zinc-600">Les plateformes actives chez vous sont sur fond doré.</span>
      </div>
      {items.length === 0 ? (
        <EmptyState icon="📊" title="Liste vide" sub="Ajoutez des films pour voir la matrice de disponibilité." />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-zinc-800">
          <table className="w-full min-w-[640px] border-collapse text-sm">
            <thead>
              <tr className="bg-zinc-900">
                <th className="sticky left-0 z-10 bg-zinc-900 px-3 py-2 text-left font-medium text-zinc-300">Film</th>
                {cols.map((p) => (
                  <th key={p.id} className={`px-2 py-2 text-center text-xs font-medium ${myIds.includes(p.id) ? "bg-amber-500/10 text-amber-300" : "text-zinc-400"}`}>
                    <div className="flex flex-col items-center gap-1">
                      <PlatformDot p={p} />
                      <span>{p.name}</span>
                      {myIds.includes(p.id) && <span className="text-[9px] uppercase tracking-wide text-amber-400">Abonné</span>}
                    </div>
                  </th>
                ))}
                <th className="px-3 py-2 text-left text-xs font-medium text-zinc-400">Dernière vérif.</th>
              </tr>
            </thead>
            <tbody>
              {items.map((it) => (
                <tr key={it.id} className="border-t border-zinc-800/70 hover:bg-zinc-900/50">
                  <td className="sticky left-0 z-10 bg-zinc-950 px-3 py-1.5">
                    <button onClick={() => openDetail(it)} className="flex items-center gap-2 text-left">
                      <Poster path={it.poster_path} name={it.title} className="h-10 w-7 rounded" />
                      <span>
                        <span className="block max-w-[180px] truncate text-zinc-200 hover:text-amber-300">{it.title}</span>
                        <span className="text-[11px] text-zinc-500">{it.year}</span>
                      </span>
                    </button>
                  </td>
                  {cols.map((p) => (
                    <td key={p.id} className="px-2 py-1.5 text-center">{cell(it, p)}</td>
                  ))}
                  <td className="px-3 py-1.5 text-xs text-zinc-500">{it.avail && it.avail.lastChecked ? fmtDateTime(it.avail.lastChecked) : "Non vérifié"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-xs text-zinc-600">
        Une plateforme absente des colonnes ? Ajoutez-la (avec son ID TMDB) depuis « Mes abonnements ».
      </p>
    </div>
  );
}

/* ============================================================
   IMPORTER MES FILMS
   ============================================================ */
function parseImportText(text) {
  const entries = [];
  for (let raw of text.split(/\r?\n/)) {
    raw = raw.trim();
    if (!raw) continue;
    if (/^(titre|title|film|name|movie|liste)\b/i.test(raw) && !/\d{4}/.test(raw)) continue; // en-tête
    let line = raw.includes("\t") ? raw.split("\t")[0] : raw;
    let title = line, year = null;
    const mParen = line.match(/^(.*?)[\(\[](\d{4})[\)\]]\s*$/);
    if (mParen) { title = mParen[1].trim().replace(/[,;:–\-]\s*$/, ""); year = Number(mParen[2]); }
    else {
      const parts = line.split(/[;,]/).map((s) => s.trim());
      if (parts.length > 1 && /^\d{4}$/.test(parts[parts.length - 1])) { year = Number(parts.pop()); title = parts.join(", ").trim(); }
      else {
        const mTail = line.match(/^(.*?)[,;\s\-–]+(\d{4})$/);
        if (mTail) { title = mTail[1].trim(); year = Number(mTail[2]); }
      }
    }
    title = title.replace(/^\s*(?:\d{1,4}[\.\)\-:\s]+|[-•*]\s+)/, "").replace(/^["']|["']$/g, "").trim();
    if (title) entries.push({ raw, title, year });
  }
  return entries;
}

function ImportView({ data, setData, toast, openDetail, apiKey }) {
  const [pasted, setPasted] = useState("");
  const [progress, setProgress] = useState(null); // {done,total}
  const [running, setRunning] = useState(false);
  const imp = data.import || null;

  const startImport = async (entries) => {
    if (!entries.length) { toast("Aucun titre détecté"); return; }
    setRunning(true);
    setProgress({ done: 0, total: entries.length });
    const pending = [], unknown = [];
    let imported = 0, duplicates = 0;
    const seenIds = new Set([...data.wishlist.map((w) => w.id), ...data.history.map((h) => h.id)]);
    const list = [...entries];
    const worker = async () => {
      while (list.length) {
        const e = list.shift();
        try {
          const params = { query: e.title, include_adult: "false", page: "1" };
          if (e.year) params.year = String(e.year);
          const d = await tmdbList("/search/movie", params, apiKey);
          const rs = d.results || [];
          const exact = rs.find((r) => norm(r.title) === norm(e.title) && (!e.year || Math.abs(Number((r.release_date || "0").slice(0, 4)) - e.year) <= 1));
          if (rs.length === 0) unknown.push(e);
          else if (exact) {
            if (seenIds.has(exact.id)) duplicates++;
            else {
              const det = await fetchDetails(exact.id, apiKey);
              const nm = normalizeMovie(det);
              seenIds.add(exact.id);
              setData((cur) => addToList(cur, nm).data);
              imported++;
            }
          } else {
            pending.push({ key: uid(), entry: e, candidates: rs.slice(0, 5) });
          }
        } catch (err) { unknown.push(e); }
        setProgress((p) => p ? { ...p, done: p.done + 1 } : p);
      }
    };
    // sauvegarde de la liste d'origine avant traitement
    setData((d) => ({ ...d, import: { raw: entries, pending: [], unknown: [], report: null, startedAt: new Date().toISOString() } }));
    await Promise.all([worker(), worker(), worker()]); // 3 requêtes simultanées max
    const report = { imported, duplicates, uncertain: pending.length, unknown: unknown.length, total: entries.length };
    setData((d) => ({
      ...d,
      import: { raw: entries, pending, unknown, report, startedAt: d.import ? d.import.startedAt : null },
      unknownImport: [...(d.unknownImport || []), ...unknown],
    }));
    setRunning(false); setProgress(null);
    toast(`Import terminé : ${imported} ajouté(s), ${pending.length} à valider, ${unknown.length} non identifié(s)`);
  };

  const onFile = (file) => {
    if (!file) return;
    if (/\.xlsx$/i.test(file.name)) {
      toast("XLSX non pris en charge dans le navigateur : exportez en CSV depuis Excel (Fichier → Enregistrer sous → CSV) puis importez le CSV.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result);
      let entries;
      if (/\.json$/i.test(file.name)) {
        try {
          const j = JSON.parse(text);
          const arr = Array.isArray(j) ? j : Array.isArray(j.movies) ? j.movies : null;
          if (!arr) { toast("JSON non reconnu : tableau attendu"); return; }
          entries = arr.map((x) => typeof x === "string"
            ? { raw: x, title: x, year: null }
            : { raw: JSON.stringify(x), title: x.title || x.titre || x.name || "", year: Number(x.year || x.annee || x.année || 0) || null }
          ).filter((e) => e.title);
        } catch (e) { toast("JSON invalide"); return; }
      } else {
        entries = parseImportText(text);
      }
      startImport(entries);
    };
    reader.readAsText(file);
  };

  const resolvePending = (key, choice) => {
    // choice: movie id TMDB, ou "skip"
    const p = (imp.pending || []).find((x) => x.key === key);
    if (!p) return;
    if (choice === "skip") {
      setData((d) => ({
        ...d,
        import: { ...d.import, pending: d.import.pending.filter((x) => x.key !== key), unknown: [...d.import.unknown, p.entry] },
        unknownImport: [...(d.unknownImport || []), p.entry],
      }));
      return;
    }
    fetchDetails(Number(choice), apiKey).then((det) => {
      const nm = normalizeMovie(det);
      setData((d) => {
        const r = addToList(d, nm);
        return {
          ...r.data,
          import: { ...d.import, pending: d.import.pending.filter((x) => x.key !== key) },
        };
      });
      toast(`« ${nm.title} » ajouté à Ma liste`);
    }).catch((e) => toast("Erreur TMDB : " + e.message));
  };

  return (
    <div>
      <SectionTitle>Importer mes films</SectionTitle>
      <p className="mb-4 max-w-2xl text-sm text-zinc-500">
        Importez un fichier CSV, TXT ou JSON, ou collez une liste de titres (un par ligne, « Titre (Année) » ou « Titre, Année »).
        Chaque titre est recherché sur TMDB, puis ajouté automatiquement à Ma liste (les films vus sont ignorés).
        Les correspondances incertaines sont soumises à votre validation, et la liste d'origine est conservée jusqu'à la fin de l'import.
      </p>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
          <div className="mb-2 font-medium text-zinc-200">Fichier</div>
          <input
            type="file" accept=".csv,.txt,.json,.xlsx"
            onChange={(e) => onFile(e.target.files && e.target.files[0])}
            className="w-full text-sm text-zinc-400 file:mr-3 file:rounded-lg file:border-0 file:bg-amber-500 file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-black hover:file:bg-amber-400"
          />
          <div className="mt-2 text-xs text-zinc-600">
            XLSX non lisible directement par le navigateur (compression ZIP) : exportez-le en CSV depuis Excel ou LibreOffice.
          </div>
        </div>
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
          <div className="mb-2 font-medium text-zinc-200">Copier-coller une liste</div>
          <textarea
            value={pasted} onChange={(e) => setPasted(e.target.value)} rows={5}
            placeholder={"Le Fabuleux Destin d'Amélie Poulain (2001)\nInception, 2010\nParasite"}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 p-2 text-sm text-zinc-200 outline-none focus:border-amber-500"
          />
          <div className="mt-2">
            <Btn variant="gold" disabled={running} onClick={() => startImport(parseImportText(pasted))}>Analyser et importer</Btn>
          </div>
        </div>
      </div>

      {running && progress && (
        <div className="mt-4">
          <div className="mb-1 text-sm text-zinc-400">Import en cours… {progress.done}/{progress.total} (3 requêtes simultanées max)</div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-800">
            <div className="h-full transition-all" style={{ width: `${Math.round((progress.done / progress.total) * 100)}%`, backgroundColor: GOLD }} />
          </div>
        </div>
      )}

      {imp && imp.report && (
        <div className="mt-6 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
          <div className="mb-2 font-medium text-zinc-200">Rapport d'importation</div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <StatCard label="Films importés" value={imp.report.imported} accent="#34d399" />
            <StatCard label="Doublons ignorés" value={imp.report.duplicates} />
            <StatCard label="Correspondances incertaines" value={imp.report.uncertain} accent="#fbbf24" />
            <StatCard label="Non identifiés" value={imp.report.unknown} accent="#f87171" />
          </div>
        </div>
      )}

      {imp && (imp.pending || []).length > 0 && (
        <div className="mt-6">
          <SectionTitle>Correspondances à valider ({imp.pending.length})</SectionTitle>
          <div className="space-y-3">
            {imp.pending.map((p) => (
              <div key={p.key} className="rounded-xl border border-amber-700/30 bg-zinc-900/60 p-3">
                <div className="text-sm text-zinc-200">
                  « {p.entry.title} »{p.entry.year ? ` (${p.entry.year})` : ""}
                  <span className="ml-2 text-xs text-zinc-500">ligne d'origine : {p.entry.raw}</span>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {p.candidates.map((c) => (
                    <button key={c.id} onClick={() => resolvePending(p.key, c.id)}
                      className="flex items-center gap-2 rounded-lg border border-zinc-700 px-2 py-1 text-left text-xs text-zinc-300 hover:border-amber-500">
                      <Poster path={c.poster_path} name={c.title} className="h-12 w-8 rounded" />
                      <span>{c.title} ({c.release_date ? c.release_date.slice(0, 4) : "?"}) · ★ {c.vote_average ? c.vote_average.toFixed(1) : "?"}</span>
                    </button>
                  ))}
                  <Btn variant="danger" onClick={() => resolvePending(p.key, "skip")}>Aucun → liste de correction</Btn>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {(imp && (imp.unknown || []).length > 0) || (data.unknownImport || []).length > 0 ? (
        <div className="mt-6">
          <SectionTitle>Liste de correction (non identifiés)</SectionTitle>
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 text-sm text-zinc-400">
            {((imp && imp.unknown) || []).concat(data.unknownImport || []).map((e, i) => (
              <div key={i} className="border-b border-zinc-800/60 py-1 last:border-0">« {e.title} »{e.year ? ` (${e.year})` : ""} <span className="text-xs text-zinc-600">— {e.raw}</span></div>
            ))}
          </div>
          <div className="mt-2 text-xs text-zinc-600">Corrigez l'orthographe et réimportez ces titres, ou ajoutez-les manuellement via la recherche.</div>
        </div>
      ) : null}
    </div>
  );
}

/* ============================================================
   PARAMÈTRES
   ============================================================ */
function SettingsView({ data, setData, toast }) {
  const [key, setKey] = useState(data.apiKey);
  const [test, setTest] = useState(null); // null | 'ok' | msg
  const [showPwa, setShowPwa] = useState(false);

  const saveKey = async () => {
    const k = key.trim();
    if (!k) { toast("Collez votre clé TMDB"); return; }
    setTest("...");
    try {
      const r = await fetch(`${TMDB_API}/configuration?api_key=${encodeURIComponent(k)}`);
      if (!r.ok) { setTest(r.status === 401 ? "Clé invalide (401)" : `Erreur TMDB (${r.status})`); return; }
      setData((d) => ({ ...d, apiKey: k }));
      setTest("ok");
      toast("Clé TMDB validée et enregistrée ✓");
    } catch (e) { setTest("Erreur réseau : " + e.message); }
  };

  const exportJson = () => {
    try {
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `bibliocine-export-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (e) { toast("Export impossible : " + e.message); }
  };
  const importJson = (file) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const j = JSON.parse(String(reader.result));
        if (!j || typeof j !== "object" || !("version" in j)) { toast("Fichier JSON BiblioCiné non reconnu"); return; }
        if (!window.confirm("Remplacer toutes les données actuelles par cette sauvegarde ?")) return;
        setData({ ...DEFAULT_DATA(), ...j });
        toast("Sauvegarde restaurée ✓");
      } catch (e) { toast("JSON invalide"); }
    };
    reader.readAsText(file);
  };
  const reset = () => {
    if (!window.confirm("Tout réinitialiser ? Liste, historique, classement et abonnements seront définitivement effacés.")) return;
    if (!window.confirm("Dernière confirmation : effacer définitivement toutes vos données locales ?")) return;
    try { localStorage.removeItem(LS_KEY); } catch (e) {}
    setData(DEFAULT_DATA());
    setKey(""); setTest(null);
    toast("Données réinitialisées");
  };

  return (
    <div className="space-y-6">
      <div>
        <SectionTitle>Paramètres</SectionTitle>
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
          <div className="mb-2 font-medium text-zinc-200">Clé API TMDB</div>
          <p className="mb-3 text-sm text-zinc-500">
            Créez un compte gratuit sur <span className="text-amber-400">themoviedb.org</span>, puis dans
            « Paramètres → API », demandez une clé « Developer » et collez la clé API (v3) ci-dessous.
            Elle reste stockée uniquement dans le localStorage de ce navigateur.
          </p>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input value={key} onChange={(e) => setKey(e.target.value)} placeholder="Clé API TMDB (v3)" className="flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-200 outline-none focus:border-amber-500" />
            <Btn variant="gold" onClick={saveKey}>Valider et enregistrer</Btn>
          </div>
          {test === "ok" && <div className="mt-2 text-sm text-emerald-400">✓ Clé valide</div>}
          {test && test !== "ok" && test !== "..." && <div className="mt-2 text-sm text-red-400">{test}</div>}
        </div>
      </div>

      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
        <div className="mb-3 font-medium text-zinc-200">Sauvegarde de mes données</div>
        <div className="flex flex-wrap gap-2">
          <Btn variant="outline" onClick={exportJson}>⬇ Exporter en JSON</Btn>
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-zinc-700 px-3 py-1.5 text-sm text-zinc-200 hover:border-amber-500 hover:text-amber-300">
            ⬆ Importer une sauvegarde JSON
            <input type="file" accept=".json" className="hidden" onChange={(e) => importJson(e.target.files && e.target.files[0])} />
          </label>
          <Btn variant="danger" onClick={reset}>Réinitialiser toutes les données</Btn>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 text-xs text-zinc-500 sm:grid-cols-4">
          <span>Version des données : v{data.version}</span>
          <span>{data.wishlist.length} film(s) à regarder</span>
          <span>{data.history.length} film(s) vus</span>
          <span>Sauvegarde : automatique (localStorage)</span>
        </div>
      </div>

      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
        <button onClick={() => setShowPwa((s) => !s)} className="flex w-full items-center justify-between font-medium text-zinc-200">
          📱 Installation PWA sur iPhone (Safari) et déploiement gratuit
          <span>{showPwa ? "−" : "+"}</span>
        </button>
        {showPwa && (
          <div className="mt-3 space-y-3 text-sm text-zinc-400">
            <p>
              Pour installer l'app sur l'écran d'accueil iPhone : ouvrez l'application en HTTPS, puis dans Safari
              « Partager → Sur l'écran d'accueil ». En mode standalone, la barre d'adresse disparaît.
              Les fonctions TMDB nécessitent une connexion Internet ; vos données restent dans le localStorage.
            </p>
            <p className="text-zinc-500">Pour publier gratuitement, déployez le build React sur GitHub Pages ou Cloudflare Pages (HTTPS fourni), en ajoutant :</p>
            <div>
              <div className="mb-1 text-xs font-semibold text-zinc-400">manifest.json</div>
              <pre className="overflow-x-auto rounded-lg bg-zinc-950 p-3 text-[11px] leading-4 text-zinc-300">{`{
  "name": "BiblioCiné",
  "short_name": "BiblioCiné",
  "start_url": ".",
  "display": "standalone",
  "background_color": "#09090b",
  "theme_color": "#d4af37",
  "icons": [
    { "src": "icon-192.png", "sizes": "192x192", "type": "image/png" },
    { "src": "icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any maskable" }
  ]
}`}</pre>
            </div>
            <div>
              <div className="mb-1 text-xs font-semibold text-zinc-400">sw.js (cache des ressources statiques, mise à jour par version)</div>
              <pre className="overflow-x-auto rounded-lg bg-zinc-950 p-3 text-[11px] leading-4 text-zinc-300">{`const CACHE = "bibliocine-v1";
const ASSETS = ["./", "./index.html", "./manifest.json", "./icon-192.png", "./icon-512.png"];
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) =>
    Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.hostname.includes("themoviedb.org") || url.hostname.includes("youtube.com")) return; // réseau direct
  e.respondWith(
    fetch(e.request).then((r) => {
      const copy = r.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
      return r;
    }).catch(() => caches.match(e.request))
  );
});`}</pre>
            </div>
            <p className="text-xs text-zinc-600">
              Incrémentez « bibliocine-v1 » à chaque publication : le nouveau service worker remplace l'ancien cache.
              Les appels TMDB restent toujours en réseau direct (jamais mis en cache par le SW).
            </p>
          </div>
        )}
      </div>

      <div className="text-xs text-zinc-600">
        BiblioCiné utilise l'API TMDB mais n'est ni approuvée ni certifiée par TMDB. Données personnelles stockées
        localement dans votre navigateur uniquement.
      </div>
    </div>
  );
}

/* ============================================================
   ONBOARDING (clé TMDB)
   ============================================================ */
function Onboarding({ onSaved }) {
  const [k, setK] = useState("");
  const [msg, setMsg] = useState(null);
  const save = async () => {
    if (!k.trim()) return;
    setMsg("Vérification…");
    try {
      const r = await fetch(`${TMDB_API}/configuration?api_key=${encodeURIComponent(k.trim())}`);
      if (!r.ok) { setMsg(r.status === 401 ? "Clé invalide. Vérifiez votre clé API (v3)." : `Erreur TMDB (${r.status})`); return; }
      onSaved(k.trim());
    } catch (e) { setMsg("Erreur réseau : " + e.message); }
  };
  return (
    <div className="mx-auto flex min-h-[70vh] max-w-xl flex-col items-center justify-center px-4 text-center">
      <div className="text-5xl">🎬</div>
      <h1 className="mt-4 text-3xl font-bold text-white">Bienvenue dans <span style={{ color: GOLD }}>BiblioCiné</span></h1>
      <p className="mt-3 text-sm leading-relaxed text-zinc-400">
        Votre gestionnaire personnel de films : liste à regarder, disponibilités streaming en France,
        historique de visionnage et classement personnel. Toutes vos données restent dans votre navigateur.
      </p>
      <div className="mt-6 w-full rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5 text-left">
        <div className="font-medium text-zinc-200">Étape unique : votre clé API TMDB (gratuite)</div>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-zinc-400">
          <li>Créez un compte sur <span className="text-amber-400">themoviedb.org</span></li>
          <li>Allez dans « Paramètres → API » et choisissez « Developer »</li>
          <li>Copiez la « Clé API (v3) » et collez-la ci-dessous</li>
        </ol>
        <div className="mt-4 flex flex-col gap-2 sm:flex-row">
          <input value={k} onChange={(e) => setK(e.target.value)} placeholder="Clé API TMDB (v3)"
            className="flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-200 outline-none focus:border-amber-500" />
          <Btn variant="gold" onClick={save}>Commencer</Btn>
        </div>
        {msg && <div className="mt-2 text-sm text-zinc-400">{msg}</div>}
        <div className="mt-3 text-xs text-zinc-600">
          La clé reste dans le localStorage de votre navigateur. Aucune donnée personnelle n'est envoyée ailleurs.
          Sans clé, aucune information TMDB ne peut être affichée (aucune donnée fictive n'est utilisée).
        </div>
      </div>
    </div>
  );
}

/* ============================================================
   APPLICATION PRINCIPALE
   ============================================================ */
const NAV = [
  ["dashboard", "Tableau de bord", "🏠"],
  ["list", "Ma liste", "🍿"],
  ["categories", "Catégories", "🗂️"],
  ["history", "Films vus", "✅"],
  ["ranking", "Mon classement", "🏆"],
  ["tonight", "Ce soir ?", "🌙"],
  ["discover", "Découvrir", "✨"],
  ["providers", "Mes abonnements", "📺"],
  ["matrix", "Disponibilités", "📊"],
  ["import", "Importer", "📥"],
  ["search", "Rechercher", "🔍"],
  ["settings", "Paramètres", "⚙️"],
];

export default function App() {
  const [data, setData] = useState(loadData);
  const [view, setView] = useState("dashboard");
  const [detail, setDetail] = useState(null);
  const [toasts, setToasts] = useState([]);

  const toast = useCallback((msg) => {
    const id = uid();
    setToasts((t) => [...t, { id, msg }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3200);
  }, []);

  useEffect(() => { saveData(data); }, [data]);

  // Actualisation automatique des disponibilités (> 24 h) à l'ouverture
  const bootRef = useRef(false);
  useEffect(() => {
    if (bootRef.current || !data.apiKey) return;
    bootRef.current = true;
    refreshAvailabilities(data, setData, data.apiKey, false).then((n) => {
      if (n > 0) toast(`${n} disponibilité(s) mise(s) à jour`);
    });
  }, [data.apiKey]);

  const openDetail = useCallback((m) => setDetail(m), []);
  const goTo = setView;

  if (!data.apiKey) {
    return (
      <div className="min-h-screen bg-zinc-950 text-zinc-100">
        <Onboarding onSaved={(k) => setData((d) => ({ ...d, apiKey: k }))} />
      </div>
    );
  }

  const props = { data, setData, toast, openDetail, apiKey: data.apiKey, goTo };

  return (
    <div className="min-h-screen bg-zinc-950 pb-10 text-zinc-100">
      <header className="sticky top-0 z-40 border-b border-zinc-800 bg-zinc-950/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-col gap-1 px-3 py-2 sm:px-5">
          <div className="flex items-center justify-between">
            <button onClick={() => setView("dashboard")} className="text-xl font-bold tracking-tight">
              <span style={{ color: GOLD }}>Biblio</span><span className="text-white">Ciné</span>
            </button>
            <div className="flex items-center gap-3 text-xs text-zinc-500">
              <span className="hidden sm:inline">🍿 {data.wishlist.length} · ✅ {data.history.length}</span>
              <Btn variant="ghost" onClick={() => setView("settings")} title="Paramètres">⚙️</Btn>
            </div>
          </div>
          <nav className="-mx-1 flex gap-1 overflow-x-auto pb-1" style={{ scrollbarWidth: "none" }}>
            {NAV.map(([k, label, icon]) => (
              <button
                key={k}
                onClick={() => setView(k)}
                className={`shrink-0 whitespace-nowrap rounded-lg px-3 py-1.5 text-sm transition-colors ${
                  view === k ? "font-semibold text-black" : "text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100"
                }`}
                style={view === k ? { backgroundColor: GOLD } : {}}
              >
                <span className="mr-1">{icon}</span>{label}
              </button>
            ))}
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-3 py-6 sm:px-5">
        {view === "dashboard" && <Dashboard {...props} />}
        {view === "list" && <MyList {...props} />}
        {view === "categories" && <Categories {...props} />}
        {view === "history" && <HistoryView {...props} />}
        {view === "ranking" && <Ranking {...props} />}
        {view === "tonight" && <Tonight {...props} />}
        {view === "discover" && <Discover {...props} />}
        {view === "providers" && <ProvidersPage {...props} />}
        {view === "matrix" && <Matrix {...props} />}
        {view === "import" && <ImportView {...props} />}
        {view === "search" && <SearchView {...props} />}
        {view === "settings" && <SettingsView {...props} />}
      </main>

      {detail && (
        <MovieDetail
          movie={detail}
          data={data} setData={setData} toast={toast} apiKey={data.apiKey}
          onClose={() => setDetail(null)}
        />
      )}
      <Toast toasts={toasts} />
    </div>
  );
}
