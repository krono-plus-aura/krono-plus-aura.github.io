// Logique des lignes TER (campagne 2027) : dernière ligne utilisée, gares et cartes d'une ligne, trajet gardé.
// Script classique, sans import : la page le charge avant son code, les essais le chargent dans un bac à sable.
(function () {
  "use strict";
  var LINE_KEY = "krono-ligne"; // Dernière ligne choisie : { line }.
  var SAVE_MS = 30 * 60 * 1000; // Un trajet gardé est repris pendant 30 minutes, comme aujourd'hui.

  // La liste des lignes s'affiche à chaque ouverture. Revenir dans l'appli après 30 minutes, c'est la rouvrir (le trajet
  // gardé n'est plus repris non plus) ; un retour plus rapide (appel, message) garde l'écran et la saisie.
  function reopened(hiddenAt, now) {
    return hiddenAt > 0 && now - hiddenAt >= SAVE_MS;
  }

  // Ligne entourée dans la liste : la dernière choisie. Un téléphone qui servait déjà en 2026 (trajet gardé, aucune
  // ligne choisie) était sur Lyon – Genève ; un téléphone neuf n'en a aucune.
  function lastLine(saved, lineIds, usedIn2026) {
    if (saved && lineIds.indexOf(saved.line) >= 0) return saved.line;
    return usedIn2026 && lineIds.indexOf("lyon-geneve") >= 0 ? "lyon-geneve" : null;
  }

  function lineOf(data, lineId) {
    return lineId === null ? null : (data.lines || []).find(function (line) { return line.id === lineId; }) || null;
  }

  // Gares proposées : celles de la ligne (ou de la base en 2026), avec les gares assimilées (Lyon Perrache)
  // juste avant ou après leur gare de référence. Une gare assimilée prend les prix de sa gare de référence (fare).
  function lineStations(data, lineId) {
    var line = lineOf(data, lineId);
    var byId = new Map(data.stations.map(function (s) { return [s.id, s]; }));
    var stations = line ? line.stations.map(function (id) { return byId.get(id); }) : data.stations;
    var aliases = line ? line.aliases : data.stationAliases || [];
    return stations.flatMap(function (s) {
      var near = aliases.filter(function (a) { return a.sameFaresAs === s.id; });
      var at = function (placement) {
        return near.filter(function (a) { return a.placement === placement; })
          .map(function (a) { return { id: a.id, name: a.name, fare: s.id }; });
      };
      return at("before").concat([{ id: s.id, name: s.name, fare: s.id }], at("after"));
    });
  }

  // Cartes proposées sur la ligne, dans l'ordre de la base. Une carte sans prix sur la ligne est cachée.
  function lineProfiles(data, lineId) {
    var line = lineOf(data, lineId);
    if (!line) return data.profiles;
    return data.profiles.filter(function (p) { return line.profiles.indexOf(p.id) >= 0; });
  }

  // Relations de la page des tarifs : celles de la ligne, de son départ vers son arrivée. Sans ligne (2026) :
  // toutes les relations, dans l'ordre des gares de la base. La clé de la base est gardée pour lire les prix.
  function linePairs(data, lineId) {
    var line = lineOf(data, lineId);
    var order = line ? line.stations : data.stations.map(function (s) { return s.id; });
    var pos = new Map(order.map(function (id, i) { return [id, i]; }));
    return Object.keys(data.pairs).flatMap(function (key) {
      var ends = key.split("|"), i = pos.get(ends[0]), j = pos.get(ends[1]);
      if (i === undefined || j === undefined) return [];
      var back = !!line && i > j;
      return [{ key: key, from: ends[back ? 1 : 0], to: ends[back ? 0 : 1], route: data.pairs[key], i: Math.min(i, j), j: Math.max(i, j) }];
    }).sort(function (a, b) { return a.i - b.i || a.j - b.j; })
      .map(function (r) { return { key: r.key, from: r.from, to: r.to, route: r.route }; });
  }

  // Clés du trajet gardé : la 1re est celle où l'on écrit. Sur Lyon – Genève, le trajet gardé en 2026 est repris.
  function saveKeysFor(lineId) {
    if (lineId === null) return ["krono-choix"];
    var keys = ["krono-choix:" + lineId];
    if (lineId === "lyon-geneve") keys.push("krono-choix");
    return keys;
  }

  // Un trajet gardé n'est repris que s'il a moins de 30 minutes, que ses gares sont sur la ligne, et que
  // chaque voyageur a une carte encore proposée sur la ligne. Sinon l'appli repart du trajet par défaut.
  function restorable(saved, data, lineId, now) {
    if (!saved || typeof saved !== "object" || !(now - saved.t <= SAVE_MS)) return false;
    var stations = new Map(lineStations(data, lineId).map(function (s) { return [s.id, s]; }));
    var from = stations.get(saved.from), to = stations.get(saved.to);
    if (!from || !to || from.fare === to.fare) return false;
    var travelers = saved.travelers;
    if (!Array.isArray(travelers) || !travelers.length || travelers.length > 9) return false;
    var profiles = new Map(lineProfiles(data, lineId).map(function (p) { return [p.id, p]; }));
    return travelers.every(function (t) {
      var p = t && profiles.get(t.profileId);
      return !!p && p.travelerType === t.type;
    });
  }

  // Carte retirée par la nouvelle campagne (Carte Liberté SNCF au 1er janvier) : le trajet et les autres voyageurs sont
  // gardés, seul le voyageur concerné repasse au plein tarif. « lost » garde le nom de sa carte, pour le dire à l'agent.
  // « retired » : les cartes de la base qui ne sont plus proposées aujourd'hui.
  function withoutRetired(saved, data, lineId, retired) {
    if (!saved || !Array.isArray(saved.travelers)) return saved;
    var gone = new Map(retired.map(function (p) { return [p.id, p]; }));
    var travelers = saved.travelers.map(function (t) {
      var old = t && gone.get(t.profileId);
      if (!old || old.travelerType !== t.type) return t;
      var first = lineProfiles(data, lineId).find(function (p) { return p.travelerType === t.type; });
      return first ? { type: t.type, profileId: first.id, lost: old.label.replace(/ \([^)]*\)$/, "") } : t;
    });
    return Object.assign({}, saved, { travelers: travelers });
  }

  globalThis.KronoLignes = {
    LINE_KEY: LINE_KEY,
    reopened: reopened,
    lastLine: lastLine,
    lineStations: lineStations,
    lineProfiles: lineProfiles,
    linePairs: linePairs,
    saveKeysFor: saveKeysFor,
    restorable: restorable,
    withoutRetired: withoutRetired,
  };
})();
