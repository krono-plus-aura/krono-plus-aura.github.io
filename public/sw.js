// Service hors ligne de KRONO+.
// FICHIER GÉNÉRÉ par scripts/sync-app-from-tariff-base.mjs depuis scripts/sw-modele.js. Ne pas modifier à la main.
// Safari : ne jamais rejouer depuis le cache un document obtenu par redirection.
const CACHE = "krono-v4-2026-09-02-r12-55b46e04d55c";
const FILES = ["manifest.webmanifest","icon-192.png","icon-512.png","icon-maskable-512.png","apple-touch-icon.png","assets/icons.svg","assets/fonts/geist.woff2","assets/sncf-ter-aura.svg","assets/film-scene17.js","assets/recalage16/quai.webp","assets/recalage16/suivi-film.json","assets/lignes.js","assets/lignes/clair/geneve-valence-ville.webp","assets/lignes/clair/lyon-annecy.webp","assets/lignes/clair/lyon-chambery-culoz.webp","assets/lignes/clair/lyon-chambery-saint-andre-le-gaz.webp","assets/lignes/clair/lyon-clermont-ferrand.webp","assets/lignes/clair/lyon-geneve.webp","assets/lignes/clair/lyon-grenoble.webp","assets/lignes/clair/lyon-valence-ville.webp","assets/lignes/sombre/geneve-valence-ville.webp","assets/lignes/sombre/lyon-annecy.webp","assets/lignes/sombre/lyon-chambery-culoz.webp","assets/lignes/sombre/lyon-chambery-saint-andre-le-gaz.webp","assets/lignes/sombre/lyon-clermont-ferrand.webp","assets/lignes/sombre/lyon-geneve.webp","assets/lignes/sombre/lyon-grenoble.webp","assets/lignes/sombre/lyon-valence-ville.webp","tarifs-base-2026-09-02-r12.json"];
// Films : un seul gardé, dans la version choisie par l'appareil. La page le confie dès la première lecture.
const VIDEOS = ["assets/recalage16/film-valide.mp4","assets/recalage16/film-720.mp4"];
// Empreinte de chaque film : une mise à jour ne reprend le film gardé que s'il n'a pas changé.
const FILM_VERSIONS = {"assets/recalage16/film-valide.mp4":"a58c43db79e2","assets/recalage16/film-720.mp4":"0ec296a350a4"};
// Page de l'application (adresse d'installation des agents), gardée dès l'installation : une seule ouverture avec Internet suffit.
const SHELL = './app.html';
// Autres pages du site gardées pour le hors ligne : l'accueil (qui ouvre l'appli) et le tableau des tarifs.
const PAGES = ['./index.html', './tarifs.html'];
// Réseau trop lent : la page gardée s'ouvre, la nouvelle version est enregistrée pour la fois suivante.
const NETWORK_TIMEOUT_MS = 3500;
const abs = p => new URL(p, self.location.href).href;
// « / » et « /index.html » sont le même fichier : une seule place dans le cache.
const pageKey = url => url === abs('./') ? abs('./index.html') : url;
const pageURLs = new Set([SHELL, ...PAGES].map(abs));
// Caches de cette version de l'appli ; ceux de l'ancienne appli (avant le film) commencent seulement par « krono- ».
const PREFIX = 'krono-v4-';
function safe(response) {
  return response && response.ok && !response.redirected && response.type !== 'opaque' && response.type !== 'opaqueredirect';
}
const keep = (event, promise) => { const p = promise.catch(() => {}); try { event.waitUntil(p); } catch (_) {} };
const isHtml = response => (response.headers.get('content-type') || '').includes('text/html');
const download = path => fetch(new Request(path, {cache: 'reload', redirect: 'error'}));
// Page bien reçue de KRONO+, et non une page d'erreur ou de connexion Wi-Fi renvoyée à sa place (gardée, elle remplacerait l'appli).
const MARKS = new Map([[abs(SHELL), 'id="tariff-data"']]);
async function ours(response, url) {
  if (!safe(response) || !isHtml(response)) return false;
  try { return (await response.clone().text()).includes(MARKS.get(url) || 'KRONO'); } catch (_) { return false; }
}
// Fichier de l'appli (script, image, police, film) : jamais une page HTML reçue à sa place.
const fileOk = response => safe(response) && !isHtml(response);
// Film gardé avec son empreinte : un film remplacé sur le site est retéléchargé une fois.
const FILM_HEADER = 'X-Krono-Film';
const withVersion = (path, response) => {
  const headers = new Headers(response.headers);
  headers.set(FILM_HEADER, FILM_VERSIONS[path] || '');
  return new Response(response.body, {status: response.status, statusText: response.statusText, headers});
};

// Progression de l'installation, envoyée aux pages ouvertes : sur ordinateur, la barre du K+ la suit.
// Sans effet si aucune page ne l'écoute ; une erreur d'envoi n'empêche jamais l'installation.
const announce = async (done, total) => {
  try {
    for (const client of await self.clients.matchAll({includeUncontrolled: true, type: 'window'})) client.postMessage({type: 'installation', done, total});
  } catch (_) {}
};

self.addEventListener('install', event => event.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  const total = FILES.length + 1 + VIDEOS.length + PAGES.length;
  let done = 0;
  const step = () => { done += 1; announce(done, total); };
  // Page de l'appli et fichiers indispensables : tous reçus, sinon la nouvelle version ne s'installe pas. L'ancienne
  // reste alors en place, complète, et la mise à jour est retentée à l'ouverture suivante (réseau coupé dans un tunnel…).
  // Rien n'est effacé en cas d'échec : la copie incomplète est remplacée au nouvel essai, puis retirée à la mise à jour réussie.
  const results = await Promise.allSettled([
    ...FILES.map(async path => {
      try {
        const response = await download(path);
        if (!fileOk(response)) throw new Error(`Fichier non reçu : ${path}`);
        await cache.put(abs(path), response);
      } finally { step(); }
    }),
    (async () => {
      try {
        const response = await download(SHELL);
        if (!(await ours(response, abs(SHELL)))) throw new Error("Page de l'application non reçue");
        await cache.put(abs(SHELL), response);
      } finally { step(); }
    })(),
  ]);
  const failure = results.find(result => result.status === 'rejected');
  if (failure) throw failure.reason;
  await Promise.allSettled([
    // Le film déjà gardé par la version précédente est repris s'il est identique : pas de nouveau téléchargement.
    ...VIDEOS.map(async path => {
      try {
        const previous = await caches.match(abs(path));
        if (safe(previous) && previous.headers.get(FILM_HEADER) === FILM_VERSIONS[path]) await cache.put(abs(path), previous);
      } finally { step(); }
    }),
    // L'accueil et le tableau des tarifs : utiles hors ligne, mais jamais bloquants.
    ...PAGES.map(async path => {
      try {
        const response = await download(path);
        if (await ours(response, abs(path))) await cache.put(abs(path), response);
      } finally { step(); }
    }),
  ]);
  await self.skipWaiting();
})()));

self.addEventListener('activate', event => event.waitUntil((async () => {
  // Seules les versions précédentes de cette appli sont effacées ici. Le cache de l'ancienne appli reste
  // tant qu'elle peut encore être ouverte : la nouvelle page demande son effacement une fois affichée.
  for (const key of await caches.keys()) {
    if (key.startsWith(PREFIX) && key !== CACHE) await caches.delete(key);
  }
  await self.clients.claim();
})()));

self.addEventListener('message', event => {
  const data = event.data || {};
  // Nouvelle page bien ouverte : le cache de l'ancienne appli ne sert plus.
  if (data.type === 'nettoyage') {
    event.waitUntil(caches.keys().then(keys => Promise.all(
      keys.filter(key => key.startsWith('krono-') && !key.startsWith(PREFIX)).map(key => caches.delete(key)),
    )).catch(() => {}));
    return;
  }
  // La page transmet le film qu'elle vient de télécharger : aucun second téléchargement.
  if (data.type !== 'film' || !VIDEOS.includes(data.path) || !(data.blob instanceof Blob) || !data.blob.size) return;
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    if (!(await cache.match(abs(data.path)))) {
      await cache.put(abs(data.path), new Response(data.blob, {headers: {'Content-Type': 'video/mp4', 'Content-Length': String(data.blob.size), [FILM_HEADER]: FILM_VERSIONS[data.path] || ''}}));
    }
    // Un seul film gardé : l'autre version libère sa place, seulement une fois ce film bien enregistré
    // (téléphone plein : l'enregistrement échoue et l'ancien film reste disponible hors connexion).
    for (const other of VIDEOS) if (other !== data.path) await cache.delete(abs(other));
  })().catch(() => {}));
});

// Toujours revalidée auprès du serveur : une page gardée par le navigateur (jusqu'à 10 min chez GitHub)
// ne doit ni s'afficher ni remplacer la page enregistrée juste après une mise à jour (tarifs).
const fresh = request => fetch(request, {cache: 'no-cache'})
  .catch(error => error instanceof TypeError && navigator.onLine !== false ? fetch(request) : Promise.reject(error));

self.addEventListener('fetch', event => {
  const request = event.request, url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || request.headers.has('range')) return;
  const canonical = new URL(url.pathname, url.origin).href;
  if (request.mode === 'navigate') {
    const key = pageKey(canonical);
    // Les autres adresses et l'authentification suivent la navigation normale du navigateur.
    if (!pageURLs.has(key)) return;
    const opened = caches.open(CACHE);
    const network = fresh(request);
    // Enregistrement déclaré tout de suite (Safari refuse un waitUntil tardif), même si la réponse vient du cache.
    // La copie est faite avant que la page ne lise la réponse.
    event.waitUntil(network.then(async response => {
      const copy = response.clone();
      if (await ours(copy, key)) await (await opened).put(key, copy);
    }).catch(() => {}));
    event.respondWith((async () => {
      const late = new Promise(resolve => setTimeout(resolve, NETWORK_TIMEOUT_MS, 'late'));
      const first = await Promise.race([network.catch(() => 'offline'), late]);
      // Réponse correcte du serveur : affichée. Erreur (GitHub en panne, Wi-Fi sans Internet qui redirige) : page gardée.
      if (first !== 'late' && first !== 'offline' && safe(first)) return first;
      const cache = await opened;
      const saved = (await cache.match(key)) || (await cache.match(abs(SHELL)));
      return safe(saved) ? saved : network;
    })());
    return;
  }
  const same = p => abs(p) === canonical;
  if (VIDEOS.some(same) || FILES.some(same)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const saved = await cache.match(canonical);
      if (safe(saved)) return saved;
      // Film : toujours revalidé auprès du serveur, pour ne jamais garder un film remplacé depuis.
      const video = VIDEOS.find(same);
      const response = await fetch(request, video ? {cache: 'no-cache'} : undefined);
      // Absent du cache (installation interrompue, film pas encore confié) : gardé au passage.
      if (fileOk(response)) keep(event, cache.put(canonical, video ? withVersion(video, response.clone()) : response.clone()));
      return response;
    })());
    return;
  }
  // Autre fichier du site (par exemple l'ancienne appli encore ouverte pendant la mise à jour) :
  // réseau d'abord, puis tout cache encore présent, pour qu'elle continue de fonctionner hors connexion.
  event.respondWith(fetch(request).catch(async error => {
    const old = await caches.match(request, {ignoreSearch: true});
    if (old) return old;
    throw error;
  }));
});
