import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const [app, fallback, manifestText, serviceWorker, workerTemplate, baseText, workflow, tariffWorkflow, home, tariffTable] = await Promise.all([
  read("public/app.html"),
  read("public/tarifs-secours.css"),
  read("public/manifest.webmanifest"),
  read("public/sw.js"),
  read("scripts/sw-modele.js"),
  read("public/tarifs-base.json"),
  read(".github/workflows/publication.yml"),
  read(".github/workflows/mise-a-jour-tarifs.yml"),
  read("public/index.html"),
  read("public/tarifs.html"),
]);
const manifest = JSON.parse(manifestText);
const data = JSON.parse(baseText);
const buildId = `${data.meta.version}-r${data.meta.revision}`;
const tariffDocument = `/tarifs-base-${buildId}.json`;
const cacheName = serviceWorker.match(/const CACHE = "([^"]+)";/)?.[1];
const offlineFiles = JSON.parse(serviceWorker.match(/const FILES = (\[[^\]]*\]);/)[1]);
const films = JSON.parse(serviceWorker.match(/const VIDEOS = (\[[^\]]*\]);/)[1]);
const filmVersions = JSON.parse(serviceWorker.match(/const FILM_VERSIONS = (\{[^}]*\});/)[1]);
const filmHeader = (path) => ({ "X-Krono-Film": filmVersions[path] });

test("la base tarifaire reste la source unique", async () => {
  const embedded = app.match(/<script id="tariff-data" type="application\/json">([\s\S]*?)<\/script>/);
  assert.ok(embedded, "La copie locale générée des tarifs est absente");
  assert.deepEqual(JSON.parse(embedded[1]), data, "La copie locale doit reproduire exactement tarifs-base.json");
  assert.deepEqual(JSON.parse(await read(`public${tariffDocument}`)), data);
  assert.doesNotMatch(app, /fetch\([^)]*tarifs-base/, "Le premier affichage ne doit jamais attendre le réseau");
  assert.match(app, /"Tarifs TER "\+DATA\.meta\.year/, "L'année affichée suit la base tarifaire");
  assert.match(fallback, /FICHIER GÉNÉRÉ — source unique : \/tarifs-base\.json/);
  // Cohérence interne plutôt que des nombres gravés : ajouter une gare ou un
  // profil un jour ne doit pas faire échouer la publication d'une hausse de tarifs.
  assert.equal(data.profiles.length, data.meta.profileCount);
  const gares = data.stations.length;
  assert.equal(Object.keys(data.pairs).length, (gares * (gares - 1)) / 2,
    "Toutes les relations symétriques entre gares doivent être présentes");
  assert.equal(data.profiles.filter(({ travelerType }) => travelerType === "adult").length +
    data.profiles.filter(({ travelerType }) => travelerType === "child").length, data.profiles.length,
    "Tout profil doit être rattaché à un adulte ou à un enfant");
});

test("l'appli déjà installée par les agents garde son identité (aucune réinstallation)", async () => {
  assert.equal(manifest.id, "/app.html");
  assert.equal(manifest.start_url, "/app.html");
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.short_name, "KRONO+");
  for (const { src } of [...manifest.icons, ...(manifest.screenshots || [])]) await readFile(new URL(`../public${src}`, import.meta.url));
  assert.match(app, /<link rel="apple-touch-icon" href="\/apple-touch-icon\.png"\/>/);
  assert.match(app, /sw\.register\('\/sw\.js',\{scope:'\/',updateViaCache:'none'\}\)/,
    "Même adresse et même portée que le service hors ligne de l'appli déjà installée");
  assert.match(home, /url=\/app\.html/);
  assert.match(home, /location\.replace\("\/app\.html"\)/);
});

test("une mise à jour ne recharge jamais l'appli pendant un calcul", () => {
  // Rechargement seulement pendant le K+ ou quand l'appli passe en arrière-plan.
  assert.match(app, /if\(!\$\('splash'\)\.classList\.contains\('out'\)\|\|document\.hidden\)reloadNow\(\);else updatePending=true/);
  assert.match(app, /if\(screen\.classList\.contains\('is-result'\)\|\|openSheet\|\|busy\)\{updatePending=true;return\}/);
  assert.match(app, /postMessage\(\{type:'nettoyage'\}\)/, "La nouvelle page demande l'effacement du cache de l'ancienne appli");
});

test("le service hors ligne est généré depuis son modèle et complet", async () => {
  assert.ok(new RegExp(`^krono-v4-${buildId}-[a-f0-9]{12}$`).test(cacheName), `Nom de cache inattendu : ${cacheName}`);
  assert.match(workerTemplate, /FICHIER MODÈLE/);
  assert.doesNotMatch(serviceWorker, /FICHIER MODÈLE/);
  assert.ok(offlineFiles.includes(tariffDocument.slice(1)));
  assert.ok(offlineFiles.includes("assets/lignes.js"), "La logique des lignes doit rester disponible hors connexion");
  // Écran du choix de ligne : les 16 bandeaux (clair et sombre) sont gardés dès l'installation.
  const lignes = JSON.parse(await read("gestion-tarifs/lignes-2027.json")).lines.map(({ id }) => id);
  for (const id of lignes) for (const theme of ["clair", "sombre"]) {
    assert.ok(offlineFiles.includes(`assets/lignes/${theme}/${id}.webp`), `Bandeau absent du hors ligne : ${theme}/${id}`);
  }
  for (const path of [...offlineFiles, ...films]) await readFile(new URL(`../public/${path}`, import.meta.url));
  assert.match(app, /assets\/recalage16\/film-720\.mp4|film-scene17\.js/);
  const scene = await read("public/assets/film-scene17.js");
  for (const film of films) assert.ok(scene.includes(`'${film}'`), `La page doit transmettre le film sous l'adresse ${film}`);
});

test("le nom du cache change dès que l'appli change, et seulement alors", async () => {
  const directory = await mkdtemp(join(tmpdir(), "krono-cache-"));
  try {
    for (const folder of ["public", "scripts"]) await cp(new URL(`../${folder}`, import.meta.url), join(directory, folder), { recursive: true });
    const sync = () => {
      const result = spawnSync("node", ["scripts/sync-app-from-tariff-base.mjs"], { cwd: directory, encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr || result.stdout);
      return readFile(join(directory, "public/sw.js"), "utf8").then((text) => text.match(/const CACHE = "([^"]+)";/)[1]);
    };
    const first = await sync();
    assert.equal(first, cacheName, "La synchronisation doit être idempotente");
    const page = join(directory, "public/app.html");
    await writeFile(page, (await readFile(page, "utf8")).replace("</body>", "<!-- retouche -->\n</body>"));
    assert.notEqual(await sync(), first, "Une modification de l'appli doit renouveler le cache hors ligne");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// Banc d'essai : le service hors ligne tourne dans un bac à sable avec un faux réseau et un faux cache.
function workerBench() {
  const origin = "https://krono.test";
  const normalize = (input, ignoreSearch = true) => {
    const url = new URL(typeof input === "string" ? input : input.url, `${origin}/sw.js`);
    if (ignoreSearch) url.search = "";
    return url.href;
  };
  class WorkerRequest {
    constructor(input, init = {}) {
      this.url = new URL(typeof input === "string" ? input : input.url, `${origin}/sw.js`).href;
      this.method = init.method ?? input?.method ?? "GET";
      this.mode = init.mode ?? input?.mode ?? "cors";
      this.headers = new Headers(init.headers ?? {});
    }
  }
  class MemoryCache {
    entries = new Map();
    async put(request, response) { this.entries.set(normalize(request), response.clone()); }
    async match(request) { return this.entries.get(normalize(request))?.clone(); }
    async delete(request) { return this.entries.delete(normalize(request)); }
    async keys() { return [...this.entries.keys()].map((url) => new WorkerRequest(url)); }
  }
  const buckets = new Map();
  const caches = {
    async open(name) {
      if (!buckets.has(name)) buckets.set(name, new MemoryCache());
      return buckets.get(name);
    },
    async keys() { return [...buckets.keys()]; },
    async delete(name) { return buckets.delete(name); },
    async match(request) {
      for (const cache of buckets.values()) {
        const response = await cache.match(request);
        if (response) return response;
      }
    },
  };
  const handlers = {};
  // Messages envoyés aux pages ouvertes (avancement de l'installation).
  const posted = [];
  const net = { mode: "online", calls: 0, pages: { "/app.html": app, "/index.html": home, "/": home, "/tarifs.html": tariffTable } };
  const html = { "content-type": "text/html; charset=utf-8" };
  const fetch = async (request) => {
    net.calls++;
    const path = new URL(request.url).pathname;
    if (net.mode === "offline") throw new TypeError("Réseau indisponible");
    // Coupure en plein téléchargement (tunnel) : seuls certains fichiers n'arrivent pas.
    if (net.broken?.(path)) throw new TypeError("Coupure réseau");
    // Wi-Fi à bord pas encore connecté : une page de connexion répond à la place de chaque adresse.
    if (net.mode === "portal") return new Response("<html><body>Connexion au Wi-Fi à bord</body></html>", { status: 200, headers: html });
    // Réseau très lent : la réponse finit par échouer bien après le délai d'attente de l'appli.
    if (net.mode === "slow") return new Promise((_, reject) => setTimeout(() => reject(new TypeError("Trop lent")), 150));
    if (net.mode === "error") return new Response("Service indisponible", { status: 503, headers: html });
    if (path in net.pages) return new Response(net.pages[path], { status: 200, headers: html });
    return new Response(`fichier ${path}`, { status: 200 });
  };
  const navigator = { get onLine() { return net.mode !== "offline"; } };
  runInNewContext(serviceWorker, {
    self: { location: { href: `${origin}/sw.js`, origin }, clients: { claim: async () => {}, matchAll: async () => [{ postMessage: (data) => posted.push(data) }] }, skipWaiting: async () => {}, addEventListener(type, handler) { handlers[type] = handler; } },
    caches, fetch, navigator, Request: WorkerRequest, Response, Headers, Blob, URL, Set, Promise, Error, TypeError, console,
    // Délai réseau raccourci pour le test (3,5 s dans l'appli).
    setTimeout: (fn, ms, ...args) => setTimeout(fn, Math.min(ms, 30), ...args),
  });
  const background = [];
  const event = (extra = {}) => ({ waitUntil(task) { background.push(task); }, ...extra });
  const request = (path, init) => new WorkerRequest(path, init);
  const through = async (req) => {
    let response;
    handlers.fetch(event({ request: req, respondWith(task) { response = task; } }));
    await Promise.resolve();
    return response;
  };
  return { origin, buckets, caches, handlers, net, background, event, request, through, posted };
}

test("le service hors ligne sert l'appli dans toutes les situations réseau", async () => {
  const bench = workerBench();
  const { buckets, handlers, net, background, event, request, through } = bench;
  // Film déjà gardé par une version précédente de la nouvelle appli : repris sans téléchargement s'il est identique.
  (await bench.caches.open("krono-v4-ancienne")).put(`${bench.origin}/${films[1]}`, new Response("film déjà gardé", { headers: filmHeader(films[1]) }));
  // Film remplacé depuis sur le site : l'ancien n'est pas repris, le nouveau sera téléchargé une fois.
  (await bench.caches.open("krono-v4-ancienne")).put(`${bench.origin}/${films[0]}`, new Response("ancien film", { headers: { "X-Krono-Film": "ancienne" } }));
  let install;
  handlers.install(event({ waitUntil(task) { install = task; } }));
  await install;
  const cache = buckets.get(cacheName);
  assert.ok(cache, "Le cache de cette version doit être créé");
  for (const path of [...offlineFiles, "app.html", "index.html", "tarifs.html"]) assert.ok(await cache.match(`/${path}`), `Absent du cache : ${path}`);
  assert.equal(await (await cache.match(`/${films[1]}`)).text(), "film déjà gardé");
  assert.equal(await cache.match(`/${films[0]}`), undefined, "Un film remplacé n'est jamais repris");
  // Le film retéléchargé est gardé avec son empreinte.
  await through(request(`/${films[0]}`));
  await Promise.all(background);
  assert.equal((await cache.match(`/${films[0]}`)).headers.get("X-Krono-Film"), filmVersions[films[0]]);

  // Bon réseau : la page la plus récente s'affiche et remplace la page gardée.
  await cache.put("/app.html", new Response("ancienne page gardée", { headers: { "content-type": "text/html" } }));
  net.mode = "online";
  const online = await through(request("/app.html", { mode: "navigate" }));
  assert.match(await online.text(), /<!DOCTYPE html>/);
  await Promise.all(background);
  assert.match(await (await cache.match("/app.html")).text(), /<!DOCTYPE html>/);

  // Mode avion : la page gardée s'ouvre tout de suite.
  net.mode = "offline";
  assert.match(await (await through(request("/app.html", { mode: "navigate" }))).text(), /<!DOCTYPE html>/);
  // Réseau très lent : la page gardée s'ouvre après le délai, sans rester bloquée.
  net.mode = "slow";
  assert.match(await (await through(request("/app.html?source=icone", { mode: "navigate" }))).text(), /<!DOCTYPE html>/);
  // Serveur en erreur ou Wi-Fi sans Internet : jamais de page d'erreur à la place de l'appli gardée.
  net.mode = "error";
  const failing = await through(request("/app.html", { mode: "navigate" }));
  assert.equal(failing.status, 200);
  assert.match(await failing.text(), /<!DOCTYPE html>/);
  await Promise.all(background);
  assert.match(await (await cache.match("/app.html")).text(), /<!DOCTYPE html>/, "Une erreur ne remplace jamais la page gardée");
  // L'adresse principale ouvre l'accueil gardé, qui redirige vers l'appli.
  net.mode = "offline";
  assert.match(await (await through(request("/", { mode: "navigate" }))).text(), /location\.replace\("\/app\.html"\)/);
  // Fichiers de l'appli : servis depuis le cache, sans réseau.
  const callsBefore = net.calls;
  assert.ok((await through(request("/assets/film-scene17.js"))).ok);
  assert.equal(net.calls, callsBefore);
});

test("la barre du K+ suit l'installation d'une nouvelle version", async () => {
  const { handlers, event, posted } = workerBench();
  let install;
  handlers.install(event({ waitUntil(task) { install = task; } }));
  await install;
  await new Promise((resolve) => setTimeout(resolve, 0));
  const progress = posted.filter(({ type }) => type === "installation");
  const total = offlineFiles.length + 1 + films.length + 2;
  assert.ok(progress.length >= total, "Chaque fichier reçu est annoncé");
  assert.ok(progress.every((message) => message.total === total), "Le total annoncé couvre page, fichiers, films et pages annexes");
  assert.equal(Math.max(...progress.map(({ done }) => done)), total, "L'installation annonce sa fin");
  // Ordinateur : la nouvelle version est cherchée dès l'ouverture et installée pendant le K+ (10 s au plus).
  assert.match(app, /const onComputer=matchMedia\("\(hover:hover\) and \(pointer:fine\)"\)\.matches/);
  assert.match(app, /const UPDATE_WAIT=onComputer\?10000:3000/, "10 s sur ordinateur, 3 s (inchangé) sur téléphone");
  assert.match(app, /r=>r\?\.update\(\)/, "Sur ordinateur, la recherche de mise à jour part dès l'ouverture");
  // L'icône du partage est dessinée dans la page : jamais vide pendant le passage d'une version à l'autre.
  assert.doesNotMatch(app, /icons\.svg#qr-code/);
});

test("le passage de l'ancienne appli à la nouvelle ne casse rien", async () => {
  const bench = workerBench();
  const { buckets, handlers, net, event, request, through } = bench;
  // Cache de l'appli actuellement installée par les agents (ancienne version).
  const oldApp = await bench.caches.open("krono-2026-09-02-r7-app-7d4630b1db2d");
  await oldApp.put("/agc-aura-final.png", new Response("image de l'ancienne appli"));
  await bench.caches.open("krono-v4-ancienne");
  let task;
  handlers.install(event({ waitUntil(t) { task = t; } }));
  await task;
  handlers.activate(event({ waitUntil(t) { task = t; } }));
  await task;
  assert.ok(!buckets.has("krono-v4-ancienne"), "Les versions précédentes de la nouvelle appli sont effacées");
  assert.ok(buckets.has("krono-2026-09-02-r7-app-7d4630b1db2d"), "Le cache de l'ancienne appli reste tant qu'elle peut être ouverte");
  // L'ancienne appli encore ouverte continue de trouver ses fichiers, même hors connexion.
  net.mode = "offline";
  assert.equal(await (await through(request("/agc-aura-final.png"))).text(), "image de l'ancienne appli");
  // Une fois la nouvelle page ouverte, l'ancien cache est effacé, jamais celui de la nouvelle version.
  handlers.message(event({ data: { type: "nettoyage" }, waitUntil(t) { task = t; } }));
  await task;
  assert.ok(!buckets.has("krono-2026-09-02-r7-app-7d4630b1db2d"));
  assert.ok(buckets.has(cacheName));
});

test("un seul film est gardé sur le téléphone", async () => {
  const bench = workerBench();
  const { buckets, handlers, event, origin } = bench;
  const cache = await bench.caches.open(cacheName);
  await cache.put(`${origin}/${films[0]}`, new Response("film Full HD"));
  let task;
  handlers.message(event({ data: { type: "film", path: films[1], blob: new Blob(["film 720p"]) }, waitUntil(t) { task = t; } }));
  await task;
  assert.equal(await (await buckets.get(cacheName).match(`/${films[1]}`)).text(), "film 720p");
  assert.equal((await buckets.get(cacheName).match(`/${films[1]}`)).headers.get("X-Krono-Film"), filmVersions[films[1]]);
  assert.equal(await buckets.get(cacheName).match(`/${films[0]}`), undefined, "L'autre version du film libère sa place");
  // Adresse inconnue : refusée.
  handlers.message(event({ data: { type: "film", path: "autre.mp4", blob: new Blob(["x"]) }, waitUntil(t) { task = t; } }));
  assert.equal(await buckets.get(cacheName).match("/autre.mp4"), undefined);
  // Téléphone plein : le nouveau film ne peut pas être enregistré, l'ancien reste disponible hors connexion.
  const full = workerBench();
  const fullCache = await full.caches.open(cacheName);
  await fullCache.put(`${full.origin}/${films[1]}`, new Response("film 720p gardé"));
  fullCache.put = async () => { throw new DOMException("Plus de place", "QuotaExceededError"); };
  full.handlers.message(full.event({ data: { type: "film", path: films[0], blob: new Blob(["film Full HD"]) }, waitUntil(t) { task = t; } }));
  await task;
  assert.equal(await (await fullCache.match(`/${films[1]}`)).text(), "film 720p gardé", "L'ancien film n'est jamais effacé avant que le nouveau soit enregistré");
});

test("une mise à jour coupée par le réseau laisse l'ancienne version en place", async () => {
  const install = async (bench) => {
    let task;
    bench.handlers.install(bench.event({ waitUntil(t) { task = t; } }));
    return task;
  };
  for (const missing of ["/app.html", `/${offlineFiles[0]}`, "/assets/film-scene17.js"]) {
    const bench = workerBench();
    const previous = await bench.caches.open("krono-v4-precedente");
    await previous.put("/app.html", new Response("<!DOCTYPE html>ancienne version complète", { headers: { "content-type": "text/html" } }));
    await previous.put(`/${films[1]}`, new Response("film déjà gardé", { headers: filmHeader(films[1]) }));
    bench.net.broken = (path) => path === missing;
    await assert.rejects(install(bench), `Sans ${missing}, la nouvelle version ne doit pas s'installer`);
    assert.equal(await bench.buckets.get(cacheName)?.match(`/${films[1]}`), undefined, "Le film n'est pas recopié pour une version qui ne s'installe pas");
    assert.match(await (await bench.buckets.get("krono-v4-precedente").match("/app.html")).text(), /ancienne version complète/);
    // Réseau revenu : la mise à jour retentée s'installe entièrement.
    bench.net.broken = null;
    await install(bench);
    for (const path of [...offlineFiles, "app.html"]) assert.ok(await bench.buckets.get(cacheName).match(`/${path}`), `Absent du cache : ${path}`);
  }
  // L'accueil et le tableau des tarifs ne bloquent jamais une mise à jour.
  const bench = workerBench();
  bench.net.broken = (path) => path === "/tarifs.html";
  await install(bench);
  assert.ok(await bench.buckets.get(cacheName).match("/app.html"));
});

test("une page de connexion Wi-Fi ne remplace jamais l'appli gardée", async () => {
  const bench = workerBench();
  const { buckets, handlers, net, background, event, request, through } = bench;
  let task;
  net.mode = "portal";
  handlers.install(event({ waitUntil(t) { task = t; } }));
  await assert.rejects(task, "Une page de connexion n'est jamais installée comme appli");
  net.mode = "online";
  handlers.install(event({ waitUntil(t) { task = t; } }));
  await task;
  const cache = buckets.get(cacheName);
  // Page de connexion affichée (l'agent peut se connecter), mais la page gardée reste l'appli.
  net.mode = "portal";
  assert.match(await (await through(request("/app.html", { mode: "navigate" }))).text(), /Wi-Fi à bord/);
  assert.match(await (await through(request("/tarifs.html", { mode: "navigate" }))).text(), /Wi-Fi à bord/);
  await Promise.all(background);
  assert.match(await (await cache.match("/app.html")).text(), /id="tariff-data"/);
  assert.match(await (await cache.match("/tarifs.html")).text(), /KRONO/);
  net.mode = "offline";
  assert.match(await (await through(request("/app.html", { mode: "navigate" }))).text(), /id="tariff-data"/);
  // Fichier manquant réparé au passage : jamais avec la page de connexion.
  await cache.delete("/assets/film-scene17.js");
  net.mode = "portal";
  await through(request("/assets/film-scene17.js"));
  await Promise.all(background);
  assert.equal(await cache.match("/assets/film-scene17.js"), undefined);
});

test("GitHub Pages conserve le lien public stable et la publication contrôlée", () => {
  assert.match(tariffTable, /href="\/app\.html"/);
  assert.match(workflow, /sync-app-from-tariff-base\.mjs/);
  assert.match(workflow, /verify-app-data\.mjs/);
  assert.match(workflow, /node --test tests\/\*\.test\.mjs/);
  assert.match(workflow, /paths-ignore:[\s\S]*gestion-tarifs/);
  assert.match(workflow, /upload-pages-artifact/);
  assert.match(workflow, /deploy-pages/);
  assert.match(workflow, /path: public/);
  assert.match(tariffWorkflow, /import-tarifs-excel\.py/);
  assert.match(tariffWorkflow, /contents: write/);
  assert.match(tariffWorkflow, /pages: write/);
  assert.match(tariffWorkflow, /id-token: write/);
  assert.match(tariffWorkflow, /verify-app-data\.mjs/);
  assert.match(tariffWorkflow, /node --test tests\/\*\.test\.mjs/);
  assert.match(tariffWorkflow, /git push origin HEAD:main/);
  assert.match(tariffWorkflow, /git add -A[\s\S]*'public\/tarifs-base\*\.json'[\s\S]*public\/sw\.js[\s\S]*public\/app\.html/);
  assert.match(tariffWorkflow, /upload-pages-artifact/);
  assert.match(tariffWorkflow, /deploy-pages/);
  assert.match(tariffWorkflow, /path: public/);
});
