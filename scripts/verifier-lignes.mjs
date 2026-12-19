// Contrôles d'une campagne à plusieurs lignes TER (bloc « next » avec « lines »).
// Utilisé par verify-app-data.mjs avant chaque publication, et par les essais.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// next : campagne suivante ; publicDir : URL du dossier public/ (pour vérifier les images des bandeaux).
export async function checkNextLines(next, publicDir) {
  const campaign = `Tarifs ${next.meta?.year}`;
  assert.deepEqual(Object.keys(next).sort(), ["from", "lines", "meta", "pairs", "profiles", "stations"],
    `${campaign} : la campagne à plusieurs lignes contient from, meta, stations, lines, profiles et pairs`);
  const stations = new Set(next.stations.map(({ id }) => id));
  assert.equal(stations.size, next.stations.length, `${campaign} : gare en double`);
  const profiles = new Set(next.profiles.map(({ id }) => id));
  const lineIds = next.lines.map(({ id }) => id);
  assert.equal(new Set(lineIds).size, lineIds.length, `${campaign} : ligne en double`);
  const order = new Map(next.stations.map(({ id }, index) => [id, index]));
  const keyOf = (a, b) => (order.get(a) < order.get(b) ? `${a}|${b}` : `${b}|${a}`);

  const used = new Set();
  for (const line of next.lines) {
    for (const id of line.stations) assert.ok(stations.has(id), `${campaign}, ${line.id} : gare inconnue ${id}`);
    assert.ok(line.stations.length >= 2, `${campaign}, ${line.id} : au moins deux gares`);
    assert.ok(line.origin && line.destination, `${campaign}, ${line.id} : nom du bandeau incomplet`);
    for (const alias of line.aliases) {
      assert.ok(line.stations.includes(alias.sameFaresAs), `${campaign}, ${line.id} : gare assimilée sans sa gare de référence`);
      assert.ok(!stations.has(alias.id), `${campaign}, ${line.id} : une gare assimilée n'est pas une gare de la liste`);
    }
    for (const id of line.profiles) assert.ok(profiles.has(id), `${campaign}, ${line.id} : carte inconnue ${id}`);
    for (const required of ["adult-none", "child-none"]) {
      assert.ok(line.profiles.includes(required), `${campaign}, ${line.id} : la carte ${required} est obligatoire`);
    }
    line.stations.forEach((a, i) => line.stations.slice(i + 1).forEach((b) => {
      const key = keyOf(a, b);
      used.add(key);
      const route = next.pairs[key];
      assert.ok(route, `${campaign}, ${line.id} : trajet sans prix ${key}`);
      for (const id of line.profiles) {
        assert.ok(route.fares[id], `${campaign}, ${line.id} : prix absent pour ${key} / ${id}`);
      }
    }));
    for (const [theme, path] of Object.entries(line.images)) {
      assert.ok(["light", "dark"].includes(theme), `${campaign}, ${line.id} : thème d'image inconnu ${theme}`);
      await readFile(new URL(path, publicDir)).catch(() => assert.fail(`${campaign}, ${line.id} : image absente ${path}`));
    }
  }
  assert.deepEqual(Object.keys(next.pairs).sort(), [...used].sort(), `${campaign} : trajets en trop ou manquants`);
  let amounts = 0;
  for (const [key, route] of Object.entries(next.pairs)) {
    assert.deepEqual(Object.keys(route), ["fares"], `${campaign} : ${key} ne contient que ses prix`);
    for (const [id, fares] of Object.entries(route.fares)) {
      assert.ok(profiles.has(id), `${campaign} : carte inconnue ${id} sur ${key}`);
      assert.equal(fares.length, 2, `${campaign} : deux classes attendues : ${key} / ${id}`);
      assert.ok(fares.every((fare) => Number.isInteger(fare) && fare >= 120), `${campaign} : tarif sous le plancher de 1,20 € : ${key} / ${id}`);
      assert.ok(fares.every((fare) => fare <= 15000), `${campaign} : tarif au-dessus de 150,00 € : ${key} / ${id}`);
      assert.ok(fares[1] >= fares[0], `${campaign} : la 1re doit être supérieure ou égale à la 2de : ${key} / ${id}`);
      amounts += 1;
    }
  }
  assert.equal(next.meta.audit.tariffLines, amounts, `${campaign} : nombre de prix publiés`);
  assert.equal(next.meta.audit.relations, Object.keys(next.pairs).length, `${campaign} : nombre de trajets`);
  assert.equal(next.meta.audit.lines, next.lines.length, `${campaign} : nombre de lignes`);
}
