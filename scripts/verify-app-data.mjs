import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const [appHtml, tariffTableHtml, tariffBase, fallbackCss, serviceWorker, manifestText] = await Promise.all([
  read("public/app.html"),
  read("public/tarifs.html"),
  read("public/tarifs-base.json"),
  read("public/tarifs-secours.css"),
  read("public/sw.js"),
  read("public/manifest.webmanifest"),
]);
const data = JSON.parse(tariffBase);
const manifest = JSON.parse(manifestText);
const buildId = `${data.meta.version}-r${data.meta.revision}`;
const tariffDocument = `/tarifs-base-${buildId}.json`;
const versionedTariffBase = await read(`public${tariffDocument}`);
assert.deepEqual(JSON.parse(versionedTariffBase), data,
  "Le fichier tarifaire versionné doit reproduire exactement la base stable");

const stationIds = [
  "lyon-part-dieu",
  "meximieux-perouges",
  "amberieu-en-bugey",
  "tenay-hauteville",
  "virieu-le-grand-belley",
  "culoz",
  "seyssel-corbonod",
  "bellegarde-sur-valserine",
  "geneve",
];
const adultProfileIds = [
  "adult-none",
  "adult-illico-liberte-weekday",
  "adult-illico-liberte-weekend",
  "adult-illico-liberte-weekend-companion",
  "adult-illico-jeunes",
  "adult-liberte-nationale",
  "adult-famille-nombreuse-30",
  "adult-famille-nombreuse-40",
  "adult-famille-nombreuse-50",
  "adult-famille-nombreuse-75",
  "adult-military",
  "adult-family-military",
];
const childProfileIds = [
  "child-none",
  "child-illico-liberte-weekend-companion",
  "child-family-military",
  "child-famille-nombreuse-30",
  "child-famille-nombreuse-40",
  "child-famille-nombreuse-50",
  "child-famille-nombreuse-75",
];
const profileIds = [...adultProfileIds, ...childProfileIds];

assert.deepEqual(data.stations.map(({ id }) => id), stationIds, "Ordre ou liste des gares incorrecte");
// Gares assimilées : affichées sur la ligne, elles prennent tous les prix d'une gare de la base (aucun prix en double).
const stationAliases = data.stationAliases ?? [];
assert.deepEqual(stationAliases, [
  { id: "lyon-perrache", name: "Lyon Perrache", sameFaresAs: "lyon-part-dieu", placement: "before" },
], "Lyon Perrache doit rester assimilée à Lyon Part-Dieu, juste avant elle sur la ligne");
for (const alias of stationAliases) {
  assert.ok(!stationIds.includes(alias.id), `Une gare assimilée ne doit pas avoir l'identifiant d'une gare de la base : ${alias.id}`);
  assert.ok(stationIds.includes(alias.sameFaresAs), `Gare de référence inconnue : ${alias.sameFaresAs}`);
  assert.ok(["before", "after"].includes(alias.placement), `Place sur la ligne invalide : ${alias.placement}`);
  assert.ok(!data.stations.some(({ name }) => name === alias.name), `Nom déjà utilisé par une gare de la base : ${alias.name}`);
  assert.ok(!Object.keys(data.pairs).some((key) => key.split("|").includes(alias.id)),
    `Une gare assimilée n'a aucun prix propre : ${alias.id}`);
}
assert.equal(new Set(stationAliases.map(({ id }) => id)).size, stationAliases.length, "Gare assimilée en double");
assert.ok(Number.isInteger(data.meta.year) && data.meta.year >= 2026 && data.meta.year <= 2100,
  "meta.year doit être une année tarifaire plausible (entier >= 2026)");
assert.match(data.meta.version, /^\d{4}-\d{2}-\d{2}$/);
assert.equal(data.meta.directionMode, "symmetric");
assert.equal(data.meta.childDefinition, "Enfant de 4 à 11 ans inclus");
assert.equal(data.meta.profileCount, data.profiles.length,
  "meta.profileCount doit refléter le nombre réel de profils");
assert.ok(Number.isInteger(data.meta.revision) && data.meta.revision >= 7,
  "meta.revision doit être un entier qui ne recule jamais (il augmente à chaque mise à jour tarifaire)");
assert.deepEqual(data.profiles.map(({ id }) => id), profileIds, "Liste des profils tarifaires incorrecte");
assert.deepEqual(data.profiles.filter(({ travelerType }) => travelerType === "adult").map(({ id }) => id), adultProfileIds);
assert.deepEqual(data.profiles.filter(({ travelerType }) => travelerType === "child").map(({ id }) => id), childProfileIds);
assert.ok(data.meta.sources.every(({ url }) => /^https:\/\//.test(url)), "Chaque source doit être traçable par URL");
assert.equal(data.meta.audit.tariffLines, Object.keys(data.pairs).length * data.profiles.length,
  "meta.audit.tariffLines doit valoir relations × profils");
assert.equal(data.meta.audit.amounts, data.meta.audit.tariffLines * 2,
  "meta.audit.amounts doit valoir deux montants par ligne tarifaire");
assert.ok(data.profiles.every(({ sourceRule }) => /Relevé direct/.test(sourceRule)), "Chaque profil doit indiquer une provenance directe");

const expectedRelations = stationIds.length * (stationIds.length - 1) / 2;
assert.equal(Object.keys(data.pairs).length, expectedRelations);
for (let from = 0; from < stationIds.length; from += 1) {
  for (let to = from + 1; to < stationIds.length; to += 1) {
    const key = `${stationIds[from]}|${stationIds[to]}`;
    assert.ok(data.pairs[key], `Relation manquante : ${key}`);
  }
}

for (const [key, route] of Object.entries(data.pairs)) {
  assert.ok(Number.isInteger(route.km) && route.km > 0, `Distance invalide : ${key}`);
  assert.equal(route.overrides, undefined, `Ancienne exception calculée encore présente : ${key}`);
  assert.deepEqual(Object.keys(route.fares), data.profiles.map(({ id }) => id), `Profils incomplets : ${key}`);
  for (const [profileId, fares] of Object.entries(route.fares)) {
    assert.equal(fares.length, 2, `Deux classes attendues : ${key} / ${profileId}`);
    assert.ok(fares.every((fare) => Number.isInteger(fare) && fare >= 120), `Tarif inférieur au plancher de 1,20 € : ${key} / ${profileId}`);
    assert.ok(fares.every((fare) => fare <= 15000), `Tarif supérieur au maximum de 150,00 € : ${key} / ${profileId}`);
    assert.ok(fares[1] >= fares[0], `La 1re doit être supérieure ou égale à la 2de : ${key} / ${profileId}`);
  }
}

assert.ok(!profileIds.includes("child-illico-jeunes"), "Un enfant de 4–11 ans ne doit jamais recevoir illico LIBERTÉ JEUNES");
const illicoWeekend = data.profiles.find((profile) => profile.id === "adult-illico-liberte-weekend");
assert.equal(illicoWeekend.label, "illico LIBERTÉ — Week-end / Jour férié (-50 %)", "Le libellé illico LIBERTÉ principal est incorrect");
assert.doesNotMatch(illicoWeekend.label, /Porteur/, "La mention Porteur doit rester supprimée");
// Les prix ne sont plus gravés ici : ils changent à chaque campagne tarifaire et
// figeaient la publication. La protection contre une altération des tarifs est
// assurée autrement, et plus solidement :
//   - tests/import-tarifs-excel.test.mjs vérifie que le classeur Excel reproduit
//     EXACTEMENT tarifs-base.json, donc aucune valeur ne peut bouger dans le JSON
//     sans avoir été relevée et saisie dans le classeur ;
//   - les invariants ci-dessus (plancher 1,20 €, maximum 150 €, 1re >= 2de, tous les profils sur
//     toutes les relations, montants entiers) restent appliqués à chaque ligne.
// Le repère de calibrage suivant traduit une règle tarifaire réelle, pas un prix :
// le plancher SNCF de 1,20 € doit rester atteint quelque part dans le relevé.
assert.ok(
  Object.values(data.pairs).some((route) => Object.values(route.fares).some(([second]) => second === 120)),
  "Aucun tarif au plancher de 1,20 € : le relevé est probablement incomplet ou décalé",
);

// --- Application (version film) ---
const embeddedTariffs = appHtml.match(/<!-- TARIFF_DATA_START -->\s*<script id="tariff-data" type="application\/json">([\s\S]*?)<\/script>\s*<!-- TARIFF_DATA_END -->/);
assert.ok(embeddedTariffs, "La copie locale générée des tarifs est absente de l'application");
assert.deepEqual(JSON.parse(embeddedTariffs[1]), data,
  "La copie locale doit reproduire exactement public/tarifs-base.json — lancer scripts/sync-app-from-tariff-base.mjs avant de vérifier");
assert.match(appHtml, /const DATA=JSON\.parse\(document\.getElementById\('tariff-data'\)\.textContent\)/,
  "L'application doit démarrer depuis la copie locale sans attendre le réseau");
assert.doesNotMatch(appHtml, /fetch\([^)]*tarifs-base/, "L'application ne doit jamais attendre un fichier tarifaire");
assert.match(appHtml, /"Tarifs TER "\+DATA\.meta\.year/, "L'année affichée doit être lue dans la base tarifaire");
assert.match(appHtml, /state\.travelers\.length>=9/, "La limite SNCF de 9 voyageurs doit être respectée");
assert.match(appHtml, /DATA\.stationAliases/, "L'application doit proposer les gares assimilées (Lyon Perrache)");
assert.match(tariffTableHtml, /data\.stationAliases/, "Le tableau des tarifs doit signaler les gares assimilées");
assert.doesNotMatch(appHtml, /chatgpt\.site/, "Aucune balise ne doit plus désigner l'ancien hébergement ChatGPT Sites");
assert.doesNotMatch(tariffTableHtml, /chatgpt\.site/, "Aucune balise ne doit plus désigner l'ancien hébergement ChatGPT Sites");
assert.match(appHtml, /<link rel="manifest" href="\/manifest\.webmanifest"\/>/);
assert.match(appHtml, /sw\.register\('\/sw\.js',\{scope:'\/',updateViaCache:'none'\}\)/,
  "Le service hors ligne doit garder l'adresse et la portée de l'appli déjà installée");
assert.match(fallbackCss, new RegExp(`source unique : \\/tarifs-base\\.json — ${data.meta.version}`));
assert.match(tariffTableHtml, /data\.profiles/, "Le tableau tarifaire doit utiliser tous les profils");
assert.ok(tariffTableHtml.includes(`fetch("${tariffDocument}"`), "Le tableau tarifaire doit lire le fichier versionné");
assert.match(tariffTableHtml, /href="\/app\.html"/, "La base tarifaire doit revenir vers la page GitHub Pages réelle");

// --- Identité de l'appli installée : ne jamais la changer, sinon les agents devraient réinstaller ---
assert.equal(manifest.id, "/app.html", "L'identifiant de l'appli installée ne doit jamais changer");
assert.equal(manifest.start_url, "/app.html", "L'adresse d'ouverture de l'appli installée ne doit jamais changer");
assert.equal(manifest.scope, "/");
assert.equal(manifest.display, "standalone");
assert.equal(manifest.short_name, "KRONO+");

// --- Service hors ligne ---
assert.ok(new RegExp(`const CACHE = "krono-v4-${buildId}-[a-f0-9]{12}";`).test(serviceWorker),
  "Le nom du cache doit dériver de meta.version et meta.revision — lancer scripts/sync-app-from-tariff-base.mjs avant de vérifier");
assert.ok(serviceWorker.includes("const SHELL = './app.html';"), "La page gardée hors ligne doit être celle de l'appli installée");
assert.doesNotMatch(serviceWorker, /FICHIER MODÈLE/, "public/sw.js doit être généré, jamais le modèle recopié");
const offlineFiles = JSON.parse(serviceWorker.match(/const FILES = (\[[^\]]*\]);/)[1]);
const films = JSON.parse(serviceWorker.match(/const VIDEOS = (\[[^\]]*\]);/)[1]);
assert.ok(offlineFiles.includes(tariffDocument.slice(1)), "Le tableau des tarifs doit rester consultable hors connexion");
for (const path of [...offlineFiles, ...films, ...manifest.icons.map(({ src }) => src.slice(1))]) {
  await readFile(new URL(`../public/${path}`, import.meta.url));
}

const directedRoutes = data.stations.length * (data.stations.length - 1);
const fareStates = directedRoutes * data.profiles.length;
console.log(`Données vérifiées : ${data.stations.length} gares (+ ${stationAliases.length} assimilée${stationAliases.length > 1 ? "s" : ""}), ${directedRoutes} trajets orientés, ${data.profiles.length} profils, ${fareStates * 2} montants et ${fareStates} surclassements.`);
