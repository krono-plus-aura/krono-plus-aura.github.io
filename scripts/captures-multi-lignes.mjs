#!/usr/bin/env node
// Captures de contrôle du choix de ligne (outil d'essai local : rien n'est publié).
//
//   node scripts/captures-multi-lignes.mjs --sortie <dossier> [--public <dossier servi>] [--tailles 360x717,390x844]
//        [--parties tailles,lignes,theme,envol,ouvertures,reseau,minuit]
//
// Sert le dossier public/ (ou celui donné) sur une adresse locale, ouvre l'appli dans Edge (Playwright) à une
// date simulée, et pour chaque taille de téléphone, en clair et en sombre :
//   - capture la liste des lignes, l'écran habituel en 2026 et en 2027 (Lyon – Genève), la liste des gares ;
//   - compare chaque bloc de l'écran habituel entre 2026 et 2027 (écart > 1 px = erreur, même tassement) ;
//   - vérifie qu'aucun texte de bandeau ne passe sous le chevron ou sous « Dernière ligne », que cette pastille ne
//     colle pas au chevron, qu'aucun bandeau
//     n'est coupé, et que les images sont celles du thème de l'appli, même si le téléphone change de réglage.
// Puis : résultat de chaque ligne sur les deux plus petits écrans, animations comprises (le réglage « sans animation »
// peut cacher un défaut de mise en page), réglage « Apparence » (sombre pour tous en 2027, « Clair » au choix), K+ qui rejoint la liste (départ et arrivée doux, place exacte, appui possible), ouvertures avec un film en retard (le film revient toujours, le train arrive une seule fois), essai sans réseau
// (service worker) et passage de minuit (31/12 → 1/1).
// L'encoche de l'iPhone 16 Pro Max est simulée en remplaçant les marges env(safe-area-inset-*) de la page servie.
import { createServer } from "node:http";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const option = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const sortie = option("--sortie");
if (!sortie) {
  console.error("Usage : node scripts/captures-multi-lignes.mjs --sortie <dossier> [--public <dossier servi>] [--tailles 360x717,390x844]");
  process.exit(2);
}
const racine = resolve(option("--public") ?? fileURLToPath(new URL("../public", import.meta.url)));
await mkdir(sortie, { recursive: true });

const TOUTES = [
  { w: 360, h: 717 }, // Crosscall, appli installée : taille relevée sur le téléphone le 19/12/2026
  { w: 375, h: 667 },
  { w: 390, h: 844 },
  { w: 440, h: 956, encoche: [62, 34] }, // iPhone 16 Pro Max : encoche 62, barre 34
];
const choix = option("--tailles")?.split(",");
const TAILLES = choix ? TOUTES.filter(({ w, h }) => choix.includes(`${w}x${h}`)) : TOUTES;
const PARTIES = option("--parties")?.split(",") ?? ["tailles", "lignes", "theme", "envol", "ouvertures", "reseau", "minuit"];
const REFERENCE = TOUTES[2]; // 390 × 844 : essais sans réseau et passage de minuit
const THEMES = [["clair", "light"], ["sombre", "dark"]];
const JOUR_2026 = "2026-12-20T10:00:00";
const JOUR_2027 = "2027-01-04T10:00:00";
// Blocs de l'écran habituel qui ne doivent pas bouger entre 2026 et 2027.
const BLOCS = { "en-tête": ".brand", film: "#scene", "Départ/Arrivée": ".route", voyageurs: "#travelers", "ajouter": "#add", "Tarifs TER": "#tariff-date", Calculer: "#go" };

const ecarts = [];
const ecart = (texte) => { ecarts.push(texte); console.log(`  ✖ ${texte}`); };

// ---------- Playwright (paquet installé, ou copie du cache npx de @playwright/mcp) ----------
async function chargerPlaywright() {
  for (const nom of ["playwright-core", "playwright"]) { try { return await import(nom); } catch {} }
  const dossiers = [process.env.KRONO_PLAYWRIGHT].filter(Boolean);
  const npx = join(homedir(), "AppData", "Local", "npm-cache", "_npx");
  for (const d of await readdir(npx).catch(() => [])) dossiers.push(join(npx, d, "node_modules", "playwright-core"));
  for (const d of dossiers) { try { return await import(pathToFileURL(join(d, "index.mjs")).href); } catch {} }
  throw new Error("Playwright introuvable : installez playwright-core, ou indiquez son dossier dans KRONO_PLAYWRIGHT.");
}

// ---------- Serveur local ----------
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".woff2": "font/woff2", ".glb": "model/gltf-binary", ".bin": "application/octet-stream", ".ktx2": "image/ktx2", ".txt": "text/plain; charset=utf-8" };
const serveur = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    let chemin = decodeURIComponent(url.pathname);
    if (chemin.endsWith("/")) chemin += "index.html";
    const fichier = resolve(racine, "." + chemin);
    if (!fichier.startsWith(racine + sep) || !(await stat(fichier)).isFile()) throw new Error("absent");
    let corps = await readFile(fichier);
    const type = TYPES[extname(fichier)] ?? "application/octet-stream";
    // Encoche simulée : ?encoche=62,34 remplace les marges de sécurité de la page (haut, bas ; côtés à 0).
    const encoche = url.searchParams.get("encoche") ?? (req.headers.referer && new URL(req.headers.referer).searchParams.get("encoche"));
    if (encoche && type.startsWith("text/html")) {
      const [haut, bas] = encoche.split(",").map(Number);
      const marges = { top: haut, bottom: bas, left: 0, right: 0 };
      corps = Buffer.from(corps.toString("utf8").replace(/env\(safe-area-inset-(top|bottom|left|right)(?:\s*,[^)]*)?\)/g, (_, cote) => `${marges[cote]}px`));
    }
    res.writeHead(200, { "content-type": type, "cache-control": "no-store" });
    res.end(corps);
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("absent");
  }
});
await new Promise((ok) => serveur.listen(0, "127.0.0.1", ok));
const ORIGINE = `http://127.0.0.1:${serveur.address().port}`;
const adresse = (taille) => `${ORIGINE}/app.html${taille.encoche ? `?encoche=${taille.encoche.join(",")}` : ""}`;

// ---------- Attentes dans la page ----------
// Plus aucune animation en cours (les boucles sans fin ne comptent pas).
async function formulairePret(page) {
  await page.waitForFunction(() => {
    const s = document.getElementById("splash"), app = document.getElementById("app"), l = document.getElementById("k-lines");
    const calme = document.getAnimations().every((a) => a.playState !== "running" || a.effect?.getComputedTiming().iterations === Infinity);
    return s.classList.contains("out") && !app.inert && l.hidden && calme;
  }, null, { timeout: 60000 }).catch(async (e) => { throw new Error(`écran habituel pas prêt : ${await etat(page)}`, { cause: e }); });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
}
async function listePrete(page) {
  await page.waitForFunction(() => {
    const s = document.getElementById("splash"), l = document.getElementById("k-lines");
    const calme = document.getAnimations().every((a) => a.playState !== "running" || a.effect?.getComputedTiming().iterations === Infinity);
    return s.classList.contains("out") && !l.hidden && !l.inert && calme
      && [...l.querySelectorAll("img")].every((i) => i.complete && i.naturalWidth > 0);
  }, null, { timeout: 60000 }).catch(async (e) => { throw new Error(`liste pas prête : ${await etat(page)}`, { cause: e }); });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
}
const etat = (page) => page.evaluate(() => JSON.stringify({
  splash: document.getElementById("splash")?.className, appliInerte: document.getElementById("app")?.inert, liste: !document.getElementById("k-lines")?.hidden,
  animations: document.getAnimations().filter((a) => a.playState === "running").length,
})).catch((e) => e.message);
const imagesDuTheme = (page, dossier) => page.waitForFunction((d) => {
  const imgs = [...document.querySelectorAll("#k-lines img")];
  return imgs.length === 8 && imgs.every((i) => i.complete && i.naturalWidth > 0 && i.currentSrc.includes(`/${d}/`));
}, dossier, { timeout: 15000 });

// 2027 : choix de l'agent déjà fait dans la fenêtre Partager (sombre sans choix).
const garderTheme = (page, theme) => page.addInitScript((t) => { if (t === "clair" && localStorage.getItem("krono-theme") === null) localStorage.setItem("krono-theme", t); }, theme);
// Fenêtre Partager ouverte, puis fermée : « Apparence » touchée comme par l'agent.
async function choisirTheme(page, theme) {
  await page.locator("#share").click();
  await page.waitForFunction(() => document.getElementById("sheet-share").classList.contains("open")); await page.waitForTimeout(500);
  await page.locator(`#look [data-theme-choice="${theme}"]`).click(); await page.waitForTimeout(400);
  await page.locator("#sheet-share .close").click(); await page.waitForTimeout(500);
}

const mesurer = (page) => page.evaluate((blocs) => {
  const out = { fit: document.getElementById("screen").dataset.fit ?? "" };
  for (const [nom, sel] of Object.entries(blocs)) {
    const r = document.querySelector(sel)?.getBoundingClientRect();
    out[nom] = r ? [r.x, r.y, r.width, r.height] : null;
  }
  return out;
}, BLOCS);

// Bandeaux : texte avant le chevron (et avant « Dernière ligne »), bandeau entier visible en faisant défiler.
async function controlerBandeaux(page, etiquette) {
  const fautes = await page.evaluate(() => {
    const fautes = [], liste = document.getElementById("k-lines");
    const etendue = (el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect(); };
    const rows = [...liste.querySelectorAll(".kl-row")];
    for (const row of rows) {
      const nom = row.getAttribute("aria-label");
      row.scrollIntoView({ block: "nearest" });
      const cadre = row.getBoundingClientRect(), chevron = row.querySelector(".kl-next").getBoundingClientRect();
      const tag = row.querySelector(".kl-tag")?.getBoundingClientRect();
      if (cadre.top < -0.5 || cadre.bottom > innerHeight + 0.5) fautes.push(`${nom} : bandeau coupé en hauteur (${Math.round(cadre.top)} → ${Math.round(cadre.bottom)} sur ${innerHeight})`);
      if (cadre.left < -0.5 || cadre.right > innerWidth + 0.5) fautes.push(`${nom} : bandeau plus large que l'écran (${Math.round(cadre.left)} → ${Math.round(cadre.right)} sur ${innerWidth})`);
      if (tag && tag.right > chevron.left - 4) fautes.push(`${nom} : « Dernière ligne » colle à la flèche (${tag.right.toFixed(1)} pour ${chevron.left.toFixed(1)})`);
      for (const texte of row.querySelectorAll(":scope > span:not(.kl-tag)")) {
        const t = etendue(texte);
        if (t.right > chevron.left - 1) fautes.push(`${nom} : « ${texte.textContent} » passe sous le chevron (${t.right.toFixed(1)} > ${chevron.left.toFixed(1)})`);
        if (tag && t.right > tag.left - 1 && t.bottom > tag.top && t.top < tag.bottom) fautes.push(`${nom} : « ${texte.textContent} » passe sous « Dernière ligne »`);
        if (t.top < cadre.top - 0.5 || t.bottom > cadre.bottom + 0.5) fautes.push(`${nom} : « ${texte.textContent} » dépasse du bandeau`);
      }
    }
    liste.scrollTop = 0;
    return fautes;
  });
  for (const f of fautes) ecart(`${etiquette} — ${f}`);
}

// Résultat du trajet affiché, un voyageur : prix 2de et 1re entiers au-dessus des boutons, rien à faire défiler.
async function controlerResultat(page, etiquette) {
  await page.locator("#go").click();
  await page.waitForFunction(() => document.getElementById("screen").classList.contains("is-result"));
  // Le résultat arrive en glissant de quelques pixels : mesure une fois ce mouvement terminé, même sur un PC chargé.
  await page.waitForTimeout(300);
  await page.waitForFunction(() => document.getElementById("result").getAnimations().every((a) => a.playState !== "running"), null, { timeout: 15000 });
  const m = await page.evaluate(() => { const app = document.getElementById("app"); return {
    prix: document.querySelector(document.getElementById("details").hidden ? ".fares-card" : "#details").getBoundingClientRect().bottom, boutons: document.getElementById("actions").getBoundingClientRect().top, defile: app.scrollHeight - app.clientHeight }; });
  if (m.prix > m.boutons) ecart(`${etiquette} : les prix ou le détail passent sous les boutons (${Math.round(m.prix)} pour ${Math.round(m.boutons)})`);
  else if (m.defile > 0) ecart(`${etiquette} : le résultat doit défiler (${m.defile} px)`);
}

const pw = await chargerPlaywright();
const navigateur = await pw.chromium.launch({ channel: "msedge", headless: true });
const ouvrir = async (taille, theme, extra = {}) => {
  const contexte = await navigateur.newContext({
    viewport: { width: taille.w, height: taille.h }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    colorScheme: theme, reducedMotion: "reduce", locale: "fr-FR", timezoneId: "Europe/Paris", serviceWorkers: "block", ...extra,
  });
  return { contexte, page: await contexte.newPage() };
};

try {
  for (const taille of PARTIES.includes("tailles") ? TAILLES : []) {
    const nomTaille = `${taille.w}x${taille.h}`;
    for (const [theme, schema] of THEMES) {
      console.log(`${nomTaille} ${theme}`);
      try {
        // 2026 : écran habituel, sans liste.
        const avant = await ouvrir(taille, schema);
        await avant.page.clock.setFixedTime(new Date(JOUR_2026));
        await avant.page.goto(adresse(taille));
        await formulairePret(avant.page);
        const m2026 = await mesurer(avant.page);
        if (theme === "clair") await avant.page.screenshot({ path: join(sortie, `formulaire-2026-${nomTaille}.png`) });
        await controlerResultat(avant.page, `${nomTaille} ${theme} 2026`);
        await avant.contexte.close();

        // 2027 : liste des lignes.
        const apres = await ouvrir(taille, schema);
        const page = apres.page;
        await garderTheme(page, theme);
        await page.clock.setFixedTime(new Date(JOUR_2027));
        await page.goto(adresse(taille));
        await listePrete(page);
        await page.screenshot({ path: join(sortie, `liste-${nomTaille}-${theme}.png`) });
        await controlerBandeaux(page, `${nomTaille} ${theme}`);
        // « Dernière ligne » sur chaque bandeau à tour de rôle : même pastille que l'appli, ajoutée pour la mesure.
        await page.evaluate(() => document.querySelectorAll("#k-lines .kl-row").forEach((row) => row.querySelector(".kl-next").insertAdjacentHTML("beforebegin", '<span class="kl-tag essai">Dernière ligne</span>')));
        await controlerBandeaux(page, `${nomTaille} ${theme}, avec « Dernière ligne »`);
        await page.evaluate(() => document.querySelectorAll("#k-lines .kl-tag.essai").forEach((t) => t.remove()));
        // En 2027, le thème est celui de l'appli : le réglage du téléphone ne change plus rien.
        await page.emulateMedia({ colorScheme: THEMES.find(([t]) => t !== theme)[1] });
        await page.waitForTimeout(300);
        await imagesDuTheme(page, theme).catch(() => ecart(`${nomTaille} ${theme} : les images suivent le téléphone au lieu de l'appli`));

        // 2027, Lyon – Genève : mêmes blocs qu'en 2026, au pixel près.
        await page.locator('#k-lines .kl-row[data-line-id="lyon-geneve"]').click();
        await formulairePret(page);
        const m2027 = await mesurer(page);
        if (m2027.fit !== m2026.fit) ecart(`${nomTaille} ${theme} : tassement ${m2026.fit} en 2026, ${m2027.fit} en 2027`);
        for (const nom of Object.keys(BLOCS)) {
          const [a, b] = [m2026[nom], m2027[nom]];
          if (!a || !b) { ecart(`${nomTaille} ${theme} : bloc « ${nom} » absent`); continue; }
          const plus = Math.max(...a.map((v, i) => Math.abs(v - b[i])));
          if (plus > 1) ecart(`${nomTaille} ${theme} : « ${nom} » bouge de ${plus.toFixed(1)} px (2026 ${a.map(Math.round)} / 2027 ${b.map(Math.round)})`);
        }
        if (theme === "clair") {
          await page.screenshot({ path: join(sortie, `formulaire-2027-${nomTaille}.png`) });
          await page.locator("#from").click();
          await page.waitForFunction(() => document.getElementById("sheet-station").classList.contains("open"));
          await page.waitForTimeout(700);
          await page.screenshot({ path: join(sortie, `feuille-gares-${nomTaille}.png`) });
          await page.keyboard.press("Escape").catch(() => {});
          if (await page.evaluate(() => document.getElementById("sheet-station").classList.contains("open"))) await page.locator("#sheet-station .close").click();
          await page.waitForTimeout(500);
        }
        await controlerResultat(page, `${nomTaille} ${theme} 2027`);
        if (theme === "clair") await page.screenshot({ path: join(sortie, `resultat-2027-${nomTaille}.png`) });
        await apres.contexte.close();
      } catch (e) {
        ecart(`${nomTaille} ${theme} : ${e.message}`);
        await Promise.all(navigateur.contexts().map((c) => c.close()));
      }
    }
  }

  // Résultat du trajet complet de chaque ligne, sur les deux plus petits écrans, avec les animations d'un téléphone normal.
  if (PARTIES.includes("lignes")) {
    console.log("résultat de chaque ligne");
    const { lines } = JSON.parse(await readFile(join(racine, "tarifs-base.json"), "utf8")).next;
    for (const taille of TAILLES.filter((t) => TOUTES.indexOf(t) < 2)) {
      const { contexte, page } = await ouvrir(taille, "light", { reducedMotion: "no-preference" });
      const tassements = new Set();
      try {
        await page.clock.setFixedTime(new Date(JOUR_2027)); await page.goto(adresse(taille)); await listePrete(page);
        for (const { id } of lines) {
          await page.locator(`#k-lines .kl-row[data-line-id="${id}"]`).click(); await formulairePret(page);
          tassements.add((await mesurer(page)).fit.split("/")[0]);
          await controlerResultat(page, `${taille.w}x${taille.h} ${id}`);
          // Groupe de deux voyageurs : le détail aussi doit rester au-dessus des boutons.
          await page.locator("#edit").click(); await page.waitForTimeout(500); await page.locator("#add").click(); await page.waitForTimeout(400);
          await controlerResultat(page, `${taille.w}x${taille.h} ${id}, 2 voyageurs`);
          await page.evaluate(() => { for (const cle of Object.keys(localStorage)) if (cle.startsWith("krono-choix")) localStorage.removeItem(cle); });
          // Ligne suivante par le bouton retour : résultat → formulaire → liste.
          await page.evaluate(() => history.back()); await formulairePret(page); await page.evaluate(() => history.back()); await listePrete(page);
        }
        if (tassements.size > 1) ecart(`${taille.w}x${taille.h} : le tassement du formulaire change selon la ligne (${[...tassements].join(", ")})`);
      } catch (e) { ecart(`${taille.w}x${taille.h}, résultat de chaque ligne : ${e.message}`); } finally { await contexte.close(); }
    }
  }

  // Réglage « Apparence » : absent en 2026 ; en 2027, sombre sans rien toucher, « Clair » tout de suite puis gardé.
  if (PARTIES.includes("theme")) {
    console.log("réglage Apparence");
    const fond = (page) => page.evaluate(() => ({ theme: document.documentElement.dataset.theme, panneau: getComputedStyle(document.querySelector(".panel")).backgroundColor, reglage: !!document.getElementById("look")?.getClientRects().length }));
    const [CLAIR, SOMBRE] = ["rgb(255, 255, 255)", "rgb(13, 22, 56)"];
    for (const taille of choix ? TAILLES : [...TOUTES, { w: 1280, h: 800, ordinateur: true }]) {
      const nom = `${taille.w}x${taille.h} apparence`, extra = taille.ordinateur ? { deviceScaleFactor: 1, isMobile: false, hasTouch: false } : {};
      const { contexte, page } = await ouvrir(taille, "light", extra);
      try {
        const partager = async () => { await page.locator("#share").click(); await page.waitForFunction(() => document.getElementById("sheet-share").classList.contains("open")); await page.waitForTimeout(700); };
        await page.clock.setFixedTime(new Date(JOUR_2026)); await page.goto(adresse(taille)); await formulairePret(page); await partager();
        const avant = await fond(page);
        if (avant.panneau !== CLAIR) ecart(`${nom} : l'appli de 2026 n'est plus claire sur un téléphone clair (${avant.panneau})`);
        if (avant.reglage) ecart(`${nom} : le réglage est visible en 2026`);
        await page.clock.setFixedTime(new Date(JOUR_2027)); await page.reload(); await listePrete(page);
        await imagesDuTheme(page, "sombre").catch(() => ecart(`${nom} : la liste de 2027 n'est pas sombre`));
        await page.locator('#k-lines .kl-row[data-line-id="lyon-annecy"]').click(); await formulairePret(page);
        if ((await fond(page)).panneau !== SOMBRE) ecart(`${nom} : l'écran de 2027 n'est pas sombre`);
        await partager();
        // La fenêtre entière tient à l'écran, réglage compris.
        const f = await page.evaluate(() => { const s = document.querySelector("#sheet-share .sheet-scroll"), l = document.getElementById("look")?.getBoundingClientRect(); return { defile: s.scrollHeight - s.clientHeight, bas: l?.bottom ?? 0, boutons: [...document.querySelectorAll("#look button")].map((b) => Math.round(b.getBoundingClientRect().height)) }; });
        if (f.defile > 0 || !f.bas || f.bas > taille.h) ecart(`${nom} : la fenêtre Partager doit défiler (${f.defile} px, bas du réglage ${Math.round(f.bas)} sur ${taille.h})`);
        if (f.boutons.length !== 2 || f.boutons.some((h) => h < 44)) ecart(`${nom} : boutons trop petits pour le doigt (${f.boutons.join(", ") || "aucun"})`);
        await page.screenshot({ path: join(sortie, `apparence-${taille.w}x${taille.h}-sombre.png`) });
        await page.locator('#look [data-theme-choice="clair"]').click(); await page.waitForTimeout(500);
        if ((await fond(page)).panneau !== CLAIR) ecart(`${nom} : « Clair » ne change pas l'écran tout de suite`);
        await page.screenshot({ path: join(sortie, `apparence-${taille.w}x${taille.h}-clair.png`) });
        await page.reload(); await listePrete(page);
        if ((await fond(page)).panneau !== CLAIR) ecart(`${nom} : « Clair » est oublié à la réouverture`);
        await imagesDuTheme(page, "clair").catch(() => ecart(`${nom} : la liste ne suit pas le choix « Clair »`));
        await page.locator('#k-lines .kl-row[data-line-id="lyon-annecy"]').click(); await formulairePret(page);
        await choisirTheme(page, "sombre");
        if ((await fond(page)).panneau !== SOMBRE) ecart(`${nom} : impossible de revenir au sombre`);
      } catch (e) { ecart(`${nom} : ${e.message.split("\n")[0]}`); } finally { await contexte.close(); }
    }
  }

  // Le K+ rejoint sa place en haut à gauche : animation arrêtée puis relue image par image (60 par seconde).
  if (PARTIES.includes("envol")) {
    console.log("K+ vers la liste");
    const versLaListe = async (taille, theme, extra = {}) => {
      const { contexte, page } = await ouvrir(taille, "light", { reducedMotion: "no-preference", ...extra });
      await garderTheme(page, theme); await page.clock.setFixedTime(new Date(JOUR_2027));
      // Figée dès son départ : sur un PC chargé, guetter de l'extérieur un instant de moins d'une seconde peut le rater.
      await page.addInitScript(() => {
        localStorage.setItem("krono-ligne", JSON.stringify({ line: "lyon-annecy" }));
        new MutationObserver((_, o) => {
          if (!document.getElementById("splash")?.classList.contains("to-lines")) return;
          o.disconnect(); window.envol = document.getAnimations().filter((a) => a.effect.getComputedTiming().iterations !== Infinity); window.envol.forEach((a) => a.pause());
        }).observe(document, { subtree: true, attributes: true, attributeFilter: ["class"] });
      });
      await page.goto(adresse(taille));
      await page.waitForFunction(() => window.envol, null, { timeout: 60000 }).catch(async (e) => { throw new Error(`K+ pas parti (${await page.evaluate(() => `${document.getElementById("splash")?.className}, liste ${!document.getElementById("k-lines")?.hidden}`)}) : ${e.message}`); });
      return { contexte, page };
    };
    for (const [taille, theme, extra] of [[TOUTES[0], "sombre"], [TOUTES[0], "clair"], [TOUTES[3], "sombre"], [{ w: 1280, h: 800 }, "sombre", { deviceScaleFactor: 1, isMobile: false, hasTouch: false }]]) {
      const nom = `${taille.w}x${taille.h} ${theme}, K+`, { contexte, page } = await versLaListe(taille, theme, extra);
      try {
        const m = await page.evaluate(() => {
          const svg = document.querySelector("#splash svg"), k = svg.querySelector(".k"), but = document.querySelector("#k-lines .kl-mark path");
          const anims = window.envol; // une animation arrivée au bout disparaît de getAnimations()
          const duree = Math.max(...anims.filter((a) => a.effect.target === svg).map((a) => a.effect.getComputedTiming().endTime));
          const a = (t) => { anims.forEach((x) => { x.currentTime = t; }); const r = k.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, r.width]; };
          const pas = []; for (let t = 0; t <= duree; t += 1000 / 60) pas.push(a(t)); const fin = a(duree - 0.01), c = but.getBoundingClientRect();
          const vitesses = pas.slice(1).map((p, i) => Math.hypot(p[0] - pas[i][0], p[1] - pas[i][1]));
          const total = Math.hypot(fin[0] - pas[0][0], fin[1] - pas[0][1]);
          // Lisibilité : le K+ ne passe jamais sur un titre ou un bandeau déjà visible, et le K ne se fond pas dans le fond.
          const titre = document.getElementById("kl-title"), blocs = [titre, ...document.querySelectorAll("#kl-list > li")], texte = document.createRange(); texte.selectNodeContents(titre);
          const rvb = (c) => c.match(/[\d.]+/g).slice(0, 3).map(Number), lum = (c) => { const [r, v, b] = c.map((x) => { x /= 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * v + 0.0722 * b; };
          const clair = document.documentElement.dataset.theme === "clair", page = clair ? [246, 249, 255] : [8, 17, 47], voile = [14, 26, 77];
          let chevauche = 0, efface = 0, complet = 0;
          for (let t = 0; t <= 2400; t += 1000 / 60) {
            a(t); const r = k.getBoundingClientRect(), droite = r.left + r.width * 1.89;
            if (t < duree) {
              if (blocs.some((e) => { const b = e === titre ? texte.getBoundingClientRect() : e.getBoundingClientRect(); return Number(getComputedStyle(e).opacity) > 0.1 && r.left < b.right && droite > b.left && r.top < b.bottom - 1 && r.bottom > b.top + 1; })) chevauche += 1000 / 60;
              const o = Number(getComputedStyle(document.getElementById("splash"), "::before").opacity), fond = page.map((x, i) => voile[i] * o + x * (1 - o)), l = [lum(rvb(getComputedStyle(k).fill)), lum(fond)].sort((x, y) => y - x);
              if ((l[0] + 0.05) / (l[1] + 0.05) < 3) efface += 1000 / 60;
            }
            if (!complet && blocs.every((e) => Number(getComputedStyle(e).opacity) > 0.98)) complet = t;
          }
          a(0);
          return { titreAnnonce: document.activeElement === titre, chevauche, efface, complet, duree, total, pointe: Math.max(...vitesses), depart: vitesses[0], ecartPlace: Math.hypot(fin[0] - c.left - c.width / 2, fin[1] - c.top - c.height / 2), ecartTaille: Math.abs(fin[2] - c.width) };
        });
        console.log(`  ${nom} : ${Math.round(m.duree)} ms, ${Math.round(m.total)} px, au plus ${m.pointe.toFixed(1)} px par image, départ ${m.depart.toFixed(1)}, liste complète à ${Math.round(m.complet)} ms`);
        if (m.chevauche > 0) ecart(`${nom} : passe sur un texte déjà visible (${Math.round(m.chevauche)} ms)`);
        if (!m.titreAnnonce) ecart(`${nom} : le titre n'est pas annoncé au lecteur d'écran`);
        if (m.efface > 0) ecart(`${nom} : le K se fond dans le fond (${Math.round(m.efface)} ms)`);
        if (!m.complet || m.complet > 1600) ecart(`${nom} : liste complète trop tard (${Math.round(m.complet)} ms)`);
        if (m.depart > m.total * 0.01) ecart(`${nom} : part d'un coup (${m.depart.toFixed(1)} px dès la 1re image)`);
        if (m.pointe > m.total * 0.05) ecart(`${nom} : trop rapide (${m.pointe.toFixed(1)} px en une image sur ${Math.round(m.total)})`);
        if (m.duree > 1200) ecart(`${nom} : trop long (${Math.round(m.duree)} ms)`);
        if (m.ecartPlace > 0.6 || m.ecartTaille > 0.6) ecart(`${nom} : n'arrive pas exactement à sa place (${m.ecartPlace.toFixed(1)} px, taille ${m.ecartTaille.toFixed(1)} px)`);
        // Pellicule pour l'œil : huit instants de l'ouverture.
        if (option("--pellicule")) for (const t of [0, 200, 400, 600, 800, 1000, 1200, 1500]) {
          await page.evaluate((x) => window.envol.forEach((a) => { a.currentTime = x; }), t);
          await page.screenshot({ path: join(sortie, `envol-${taille.w}-${theme}-${String(t).padStart(4, "0")}.png`) });
        }
        await page.evaluate(() => window.envol.forEach((a) => a.play()));
        await listePrete(page);
      } catch (e) { ecart(`${nom} : ${e.message.split("\n")[0]}`); } finally { await contexte.close(); }
    }
    // Agent pressé : il touche sa ligne dès qu'elle apparaît, sans attendre la fin.
    const { contexte, page } = await versLaListe(TOUTES[0], "sombre");
    try {
      const touchee = await page.evaluate(async () => {
        const b = document.querySelector('#k-lines [data-line-id="lyon-geneve"]'), r = b.getBoundingClientRect(), debut = performance.now();
        const dessus = () => document.elementFromPoint(r.left + 60, r.top + r.height / 2)?.closest(".kl-row") === b;
        const tropTot = dessus(); let vue = 0; window.envol.forEach((a) => a.play());
        while (!dessus() || Number(getComputedStyle(b.parentElement).opacity) < 0.5) { if (performance.now() - debut > 4000) return { vue: -1, tropTot }; await new Promise(requestAnimationFrame); }
        vue = performance.now() - debut; const enVol = document.getElementById("splash").classList.contains("to-lines"); b.click(); return { vue, tropTot, enVol };
      });
      if (touchee.tropTot) ecart("K+ : une ligne encore invisible peut être touchée par erreur");
      if (!touchee.enVol) ecart("K+ : il faut attendre la fin de l'animation pour toucher une ligne");
      await formulairePret(page);
      const propre = await page.evaluate(() => { const s = document.getElementById("splash"); return s.classList.contains("out") && !s.classList.contains("to-lines") && getComputedStyle(document.querySelector("#k-lines .kl-mark")).visibility === "visible"; });
      if (!propre) ecart("K+ : reste en suspens après un appui pendant l'animation");
    } catch (e) { ecart(`K+, appui pendant l'animation : ${e.message.split("\n")[0]}`); } finally { await contexte.close(); }
  }

  // Ouvertures avec un film en retard, animations comprises : le film est retenu, puis livré au moment choisi.
  if (PARTIES.includes("ouvertures")) {
    console.log("ouvertures, film en retard");
    const essai = async (nom, garde, deroule, extra = {}) => {
      const { contexte, page } = await ouvrir(TOUTES[0], "light", { reducedMotion: "no-preference", ...extra });
      try {
        let livrer; const livre = new Promise((ok) => { livrer = ok; });
        // Même module de film, qui note en plus la gare de chaque arrivée du train.
        await page.route("**/film-scene17.js*", async (route) => {
          const reponse = await route.fetch(), code = await reponse.text(), note = code.replace("arrive({still=false}={}){", "arrive({still=false}={}){(window.arrivees??=[]).push(names.from);");
          if (note === code) ecart(`${nom} : le module du film a changé, l'essai ne compte plus les arrivées`);
          await livre; await route.fulfill({ response: reponse, body: note });
        });
        await page.clock.setFixedTime(new Date(JOUR_2027));
        await page.addInitScript((valeurs) => { for (const [cle, valeur] of Object.entries(valeurs)) if (localStorage.getItem(cle) === null) localStorage.setItem(cle, valeur); }, garde);
        await page.goto(adresse(TOUTES[0]));
        await deroule({
          page, refuser: (texte) => ecart(`${nom} : ${texte}`),
          choisir: (ligne) => page.locator(`#k-lines .kl-row[data-line-id="${ligne}"]`).click(),
          livrerFilm: async () => { livrer(); await page.waitForFunction(() => !!window.kronoPreview, null, { timeout: 30000 }); await page.waitForTimeout(1500); },
          etatFilm: () => page.evaluate(() => ({ visible: document.getElementById("scene").classList.contains("is3d"), arrivees: window.arrivees ?? [],
            appliInerte: document.getElementById("app").inert, liste: !document.getElementById("k-lines").hidden })),
        });
      } catch (e) { ecart(`${nom} : ${e.message}`); } finally { await contexte.close(); }
    };
    await essai("calcul avant le film", {}, async ({ page, choisir, livrerFilm, etatFilm, refuser }) => {
      await listePrete(page); await choisir("lyon-annecy"); await formulairePret(page);
      await page.locator("#go").click();
      await page.waitForFunction(() => document.getElementById("screen").classList.contains("is-result"));
      await livrerFilm();
      if (!(await etatFilm()).visible) refuser("le film reste caché sur le résultat");
      await page.locator("#again").click(); await page.waitForTimeout(900);
      const fin = await etatFilm();
      if (!fin.visible) refuser("le film reste caché après « Nouveau calcul »");
      if (fin.arrivees.length) refuser(`le train arrive après coup (${fin.arrivees.join(", ")})`);
    });
    // Page rechargée (navigateur) puis retour pendant le K+ : la liste s'affiche une fois, le train ne part qu'après le choix.
    for (const [nom, extra] of [["retour pendant le K+", {}], ["ordinateur, retour pendant le K+", { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false }]]) {
      await essai(nom, {}, async ({ page, choisir, livrerFilm, etatFilm, refuser }) => {
        await listePrete(page); await choisir("lyon-annecy"); await formulairePret(page);
        await page.reload({ waitUntil: "domcontentloaded" }); await page.waitForTimeout(400);
        await page.evaluate(() => history.back()); await listePrete(page);
        await livrerFilm(); await page.waitForTimeout(1500);
        const attente = await etatFilm();
        if (!attente.liste || !attente.appliInerte) refuser("l'écran habituel redevient actif derrière la liste");
        if (attente.arrivees.length) refuser(`le train arrive derrière la liste (${attente.arrivees.join(", ")})`);
        await choisir("geneve-valence-ville"); await formulairePret(page); await page.waitForTimeout(1200);
        const fin = await etatFilm();
        if (fin.arrivees.join() !== "Genève Cornavin" || !fin.visible) refuser(`arrivées du train : ${fin.arrivees.join(", ") || "aucune"} (une seule attendue, à Genève Cornavin)`);
      }, extra);
    }
    // La liste à chaque ouverture, la dernière ligne entourée. Un aller-retour rapide garde l'écran ; après 30 minutes, l'appli se rouvre.
    await essai("réouvertures", {}, async ({ page, choisir, livrerFilm, refuser }) => {
      const entouree = () => page.evaluate(() => [...document.querySelectorAll("#k-lines .kl-last")].map((r) => r.dataset.lineId).join());
      const absence = async (minutes) => {
        const basculer = (cache) => page.evaluate((c) => { Object.defineProperty(document, "hidden", { value: c, configurable: true }); document.dispatchEvent(new Event("visibilitychange")); }, cache);
        const depart = await page.evaluate(() => Date.now());
        await basculer(true); await page.clock.setFixedTime(new Date(depart + minutes * 60000)); await basculer(false);
      };
      await listePrete(page); await choisir("lyon-annecy"); await formulairePret(page); await livrerFilm();
      await page.reload(); await listePrete(page).catch(() => refuser("la liste ne revient pas à la réouverture"));
      if (await entouree() !== "lyon-annecy") refuser(`ligne entourée à la réouverture : ${await entouree() || "aucune"}`);
      await choisir("lyon-annecy"); await formulairePret(page); await page.locator("#go").click();
      await page.waitForFunction(() => document.getElementById("screen").classList.contains("is-result")); await page.waitForTimeout(800);
      await absence(10); await page.waitForTimeout(1500);
      const garde = await page.evaluate(() => document.getElementById("k-lines").hidden && document.getElementById("screen").classList.contains("is-result"));
      if (!garde) refuser("le résultat est perdu après 10 minutes dans une autre appli");
      await absence(31); await listePrete(page).catch(() => refuser("la liste ne s'affiche pas après 31 minutes"));
      if (await entouree() !== "lyon-annecy") refuser(`ligne entourée après 31 minutes : ${await entouree() || "aucune"}`);
      const etapes = await page.evaluate(() => history.state?.d || 0);
      if (etapes) refuser(`${etapes} appui(s) sur Retour sans effet après la réouverture`);
    });
    await essai("changement de ligne avant le film", {}, async ({ page, choisir, livrerFilm, etatFilm, refuser }) => {
      await listePrete(page); await choisir("lyon-annecy"); await formulairePret(page);
      await page.locator("#from").click();
      await page.waitForFunction(() => document.getElementById("sheet-station").classList.contains("open")); await page.waitForTimeout(500);
      await page.locator("#change-line").click(); await listePrete(page); await livrerFilm();
      const attente = await etatFilm();
      if (attente.arrivees.length) refuser(`le train arrive derrière la liste (${attente.arrivees.join(", ")})`);
      await choisir("geneve-valence-ville"); await formulairePret(page);
      const fin = await etatFilm();
      if (fin.arrivees.join() !== "Genève Cornavin" || !fin.visible) refuser(`arrivées du train : ${fin.arrivees.join(", ") || "aucune"} (une seule attendue, à Genève Cornavin)`);
    });
    // 1er janvier : un téléphone qui servait déjà en 2026 retrouve Lyon – Genève entourée ; un téléphone neuf, aucune ligne.
    const choix2026 = { "krono-choix": JSON.stringify({ t: 0, from: "lyon-part-dieu", to: "geneve", travelers: [{ type: "adult", profileId: "adult-none" }] }) };
    for (const [nom, garde, attendu] of [["1re ouverture, agent de 2026", choix2026, "lyon-geneve"], ["1re ouverture, téléphone neuf", {}, ""]]) {
      await essai(nom, garde, async ({ page, refuser }) => {
        await listePrete(page);
        const entourees = await page.evaluate(() => [...document.querySelectorAll("#k-lines .kl-last")].map((r) => r.dataset.lineId).join());
        if (entourees !== attendu) refuser(`ligne entourée : ${entourees || "aucune"} (attendu : ${attendu || "aucune"})`);
      });
    }
  }

  // Sans réseau : l'appli installée garde la liste et les 16 images.
  if (PARTIES.includes("reseau")) {
    console.log("sans réseau");
    const { contexte, page } = await ouvrir(REFERENCE, "light", { serviceWorkers: "allow" });
    await page.clock.setFixedTime(new Date(JOUR_2027));
    await page.goto(adresse(REFERENCE));
    await listePrete(page);
    const enCache = await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      for (let i = 0; i < 120; i++) {
        const noms = (await Promise.all((await caches.keys()).map(async (k) => (await (await caches.open(k)).keys()).map((r) => new URL(r.url).pathname)))).flat();
        const images = noms.filter((n) => /^\/assets\/lignes\/(clair|sombre)\/.+\.webp$/.test(n));
        if (images.length >= 16 && noms.includes("/app.html")) return images.length;
        await new Promise((ok) => setTimeout(ok, 500));
      }
      return 0;
    });
    if (enCache < 16) ecart(`sans réseau : ${enCache} images de bandeau en cache au lieu de 16`);
    await contexte.setOffline(true);
    await page.reload();
    await listePrete(page).catch(() => ecart("sans réseau : la liste ne s'affiche pas"));
    await imagesDuTheme(page, "sombre").catch(() => ecart("sans réseau : images sombres absentes"));
    await page.screenshot({ path: join(sortie, "sans-reseau-390x844-sombre.png") });
    await page.evaluate(() => localStorage.setItem("krono-theme", "clair")); await page.reload();
    await listePrete(page).catch(() => ecart("sans réseau : la liste claire ne s'affiche pas"));
    await imagesDuTheme(page, "clair").catch(() => ecart("sans réseau : images claires absentes"));
    await contexte.close();
  }

  // Passage de minuit : appli ouverte le 31/12 à 23 h 59, « Calculer » après minuit recharge, puis la liste.
  if (PARTIES.includes("minuit")) {
    console.log("passage de minuit");
    const { contexte, page } = await ouvrir(REFERENCE, "light");
    await page.clock.setFixedTime(new Date("2026-12-31T23:59:30"));
    await page.goto(adresse(REFERENCE));
    await formulairePret(page);
    const annee = await page.locator("#tariff-date").textContent();
    if (!/2026/.test(annee)) ecart(`minuit : avant minuit, « ${annee.trim()} » au lieu des tarifs 2026`);
    await page.clock.setFixedTime(new Date("2027-01-01T00:00:20"));
    await Promise.all([page.waitForEvent("load"), page.locator("#go").click()]);
    await listePrete(page).catch(() => ecart("minuit : la liste ne s'affiche pas après minuit"));
    await page.screenshot({ path: join(sortie, "minuit-390x844.png") });
    await contexte.close();
  }
} finally {
  await navigateur.close();
  serveur.close();
}

const rapport = ecarts.length ? `${ecarts.length} écart(s) :\n${ecarts.map((e) => `- ${e}`).join("\n")}\n` : PARTIES.length < 7 ? `Aucun écart (parties vérifiées : ${PARTIES.join(", ")}).\n` : "Aucun écart : blocs identiques en 2026 et 2027, bandeaux lisibles, thème, ouvertures, hors ligne et minuit conformes.\n";
await writeFile(join(sortie, "rapport.txt"), rapport);
console.log(`\n${rapport}Captures : ${sortie}`);
process.exit(ecarts.length ? 1 : 0);
