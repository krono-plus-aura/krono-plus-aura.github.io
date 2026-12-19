import { createHash } from "node:crypto";
import { readFile, readdir, rm, writeFile } from "node:fs/promises";

// Ce script propage la base tarifaire vers les fichiers publiés.
// Règle absolue : AUCUN remplacement ne doit échouer en silence. Si un motif
// n'est plus trouvé (page retouchée, balise déplacée), le script s'arrête avec
// un message explicite plutôt que de publier une page restée sur l'ancienne
// base ou sur l'ancien nom de cache.

const publicUrl = new URL("../public/", import.meta.url);
const at = (path) => new URL(path, publicUrl);
const appUrl = at("app.html");
const homeUrl = at("index.html");
const tableUrl = at("tarifs.html");
const baseUrl = at("tarifs-base.json");
const fallbackUrl = at("tarifs-secours.css");
const swUrl = at("sw.js");
const workerTemplateUrl = new URL("./sw-modele.js", import.meta.url);

// Bandeaux de l'écran du choix de ligne : toutes les images présentes, en clair et en sombre.
const LIGNES_IMAGES = (await Promise.all(["clair", "sombre"].map(async (theme) =>
  (await readdir(at(`assets/lignes/${theme}/`))).filter((name) => name.endsWith(".webp")).sort()
    .map((name) => `assets/lignes/${theme}/${name}`)))).flat();
// Fichiers gardés hors ligne dès l'installation (adresses relatives à sw.js, à la racine du site).
const OFFLINE_FILES = [
  "manifest.webmanifest",
  "icon-192.png",
  "icon-512.png",
  "icon-maskable-512.png",
  "apple-touch-icon.png",
  "assets/icons.svg",
  "assets/fonts/geist.woff2",
  "assets/sncf-ter-aura.svg",
  "assets/film-scene17.js",
  "assets/recalage16/quai.webp",
  "assets/recalage16/suivi-film.json",
  "assets/lignes.js",
  ...LIGNES_IMAGES,
];
// Films : l'appareil n'en télécharge qu'un (720p ou Full HD selon son écran), gardé dès la première lecture.
// Les adresses sont écrites exactement comme la page les transmet au service hors ligne.
const FILMS = [
  "assets/recalage16/film-valide.mp4",
  "assets/recalage16/film-720.mp4",
];

const baseText = await readFile(baseUrl, "utf8");
const data = JSON.parse(baseText);
let appHtml = await readFile(appUrl, "utf8");
let tableHtml = await readFile(tableUrl, "utf8");
const homeHtml = await readFile(homeUrl, "utf8");
const workerTemplate = await readFile(workerTemplateUrl, "utf8");
const relationCount = Object.keys(data.pairs).length;

// Remplace un motif unique et vérifie que le remplacement a bien eu lieu.
function remplacer(contenu, motif, valeur, fichier, objet) {
  if (!motif.test(contenu)) {
    throw new Error(
      `${fichier} : impossible de mettre à jour ${objet}. Le motif attendu est introuvable ` +
      `(${motif}). La page a probablement été retouchée à la main : réaligner le motif ou la page.`,
    );
  }
  // Un contenu inchangé est normal : le fichier était déjà synchronisé.
  // Seul un motif introuvable est une anomalie, et il est signalé ci-dessus.
  return contenu.replace(motif, valeur);
}

// Le cache hors ligne change de nom à chaque campagne tarifaire et à chaque
// modification de l'application. Cela évite qu'une installation interrompue
// écrive partiellement dans le cache encore utilisé par l'ancienne version.
if (!data.meta.version || !Number.isInteger(data.meta.revision)) {
  throw new Error("meta.version et meta.revision (entier) sont obligatoires pour nommer le cache hors ligne.");
}
if (!/^\d{4}-\d{2}-\d{2}$/.test(data.meta.version)) {
  throw new Error(
    `meta.version doit être une date au format AAAA-MM-JJ (reçu : "${data.meta.version}"). ` +
    "Dans le classeur Excel, la cellule « Version des données » doit être saisie en TEXTE, jamais en cellule de type date.",
  );
}
if (!Number.isInteger(data.meta.year)) {
  throw new Error("meta.year doit être une année entière.");
}
const buildId = `${data.meta.version}-r${data.meta.revision}`;
const tariffDocument = `/tarifs-base-${buildId}.json`;

// Application (version film) : la base embarquée est un artefact généré depuis
// tarifs-base.json. Elle rend l'appli utilisable dès que app.html est reçu, sans
// second fichier à attendre. Elle ne constitue jamais une seconde source à
// modifier : chaque synchronisation la remplace intégralement. L'année affichée
// (« Tarifs TER … ») est lue dans cette base par la page elle-même.
const inlineTariffData = JSON.stringify(data).replaceAll("<", "\\u003c");
appHtml = remplacer(
  appHtml,
  /(<!-- TARIFF_DATA_START -->\s*<script id="tariff-data" type="application\/json">)[\s\S]*?(<\/script>\s*<!-- TARIFF_DATA_END -->)/,
  (_match, opening, closing) => `${opening}${inlineTariffData}${closing}`,
  "public/app.html",
  "la copie locale générée de la base tarifaire",
);

// Logique des lignes (assets/lignes.js) recopiée dans la page : aucun chargement de plus à l'ouverture, même sur réseau faible.
const lignesJs = await readFile(at("assets/lignes.js"), "utf8");
appHtml = remplacer(
  appHtml,
  /(<!-- LIGNES_START -->\s*<script>)[\s\S]*?(<\/script>\s*<!-- LIGNES_END -->)/,
  (_match, opening, closing) => `${opening}\n${lignesJs}${closing}`,
  "public/app.html",
  "la copie de la logique des lignes",
);

// Page « base tarifaire » : fichier versionné et valeurs affichées avant l'exécution du JavaScript.
tableHtml = remplacer(
  tableHtml,
  /fetch\("\/tarifs-base(?:-[^"]+)?\.json"/,
  `fetch("${tariffDocument}"`,
  "public/tarifs.html",
  "l'adresse de la base tarifaire versionnée",
);
tableHtml = remplacer(
  tableHtml,
  /(<span class="year-badge" id="year-badge">)[\s\S]*?(<\/span>)/,
  `$1Référence ${data.meta.year}$2`,
  "public/tarifs.html",
  "l'année de référence",
);
tableHtml = remplacer(
  tableHtml,
  /(<strong id="relation-count">)[\s\S]*?(<\/strong>)/,
  `$1${relationCount}$2`,
  "public/tarifs.html",
  "le nombre de relations",
);
tableHtml = remplacer(
  tableHtml,
  /(<strong id="journey-count">)[\s\S]*?(<\/strong>)/,
  `$1${relationCount * 2}$2`,
  "public/tarifs.html",
  "le nombre de trajets",
);
tableHtml = remplacer(
  tableHtml,
  /(<strong id="profile-count">)[\s\S]*?(<\/strong>)/,
  `$1${data.profiles.length}$2`,
  "public/tarifs.html",
  "le nombre de profils",
);

const fallbackCss = [
  `/* FICHIER GÉNÉRÉ — source unique : /tarifs-base.json — ${data.meta.version} */`,
  "html:not(.js-ready) #result-card{display:none!important}",
  "",
].join("\n");

// Service hors ligne : généré depuis scripts/sw-modele.js. Le tableau des tarifs
// (et son fichier versionné) reste lui aussi consultable sans réseau.
const offlineFiles = [...OFFLINE_FILES, tariffDocument.slice(1)];
// Le fichier versionné n'existe pas encore lors d'une nouvelle campagne : son contenu (la base) est compté plus bas.
// Fichiers texte comptés avec des fins de ligne Linux : la même empreinte sur Windows et sur GitHub.
const lf = (text) => text.replace(/\r\n/g, "\n");
const textFile = /\.(html|js|json|css|svg|webmanifest)$/;
const assets = await Promise.all([...OFFLINE_FILES, ...FILMS].map(async (path) =>
  textFile.test(path) ? lf(await readFile(at(path), "utf8")) : readFile(at(path))));

// Empreinte déterministe du code et des ressources mises en cache. Le nom du
// cache change automatiquement si l'application, le service hors ligne, une page,
// une image, la police ou un film évolue, même si les tarifs gardent la même révision.
const shellHash = createHash("sha256")
  .update(lf(workerTemplate))
  .update("\0")
  .update(lf(appHtml))
  .update("\0")
  .update(lf(homeHtml))
  .update("\0")
  .update(lf(tableHtml))
  .update("\0")
  .update(lf(baseText));
for (const asset of assets) shellHash.update("\0").update(asset);
const cacheName = `krono-v4-${buildId}-${shellHash.digest("hex").slice(0, 12)}`;

let serviceWorker = remplacer(workerTemplate, /const CACHE = "[^"]*";/, `const CACHE = ${JSON.stringify(cacheName)};`,
  "scripts/sw-modele.js", "le nom du cache hors ligne");
serviceWorker = remplacer(serviceWorker, /const FILES = \[[^\]]*\];/, `const FILES = ${JSON.stringify(offlineFiles)};`,
  "scripts/sw-modele.js", "la liste des fichiers hors ligne");
serviceWorker = remplacer(serviceWorker, /const VIDEOS = \[[^\]]*\];/, `const VIDEOS = ${JSON.stringify(FILMS)};`,
  "scripts/sw-modele.js", "la liste des films");
// Empreinte de chaque film : un film remplacé sur le site est retéléchargé une fois par les téléphones.
const filmVersions = Object.fromEntries(await Promise.all(FILMS.map(async (path) =>
  [path, createHash("sha256").update(await readFile(at(path))).digest("hex").slice(0, 12)])));
serviceWorker = remplacer(serviceWorker, /const FILM_VERSIONS = \{[^}]*\};/, `const FILM_VERSIONS = ${JSON.stringify(filmVersions)};`,
  "scripts/sw-modele.js", "l'empreinte des films");
serviceWorker = remplacer(serviceWorker, /^\/\/ FICHIER MODÈLE[^\n]*\n\/\/[^\n]*\n/m,
  "// FICHIER GÉNÉRÉ par scripts/sync-app-from-tariff-base.mjs depuis scripts/sw-modele.js. Ne pas modifier à la main.\n",
  "scripts/sw-modele.js", "l'en-tête du service hors ligne");

// Un nom différent à chaque révision contourne aussi les caches intermédiaires,
// qui pourraient sinon servir un JSON périmé au tableau des tarifs.
const versionedFileName = tariffDocument.slice(1);
const obsoleteVersionedFiles = (await readdir(publicUrl))
  .filter((name) => /^tarifs-base-.+\.json$/.test(name) && name !== versionedFileName);
await Promise.all(obsoleteVersionedFiles.map((name) => rm(at(name))));

await Promise.all([
  writeFile(appUrl, appHtml),
  writeFile(tableUrl, tableHtml),
  writeFile(fallbackUrl, fallbackCss),
  writeFile(swUrl, serviceWorker),
  writeFile(at(versionedFileName), baseText),
]);

console.log(`Application synchronisée : ${relationCount} relations, ${data.profiles.length} profils, année ${data.meta.year}, cache hors ligne ${cacheName}.`);
