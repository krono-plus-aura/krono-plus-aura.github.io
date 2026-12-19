import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { checkNextLines } from "./verifier-lignes.mjs";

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

// Contrôles communs à la campagne en cours et à la campagne suivante (« next »).
function checkFares(pairs, profiles, campaign) {
  assert.deepEqual(Object.keys(pairs), Object.keys(data.pairs), `${campaign} : relations différentes de la base`);
  for (const [key, route] of Object.entries(pairs)) {
    assert.ok(Number.isInteger(route.km) && route.km > 0, `${campaign} : distance invalide : ${key}`);
    assert.equal(route.km, data.pairs[key].km, `${campaign} : distance différente de la base : ${key}`);
    assert.equal(route.overrides, undefined, `${campaign} : ancienne exception calculée encore présente : ${key}`);
    assert.deepEqual(Object.keys(route.fares), profiles.map(({ id }) => id), `${campaign} : profils incomplets : ${key}`);
    for (const [profileId, fares] of Object.entries(route.fares)) {
      assert.equal(fares.length, 2, `${campaign} : deux classes attendues : ${key} / ${profileId}`);
      assert.ok(fares.every((fare) => Number.isInteger(fare) && fare >= 120), `${campaign} : tarif inférieur au plancher de 1,20 € : ${key} / ${profileId}`);
      assert.ok(fares.every((fare) => fare <= 15000), `${campaign} : tarif supérieur au maximum de 150,00 € : ${key} / ${profileId}`);
      assert.ok(fares[1] >= fares[0], `${campaign} : la 1re doit être supérieure ou égale à la 2de : ${key} / ${profileId}`);
    }
  }
}
checkFares(data.pairs, data.profiles, `Tarifs ${data.meta.year}`);

// Date de fin d'un profil (« validUntil ») : dernier jour où il est proposé, au format AAAA-MM-JJ.
const isoDay = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);
for (const profile of data.profiles) {
  if (profile.validUntil !== undefined) assert.ok(isoDay(profile.validUntil), `Date de fin invalide : ${profile.id}`);
}
// Choix de Hamza : la Carte Liberté SNCF n'est plus proposée à partir du 1er janvier 2027.
const nationalCard = data.profiles.find(({ id }) => id === "adult-liberte-nationale");
if (nationalCard) {
  assert.equal(nationalCard.validUntil, "2026-12-31", "La Carte Liberté SNCF ne doit plus être proposée à partir du 1er janvier 2027");
}

// --- Campagne suivante : prend le relais toute seule à sa date de début ---
if (data.next !== undefined) {
  const next = data.next;
  const campaign = `Tarifs ${next.meta?.year}`;
  // Campagne à plusieurs lignes TER (à partir de 2027) : contrôles propres, dans verifier-lignes.mjs.
  if (next.lines) {
    await checkNextLines(next, new URL("../public/", import.meta.url));
  } else {
    assert.deepEqual(Object.keys(next).sort(), ["from", "meta", "pairs", "profiles"],
      "La campagne suivante contient uniquement from, meta, profiles et pairs");
    assert.equal(next.meta.audit.tariffLines, Object.keys(next.pairs).length * next.profiles.length, `${campaign} : relations × profils`);
    checkFares(next.pairs, next.profiles, campaign);
  }
  assert.ok(isoDay(next.from), "La date de début de la campagne suivante doit être au format AAAA-MM-JJ");
  assert.ok(Number.isInteger(next.meta.year) && next.meta.year > data.meta.year,
    "La campagne suivante doit porter une année postérieure à la campagne en cours");
  assert.ok(next.from.startsWith(`${next.meta.year}-`), "La campagne suivante commence dans son année");
  assert.ok(isoDay(next.meta.version), `${campaign} : la version des données doit être une date AAAA-MM-JJ`);
  assert.equal(next.meta.profileCount, next.profiles.length, `${campaign} : profileCount doit refléter le nombre réel de profils`);
  assert.equal(next.meta.audit.amounts, next.meta.audit.tariffLines * 2, `${campaign} : deux montants par ligne`);
  assert.ok(next.meta.sources.length > 0 && next.meta.sources.every(({ label }) => label), `${campaign} : la provenance des prix doit être indiquée`);
  assert.deepEqual(next.profiles.map(({ id }) => id), profileIds.filter((id) => id !== "adult-liberte-nationale"),
    `${campaign} : liste des profils incorrecte (la Carte Liberté SNCF n'existe plus sur TER AURA)`);
  for (const profile of next.profiles) {
    assert.ok(["adult", "child"].includes(profile.travelerType), `${campaign} : voyageur inconnu pour ${profile.id}`);
    assert.ok(profile.label && profile.status && profile.sourceRule, `${campaign} : libellé ou provenance manquant pour ${profile.id}`);
    assert.equal(profile.validUntil, undefined, `${campaign} : pas de date de fin dans la campagne suivante (${profile.id})`);
  }
  assert.equal(next.profiles.find(({ id }) => id === "adult-illico-liberte-weekday").label, "illico LIBERTÉ — Semaine (-30 %)",
    `${campaign} : la réduction illico LIBERTÉ en semaine passe à 30 %`);
  assert.equal(next.profiles.find(({ id }) => id === "adult-illico-liberte-weekend").label, "illico LIBERTÉ — Week-end / Jour férié (-50 %)",
    `${campaign} : le libellé illico LIBERTÉ principal est incorrect`);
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
const lignesCopie = appHtml.match(/<!-- LIGNES_START -->\s*<script>([\s\S]*?)<\/script>\s*<!-- LIGNES_END -->/);
assert.ok(lignesCopie && lignesCopie[1] === `\n${await read("public/assets/lignes.js")}`,
  "La copie de la logique des lignes dans app.html doit reproduire public/assets/lignes.js — lancer scripts/sync-app-from-tariff-base.mjs avant de vérifier");
assert.match(appHtml, /const BASE=JSON\.parse\(document\.getElementById\('tariff-data'\)\.textContent\)/,
  "L'application doit démarrer depuis la copie locale sans attendre le réseau");
assert.match(appHtml, /const DATA=tariffsOn\(dayOf\(new Date\(\)\)\)/,
  "L'application doit choisir les tarifs en vigueur à la date du téléphone");
assert.match(tariffTableHtml, /data\.next&&day>=data\.next\.from/, "Le tableau des tarifs doit suivre la même date de passage que l'appli");
assert.doesNotMatch(appHtml, /fetch\([^)]*tarifs-base/, "L'application ne doit jamais attendre un fichier tarifaire");
assert.match(appHtml, /"Tarifs TER "\+DATA\.meta\.year/, "L'année affichée doit être lue dans la base tarifaire");
assert.match(appHtml, /state\.travelers\.length>=9/, "La limite SNCF de 9 voyageurs doit être respectée");
assert.match(appHtml, /KronoLignes\.lineStations\(DATA,/, "L'application doit proposer les gares assimilées (Lyon Perrache)");
assert.match(await read("public/assets/lignes.js"), /data\.stationAliases/, "En 2026, les gares assimilées viennent de la base");
// Gares assimilées : la page des tarifs les lit avec la logique des lignes de l'appli (data.stationAliases en 2026, aliases de la ligne en 2027).
assert.match(tariffTableHtml, /<script src="\/assets\/lignes\.js"><\/script>/, "Le tableau des tarifs doit charger la logique des lignes");
assert.match(tariffTableHtml, /KronoLignes\.lineStations\(data,[^\n]*sameFares/, "Le tableau des tarifs doit signaler les gares assimilées");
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
