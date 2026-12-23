import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const ORDRE = [
  "lyon-geneve",
  "lyon-annecy",
  "lyon-chambery-culoz",
  "lyon-chambery-saint-andre-le-gaz",
  "lyon-clermont-ferrand",
  "lyon-grenoble",
  "lyon-valence-ville",
  "geneve-valence-ville",
];

test("le fichier des lignes décrit les 8 lignes validées", async () => {
  const { stations, lines } = JSON.parse(await read("gestion-tarifs/lignes-2027.json"));
  assert.deepEqual(lines.map((l) => l.id), ORDRE);
  assert.deepEqual(lines.map((l) => l.stations.length), [9, 7, 5, 6, 6, 6, 8, 12]);

  const ids = stations.map((s) => s.id);
  assert.equal(stations.length, 37);
  assert.equal(new Set(ids).size, 37, "Identifiants de gares en double");
  for (const line of lines) {
    for (const id of line.stations) assert.ok(ids.includes(id), `${line.id} : gare inconnue ${id}`);
    assert.equal(new Set(line.stations).size, line.stations.length, `${line.id} : gare en double`);
  }

  const avecPerrache = lines.filter((l) => l.aliases.some((a) => a.id === "lyon-perrache")).map((l) => l.id);
  assert.deepEqual(avecPerrache, ["lyon-geneve", "lyon-clermont-ferrand"]);
  for (const line of lines) {
    for (const alias of line.aliases) {
      assert.equal(alias.sameFaresAs, "lyon-part-dieu");
      assert.equal(alias.placement, "before");
      assert.ok(line.stations.includes(alias.sameFaresAs));
    }
  }

  assert.deepEqual(lines.filter((l) => l.stations.includes("vienne")).map((l) => l.id), ["lyon-valence-ville"]);
  assert.ok(ids.includes("valence-ville") && ids.includes("valence-tgv-rhone-alpes-sud"));

  const chambery = lines.filter((l) => l.id.startsWith("lyon-chambery-"));
  assert.equal(chambery.length, 2);
  assert.deepEqual(chambery.map((l) => l.destination), ["Chambéry", "Chambéry"]);
  assert.deepEqual(chambery.map((l) => l.via), ["Aix-les-Bains", "Saint-André-le-Gaz"]);

  assert.equal(stations.find((s) => s.id === "geneve").name, "Genève Cornavin");

  const parLigne = lines.flatMap((l) => l.stations.flatMap((a, i) => l.stations.slice(i + 1).map((b) => [a, b].sort().join("|"))));
  assert.equal(parLigne.length, 206);
  assert.equal(new Set(parLigne).size, 184);
});

test("les scénarios Python du multi-lignes passent (classeur, kilomètres, import)", () => {
  const result = spawnSync("python3", ["tests/multi-lignes-scenarios.py"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("une campagne à huit lignes passe les contrôles de l'appli, et un trou est refusé", async () => {
  const { checkNextLines } = await import("../scripts/verifier-lignes.mjs");
  const directory = await mkdtemp(join(tmpdir(), "krono-verif-"));
  try {
    const output = join(directory, "base.json");
    const result = spawnSync("python3", ["tests/multi-lignes-scenarios.py", "--base-essai", output], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const next = JSON.parse(await readFile(output, "utf8")).next;
    const publicDir = new URL("../public/", import.meta.url);
    await checkNextLines(next, publicDir);

    const trou = structuredClone(next);
    delete trou.pairs["lyon-part-dieu|grenoble"].fares["adult-none"];
    await assert.rejects(checkNextLines(trou, publicDir), /lyon-grenoble/);
    const image = structuredClone(next);
    image.lines[0].images.dark = "assets/lignes/sombre/absente.webp";
    await assert.rejects(checkNextLines(image, publicDir), /absente/);
    const gare = structuredClone(next);
    gare.lines[1].stations.push("inconnue");
    await assert.rejects(checkNextLines(gare, publicDir), /inconnue/);
    const plancher = structuredClone(next);
    plancher.pairs["lyon-part-dieu|grenoble"].fares["child-none"] = [100, 150];
    await assert.rejects(checkNextLines(plancher, publicDir), /plancher/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// Logique des lignes, chargée comme dans la page (script classique qui définit KronoLignes).
const chargerLignes = async () => {
  const { runInNewContext } = await import("node:vm");
  const context = {};
  runInNewContext(await read("public/assets/lignes.js"), context);
  return context.KronoLignes;
};
const donneesEssai = async () => {
  const { stations, lines } = JSON.parse(await read("gestion-tarifs/lignes-2027.json"));
  const base = JSON.parse(await read("public/tarifs-base.json"));
  const profiles = base.profiles.filter(({ id }) => id !== "adult-liberte-nationale");
  const sansFN = profiles.filter(({ id }) => !id.includes("famille-nombreuse")).map(({ id }) => id);
  return {
    ...base,
    stations: stations.map(({ id, name }) => ({ id, name })),
    profiles,
    lines: lines.map((line) => ({ ...line, profiles: line.id === "lyon-geneve" ? profiles.map(({ id }) => id) : sansFN })),
  };
};

test("la liste des lignes s'affiche à chaque ouverture, et au retour dans l'appli après 30 minutes", async () => {
  const L = await chargerLignes();
  assert.equal(L.LINE_KEY, "krono-ligne");
  // Décision du 19/12/2026 : plus de journée de service (4 h → 4 h).
  for (const ancien of ["serviceDay", "mustChooseLine", "DAY_START_HOUR"]) assert.equal(L[ancien], undefined, `${ancien} ne sert plus`);
  const midi = Date.UTC(2027, 0, 4, 11, 0), minutes = (n) => midi + n * 60 * 1000;
  assert.equal(L.reopened(midi, minutes(1)), false, "Un appel ou un message : l'écran et la saisie restent");
  assert.equal(L.reopened(midi, minutes(29)), false);
  assert.equal(L.reopened(midi, minutes(30)), true);
  assert.equal(L.reopened(midi, minutes(600)), true, "Appli laissée ouverte la nuit");
  assert.equal(L.reopened(midi, minutes(-60)), false, "Heure du téléphone reculée");
  assert.equal(L.reopened(0, midi), false, "Jamais mise en arrière-plan");
});

test("la dernière ligne est celle choisie, ou Lyon – Genève pour un agent qui utilisait déjà l'appli en 2026", async () => {
  const L = await chargerLignes();
  const ids = ORDRE;
  assert.equal(L.lastLine({ line: "lyon-annecy" }, ids, true), "lyon-annecy");
  assert.equal(L.lastLine(null, ids, true), "lyon-geneve", "1er janvier, agent de 2026");
  assert.equal(L.lastLine(null, ids, false), null, "Téléphone neuf : aucune ligne entourée");
  assert.equal(L.lastLine({ line: "ligne-retiree" }, ids, false), null);
  assert.equal(L.lastLine("abîmé", ids, true), "lyon-geneve");
  assert.equal(L.lastLine(null, ["lyon-annecy"], true), null);
});

test("chaque ligne a ses gares, ses gares assimilées et ses cartes", async () => {
  const L = await chargerLignes();
  const data = await donneesEssai();
  const clermont = L.lineStations(data, "lyon-clermont-ferrand");
  assert.deepEqual({ id: clermont[0].id, fare: clermont[0].fare }, { id: "lyon-perrache", fare: "lyon-part-dieu" });
  assert.equal(clermont.length, 7);
  assert.ok(!L.lineStations(data, "lyon-annecy").some(({ id }) => id === "lyon-perrache"));
  assert.equal(L.lineStations(data, "geneve-valence-ville")[0].name, "Genève Cornavin");
  assert.ok(!L.lineProfiles(data, "lyon-grenoble").some(({ id }) => id.includes("famille-nombreuse")));
  assert.ok(L.lineProfiles(data, "lyon-geneve").some(({ id }) => id.includes("famille-nombreuse")));
  // 2026 : la ligne unique de la base, comme aujourd'hui.
  const base = JSON.parse(await read("public/tarifs-base.json"));
  assert.deepEqual(L.lineStations(base, null).map(({ id }) => id),
    ["lyon-perrache", ...base.stations.map(({ id }) => id)]);
  assert.equal(L.lineProfiles(base, null).length, base.profiles.length);
});

test("le trajet gardé n'est repris que sur sa ligne, avec des cartes qui existent encore", async () => {
  const L = await chargerLignes();
  const data = await donneesEssai();
  const now = Date.UTC(2027, 0, 1, 0, 5);
  const sauvegarde = (profileId) => ({ t: now - 10 * 60 * 1000, from: "lyon-part-dieu", to: "geneve",
    travelers: [{ type: "adult", profileId }] });
  assert.equal(L.restorable(sauvegarde("adult-liberte-nationale"), data, "lyon-geneve", now), false, "Carte retirée en 2027");
  assert.equal(L.restorable(sauvegarde("adult-none"), data, "lyon-geneve", now), true);
  assert.equal(L.restorable(sauvegarde("adult-none"), data, "lyon-annecy", now), false, "Genève n'est pas sur Lyon – Annecy");
  assert.equal(L.restorable({ ...sauvegarde("adult-none"), t: now - 31 * 60 * 1000 }, data, "lyon-geneve", now), false);
  const fn = { t: now, from: "lyon-part-dieu", to: "grenoble", travelers: [{ type: "adult", profileId: "adult-famille-nombreuse-30" }] };
  assert.equal(L.restorable(fn, data, "lyon-grenoble", now), false, "Carte cachée sur la ligne");
  assert.equal(L.restorable({ ...fn, to: "lyon-perrache" }, data, "lyon-clermont-ferrand", now), false, "Même gare pour les prix");
  assert.equal(L.restorable(null, data, "lyon-geneve", now), false);
  // Carte retirée au 1er janvier : trajet et autres voyageurs gardés, ce voyageur au plein tarif, sa carte signalée.
  const retirees = [{ id: "adult-liberte-nationale", travelerType: "adult", label: "Carte Liberté SNCF (-25 %)" }];
  const deux = { ...sauvegarde("adult-liberte-nationale"), from: "culoz" };
  deux.travelers.push({ type: "adult", profileId: "adult-illico-jeunes" });
  const repris = L.withoutRetired(deux, data, "lyon-geneve", retirees);
  assert.equal(L.restorable(repris, data, "lyon-geneve", now), true);
  assert.equal(repris.from, "culoz");
  assert.equal(JSON.stringify(repris.travelers), JSON.stringify([
    { type: "adult", profileId: "adult-none", lost: "Carte Liberté SNCF" }, { type: "adult", profileId: "adult-illico-jeunes" }]));
  assert.equal(L.withoutRetired(null, data, "lyon-geneve", retirees), null);
  assert.equal(L.restorable(L.withoutRetired(fn, data, "lyon-grenoble", retirees), data, "lyon-grenoble", now), false, "Carte cachée sur la ligne : inchangé");
  assert.deepEqual([...L.saveKeysFor(null)], ["krono-choix"]);
  assert.deepEqual([...L.saveKeysFor("lyon-geneve")], ["krono-choix:lyon-geneve", "krono-choix"]);
  assert.deepEqual([...L.saveKeysFor("lyon-annecy")], ["krono-choix:lyon-annecy"]);
});

test("l'appli porte la logique des lignes et change de ligne sans recharger", async () => {
  const [app, lignes] = await Promise.all([read("public/app.html"), read("public/assets/lignes.js")]);
  const copie = app.match(/<!-- LIGNES_START -->\s*<script>([\s\S]*?)<\/script>\s*<!-- LIGNES_END -->/);
  assert.ok(copie, "La copie de assets/lignes.js est absente de app.html (lancer npm run sync)");
  assert.equal(copie[1], `\n${lignes}`, "La copie de lignes.js dans app.html doit être identique au fichier");
  assert.ok(app.indexOf("<!-- LIGNES_START -->") < app.indexOf("const BASE=JSON.parse"), "La logique des lignes passe avant le script principal");
  assert.match(app, /function useLine\(lineId\)\{/);
  assert.match(app, /KronoLignes\.restorable\(/);
  assert.match(app, /KronoLignes\.saveKeysFor\(/);
  assert.doesNotMatch(app, /const LINE=/);
  assert.match(app, /let currentLine=null,LINE,/);
  assert.doesNotMatch(app.match(/function saveState\(\)\{[^\n]*/)[0], /krono-choix/, "La clé du trajet gardé dépend de la ligne");
  assert.match(app, /lines:n\?\.lines/, "tariffsOn donne les lignes de la campagne en vigueur");
});

test("l'écran du choix de ligne est construit depuis les données et s'ouvre à chaque ouverture", async () => {
  const app = await read("public/app.html");
  const section = app.match(/<section id="k-lines"[^>]*>[\s\S]*?<\/section>/);
  assert.ok(section, "Section #k-lines absente");
  assert.match(section[0], /^<section id="k-lines" aria-labelledby="kl-title" hidden inert>/, "La liste démarre cachée et inactive");
  assert.doesNotMatch(section[0], /Genève|Annecy|Chambéry|Grenoble|Clermont|Valence|data-line-id/, "Aucune ligne écrite à la main");
  for (const name of ["renderLines()", "showLines({fromSplash=false}={})", "enterLine(lineId)", "revealForm()"]) {
    assert.ok(app.includes(`function ${name}{`), `Fonction absente : ${name}`);
  }
  assert.match(app, /function renderLines\(\)\{[^\n]*DATA\.lines\.map\(/, "Les bandeaux viennent de DATA.lines");
  assert.match(app, /kl-last/);
  assert.match(app, /Dernière ligne/);
  assert.match(app, /function enterLine\(lineId\)\{if\(linesBusy\)return;linesBusy=true;/, "Un 2e appui pendant la transition est ignoré");
  assert.match(app, /navigator\.vibrate\?\.\(10\)/);
  // Le train arrive une seule fois : depuis l'arrivée liée au jeton, le bouton « Réessayer » et l'ouverture calme (ordinateur).
  assert.equal((app.match(/g3\.arrive\(/g) || []).length, 3, "Appels de g3.arrive inattendus");
  assert.match(app, /function startArrival\(seq\)\{if\(seq!==arrivalSeq[^\n]*g3\.arrive\(\{\}\)\}/);
  assert.match(app, /pendingArrival===arrivalSeq/, "Le film en retard ne fait arriver le train que pour la dernière ligne choisie");
  for (const listener of app.match(/addEventListener\(["']visibilitychange["'][^\n]*/g) || []) {
    assert.doesNotMatch(listener, /showLines/, "Un retour rapide depuis l'arrière-plan garde l'écran en cours");
  }
  assert.match(app, /KronoLignes\.reopened\(/);
  assert.match(app, /function launch\(\)\{const s=\$\("splash"\),choose=!!DATA\.lines,/, "La liste s'affiche à chaque ouverture");
});

test("« Changer de ligne » et le bouton retour d'Android suivent l'ordre feuille → résultat → liste", async () => {
  const app = await read("public/app.html");
  assert.match(app, /currentLine\?`<span class="dir-sens">\$\{sens\}<\/span><button type="button" id="change-line">Changer de ligne<\/button>`:sens/,
    "Le bouton n'existe qu'à partir du 1er janvier (ligne active)");
  const style = app.match(/#change-line\{[^}]*\}/)[0];
  for (const rule of ["background:#FDECEC", "color:#C4161E", "font-size:15px", "font-weight:700", "min-height:40px"]) assert.ok(style.includes(rule), rule);
  const pop = app.match(/addEventListener\("popstate",[^\n]*/)[0];
  const sheet = pop.indexOf("if(openSheet)"), result = pop.indexOf('is-result'), lines = pop.indexOf("showLines(");
  assert.ok(sheet > 0 && sheet < result && result < lines, "Ordre du retour : feuille, puis résultat, puis liste");
  assert.match(pop, /currentLine&&linesEl\.hidden/, "En 2026 (pas de ligne active), le retour reste celui d'aujourd'hui");
  assert.match(app, /function enterLine\(lineId\)\{[^\n]*\n[^\n]*\n[^\n]*openLineEntry\(\)/, "Ouvrir une ligne ajoute une étape à l'historique");
  assert.match(app, /function changeLine\(\)\{closeSheet\(true\);/);
  assert.match(app, /showLines\(\{fromSplash:false\}\)/);
});

test("la page des tarifs liste les relations d'une ligne, dans l'ordre de la ligne", async () => {
  const L = await chargerLignes();
  const data = await donneesEssai();
  const annecy = data.lines.find(({ id }) => id === "lyon-annecy").stations;
  const [a, b, c] = annecy;
  const ailleurs = data.lines.find(({ id }) => id === "lyon-grenoble").stations.find((id) => !annecy.includes(id));
  data.pairs = { [`${c}|${a}`]: { fares: {} }, [`${b}|${a}`]: { fares: {} }, [`${a}|${ailleurs}`]: { fares: {} } };
  const rows = L.linePairs(data, "lyon-annecy");
  assert.deepEqual([...rows].map(({ from, to }) => [from, to]), [[a, b], [a, c]], "Seules les relations de la ligne, de son départ vers son arrivée");
  assert.equal(rows[1].key, `${c}|${a}`, "La clé de la base est gardée pour lire les prix");
  assert.equal(rows[1].route, data.pairs[`${c}|${a}`]);

  const base = JSON.parse(await read("public/tarifs-base.json"));
  const all = L.linePairs(base, null);
  assert.equal(all.length, Object.keys(base.pairs).length, "Sans ligne (2026) : toutes les relations, comme aujourd'hui");
  assert.deepEqual([all[0].from, all[0].to], [...all[0].key.split("|")]);
});

test("la page des tarifs a un choix de ligne, et l'aperçu du lien parle de toute la région", async () => {
  const [app, home, table, manifest] = await Promise.all(["public/app.html", "public/index.html", "public/tarifs.html", "public/manifest.webmanifest"].map(read));
  for (const [name, page] of [["app.html", app], ["index.html", home]]) {
    const meta = (key) => page.match(new RegExp(`<meta (?:name|property)="${key}" content="([^"]*)"`))?.[1];
    assert.equal(meta("description"), "Surclassement TER 2de → 1re · TER Auvergne-Rhône-Alpes", name);
    assert.equal(meta("og:description"), "Surclassement TER 2de → 1re · TER Auvergne-Rhône-Alpes", name);
    assert.equal(meta("og:image:alt"), "KRONO+ · Surclassement TER, TER Auvergne-Rhône-Alpes", name);
    assert.doesNotMatch(page.match(/<meta[^>]*>/g).join("\n"), /↔ Genève/, name);
  }
  assert.equal(JSON.parse(manifest).description, "Calcul du surclassement TER individuel ou en groupe sur les lignes TER Auvergne-Rhône-Alpes.");

  assert.match(table, /<div class="field" id="ligne-field" hidden><label for="ligne">Ligne<\/label><select id="ligne"><\/select><\/div>/);
  assert.match(table, /<script src="\/assets\/lignes\.js"><\/script>\s*<script>/, "La logique des lignes est celle de l'appli");
  assert.match(table, /KronoLignes\.linePairs\(data,/);
  assert.match(table, /KronoLignes\.lineProfiles\(data,/);
  assert.match(table, /KronoLignes\.lineStations\(data,/, "Noms et gares assimilées de la ligne");
});

test("l'appli est sombre pour tous à partir du 1er janvier 2027, sauf choix « Clair » de l'agent", async () => {
  const app = await read("public/app.html");
  const code = /<script id="theme-script">([\s\S]*?)<\/script>/.exec(app)?.[1];
  assert.ok(code, "Script du thème absent");
  assert.ok(app.indexOf('id="theme-script"') < app.indexOf("<style>"), "Le thème doit être posé avant le premier affichage");
  assert.doesNotMatch(app, /@media[^{]*prefers-color-scheme/, "Une couleur suit encore le téléphone au lieu du thème de l'appli");
  const { next } = JSON.parse(await read("public/tarifs-base.json"));
  if (next) assert.equal(next.from, "2027-01-01", "Le thème change à la date écrite dans app.html : mettre les deux d'accord");

  const ouvrir = ({ date, systemeSombre = false, garde = {}, stockage = true }) => {
    const ecoute = [], racine = { dataset: {} }, systeme = { matches: systemeSombre, addEventListener: (_, f) => ecoute.push(f) }, fenetre = {};
    const refuse = () => { throw new Error("stockage refusé"); };
    const localStorage = stockage ? { getItem: (k) => garde[k] ?? null, setItem: (k, v) => { garde[k] = v; } } : { getItem: refuse, setItem: refuse };
    class Horloge extends Date { constructor() { super(date); } }
    new Function("window", "document", "matchMedia", "localStorage", "Date", code)(fenetre, { documentElement: racine }, () => systeme, localStorage, Horloge);
    return { theme: () => racine.dataset.theme, KronoTheme: fenetre.KronoTheme, garde, telephone: (sombre) => { systeme.matches = sombre; ecoute.forEach((f) => f()); } };
  };
  const veille = "2026-12-31T23:59:00", jour = "2027-01-01T00:00:00";
  // 2026 : rien ne change, l'appli suit le téléphone.
  const avant = ouvrir({ date: veille });
  assert.equal(avant.theme(), "clair");
  avant.telephone(true);
  assert.equal(avant.theme(), "sombre");
  assert.equal(avant.KronoTheme.byAgent(), false);
  // 2027 : sombre, quel que soit le téléphone.
  const apres = ouvrir({ date: jour });
  assert.equal(apres.theme(), "sombre");
  assert.equal(apres.KronoTheme.byAgent(), true);
  // « Clair » : tout de suite, puis aux ouvertures suivantes, même si le téléphone passe en sombre.
  apres.KronoTheme.set("clair");
  assert.equal(apres.theme(), "clair");
  apres.telephone(true);
  assert.equal(apres.theme(), "clair");
  const plusTard = ouvrir({ date: "2027-03-02T08:00:00", systemeSombre: true, garde: apres.garde });
  assert.equal(plusTard.theme(), "clair");
  plusTard.KronoTheme.set("sombre");
  assert.equal(ouvrir({ date: "2027-03-03T08:00:00", garde: plusTard.garde }).theme(), "sombre");
  // Téléphone qui refuse la mémoire : sombre, et le choix vaut jusqu'à la fermeture.
  const prive = ouvrir({ date: jour, stockage: false });
  assert.equal(prive.theme(), "sombre");
  prive.KronoTheme.set("clair");
  assert.equal(prive.theme(), "clair");
});
