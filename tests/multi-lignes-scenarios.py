"""Scénarios du multi-lignes 2027, exécutés dans des dossiers temporaires.

Lancement : python3 tests/multi-lignes-scenarios.py [nom_du_scénario ...]
Sans argument, tous les scénarios sont joués.
"""
import json
import runpy
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
importer = runpy.run_path(str(ROOT / "scripts/import-tarifs-excel.py"))
read_sheet = importer["read_sheet"]
LIGNES = ROOT / "gestion-tarifs/lignes-2027.json"
BASE = ROOT / "public/tarifs-base.json"


def run(*args, ok=True):
    result = subprocess.run([sys.executable, *map(str, args)], cwd=ROOT, text=True, capture_output=True)
    if ok:
        assert result.returncode == 0, result.stdout + result.stderr
    return result


def preparer(dossier: Path) -> Path:
    sortie = dossier / "classeur-2027.xlsx"
    run("scripts/preparer-classeur-campagne.py", "--lignes", LIGNES, "--annee", 2027,
        "--a-partir-du", "2027-01-01", "--sortie", sortie)
    return sortie


def lignes_tarifs(classeur: Path) -> list[dict[str, str]]:
    rows = read_sheet(classeur, "Tarifs")
    entetes = {colonne: str(valeur) for colonne, valeur in rows[4].items() if valeur}
    return [{entetes[c]: ("" if v is None else str(v)) for c, v in rows[n].items() if c in entetes}
            for n in sorted(rows) if n >= 5]


def scenario_classeur_prepare():
    lignes = json.loads(LIGNES.read_text(encoding="utf-8"))
    base = json.loads(BASE.read_text(encoding="utf-8"))
    with tempfile.TemporaryDirectory(prefix="krono-lignes-") as dossier:
        classeur = preparer(Path(dossier))
        entetes = [str(v) for _, v in sorted(read_sheet(classeur, "Tarifs")[4].items()) if v]
        assert entetes[:3] == ["Ligne", "Départ", "Arrivée"], entetes
        tarifs = lignes_tarifs(classeur)
        assert len(tarifs) == 3708, len(tarifs)
        triplets = {(t["Ligne"], t["Clé relation"], t["Identifiant profil"]) for t in tarifs}
        assert len(triplets) == 3708, "triplets (ligne, clé, profil) en double"
        profils = {t["Identifiant profil"] for t in tarifs}
        assert len(profils) == 18 and "adult-liberte-nationale" not in profils, sorted(profils)
        assert all(t.get("Prix 2de (€)", "") == "" and t.get("Prix 1re (€)", "") == "" for t in tarifs)
        assert not any("lyon-perrache" in t["Clé relation"] for t in tarifs)
        assert {t["Ligne"] for t in tarifs} == {l["id"] for l in lignes["lines"]}

        ordre = {s["id"]: i for i, s in enumerate(lignes["stations"])}
        nom = {s["id"]: s["name"] for s in lignes["stations"]}
        for t in tarifs:
            a, b = t["Clé relation"].split("|")
            assert ordre[a] < ordre[b], t["Clé relation"]
        premiere = next(t for t in tarifs if t["Ligne"] == "geneve-valence-ville")
        assert (premiere["Départ"], premiere["Arrivée"]) == (nom["geneve"], nom["bellegarde-sur-valserine"]), premiere

        profils_feuille = read_sheet(classeur, "Profils")
        entetes_profils = {str(v): c for c, v in profils_feuille[3].items() if v}
        assert "Texte affiché" in entetes_profils, entetes_profils
        etat_2026 = {p["id"]: p["status"] for p in base["profiles"]}
        lus = {str(r[entetes_profils["Identifiant"]]): str(r.get(entetes_profils["Texte affiché"]) or "")
               for n, r in profils_feuille.items() if n >= 4 and r.get(entetes_profils["Identifiant"])}
        assert len(lus) == 18, len(lus)
        assert all(texte and texte == etat_2026[identifiant] for identifiant, texte in lus.items()), lus


# ---------------------------------------------------------------- kilomètres et courbe d'essai
# Fichiers d'ESSAI fabriqués ici : la vraie courbe et le vrai relevé des km sont internes, jamais dans ce dépôt.
courbe_outil = runpy.run_path(str(ROOT / "scripts/courbe-tarifaire.py"))
ENTETE_KM = ("Itinéraire;Départ;Arrivée;Km parcours;Somme des tronçons (km);Écart somme moins parcours (km);"
             "Arrêts consécutifs;Méthode;2de (€);1re (€);TER;Date voyage ou relevé;Source des prix;"
             "Km équivalents au tarif 2026;Écart parcours moins équivalent tarifaire (km)")


def ligne_km(itineraire, depart, arrivee, parcours, equivalent="", somme="", prix2de="", prix1re=""):
    return f"{itineraire};{depart};{arrivee};{parcours};{somme};;;;{prix2de};{prix1re};;;;{equivalent};\n"


def ecrire_km(dossier: Path, lignes_km: list[str]) -> Path:
    chemin = dossier / "km.csv"
    chemin.write_text(ENTETE_KM + "\n" + "".join(lignes_km), encoding="utf-8")
    return chemin


def lignes_essai(*gares):
    noms = {"lyon-part-dieu": "Lyon Part-Dieu", "culoz": "Culoz", "amberieu-en-bugey": "Ambérieu-en-Bugey"}
    return {"stations": [{"id": g, "name": noms[g], "kmNames": [noms[g]]} for g in noms],
            "lines": [{"id": f"essai-{n}", "kmItinerary": f"Essai {n}", "stations": list(ligne),
                       "aliases": [{"id": "lyon-perrache", "name": "Lyon Perrache", "sameFaresAs": "lyon-part-dieu",
                                    "placement": "before"}]}
                      for n, ligne in enumerate(gares, start=1)]}


def courbe_essai(dossier: Path) -> tuple[Path, dict]:
    colonnes = courbe_outil["COLONNES"]

    def ligne(km):
        valeurs = []
        for plein, plancher in ((300 + 20 * km, 120), (((300 + 20 * km) * 15) // 100 * 10, 180)):
            for colonne in colonnes:
                reduction = 0 if colonne == "plein" else float(colonne)
                valeurs.append(max(plancher, int(round(plein * (100 - reduction) / 1000)) * 10))
        return valeurs

    essai = {km: ligne(km) for km in range(1, 300)}
    chemin = dossier / "courbe-essai.csv"
    courbe_outil["ecrire_courbe"](essai, chemin)
    return chemin, essai


def arret_attendu(fonction, *args) -> str:
    try:
        fonction(*args)
    except SystemExit as erreur:
        return str(erreur)
    raise AssertionError("L'outil aurait dû s'arrêter")


def scenario_km_equivalents():
    with tempfile.TemporaryDirectory(prefix="krono-km-") as dossier:
        km = ecrire_km(Path(dossier), [
            ligne_km("Essai 1", "Lyon Part-Dieu", "Culoz", 222, equivalent=211),
            ligne_km("Essai 1", "Lyon Part-Dieu", "Ambérieu-en-Bugey", 111),
            ligne_km("Essai 1", "Ambérieu-en-Bugey", "Culoz", "", somme=99),
            ligne_km("Essai 1", "Lyon Perrache", "Culoz", 233),
        ])
        lus = courbe_outil["lire_km_itineraires"](km, lignes_essai(("lyon-part-dieu", "amberieu-en-bugey", "culoz")))
        assert lus == {frozenset(("lyon-part-dieu", "culoz")): 211, frozenset(("lyon-part-dieu", "amberieu-en-bugey")): 111,
                       frozenset(("amberieu-en-bugey", "culoz")): 99}, lus


def scenario_km_contradictoires():
    with tempfile.TemporaryDirectory(prefix="krono-km-") as dossier:
        km = ecrire_km(Path(dossier), [
            ligne_km("Essai 1", "Lyon Part-Dieu", "Ambérieu-en-Bugey", 111),
            ligne_km("Essai 2", "Lyon Part-Dieu", "Ambérieu-en-Bugey", 122),
        ])
        message = arret_attendu(courbe_outil["lire_km_itineraires"], km,
                                lignes_essai(("lyon-part-dieu", "amberieu-en-bugey"), ("lyon-part-dieu", "amberieu-en-bugey")))
        assert "Essai 1" in message and "Essai 2" in message and "111" in message and "122" in message, message


def scenario_km_dans_le_depot():
    message = arret_attendu(courbe_outil["lire_km_itineraires"], ROOT / "gestion-tarifs/km.csv",
                            lignes_essai(("lyon-part-dieu", "culoz")))
    assert "dépôt" in message, message


def scenario_km_absents():
    with tempfile.TemporaryDirectory(prefix="krono-km-") as dossier:
        km = ecrire_km(Path(dossier), [ligne_km("Essai 1", "Lyon Part-Dieu", "Culoz", 222)])
        message = arret_attendu(courbe_outil["lire_km_itineraires"], km,
                                lignes_essai(("lyon-part-dieu", "amberieu-en-bugey", "culoz")))
        assert "Ambérieu-en-Bugey" in message, message


def scenario_remplissage_lignes():
    lignes = json.loads(LIGNES.read_text(encoding="utf-8"))
    position = {s["id"]: 7 * (i + 1) for i, s in enumerate(lignes["stations"])}
    nom = {s["id"]: s["name"] for s in lignes["stations"]}
    with tempfile.TemporaryDirectory(prefix="krono-lignes-") as dossier:
        dossier = Path(dossier)
        classeur = preparer(dossier)
        chemin_courbe, essai = courbe_essai(dossier)
        rangs = []
        for ligne in lignes["lines"]:
            gares = ligne["stations"]
            for i, a in enumerate(gares):
                for b in gares[i + 1:]:
                    prix = ("3,00", "4,50") if (a, b) == ("lyon-part-dieu", "meximieux-perouges") else ("", "")
                    distance = abs(position[a] - position[b])
                    if (a, b) == ("geneve", "grenoble"):  # seule la somme des tronçons est connue
                        rangs.append(ligne_km(ligne["kmItinerary"], nom[a], nom[b], "", somme=distance))
                        continue
                    rangs.append(ligne_km(ligne["kmItinerary"], nom[a], nom[b], distance,
                                          prix2de=prix[0], prix1re=prix[1]))
        rangs.append(ligne_km("Lyon – Genève", "Lyon Perrache", "Culoz", 999))
        km = ecrire_km(dossier, rangs)
        rempli = dossier / "rempli.xlsx"
        resultat = run("scripts/courbe-tarifaire.py", "remplir-classeur", "--classeur", classeur, "--courbe", chemin_courbe,
                       "--km", km, "--lignes", LIGNES, "--sortie", rempli)
        colonnes, hors_courbe = courbe_outil["COLONNES"], courbe_outil["HORS_COURBE"]
        profil_colonne = courbe_outil["COLONNE_DU_PROFIL"][2027]
        prix_de_la_paire = {}
        for t in lignes_tarifs(rempli):
            profil, cle = t["Identifiant profil"], t["Clé relation"]
            deuxieme, premiere = t["Prix 2de (€)"], t["Prix 1re (€)"]
            if profil in hors_courbe:
                assert deuxieme == "" and premiere == "", (t["Ligne"], cle, profil)
                continue
            a, b = cle.split("|")
            rang = colonnes.index(profil_colonne[profil])
            attendu = essai[abs(position[a] - position[b])]
            assert importer["to_cents"](deuxieme, "H") == attendu[rang], (t["Ligne"], cle, profil, deuxieme)
            assert importer["to_cents"](premiere, "I") == attendu[len(colonnes) + rang], (t["Ligne"], cle, profil)
            assert prix_de_la_paire.setdefault((cle, profil), (deuxieme, premiere)) == (deuxieme, premiere), cle
        rapport = resultat.stdout
        assert "Lyon Part-Dieu – Meximieux – Pérouges" in rapport and "3,00 €" in rapport, rapport
        assert "999" not in rapport, "Les trajets de Lyon Perrache ne doivent pas être lus"
        somme = rapport[rapport.index("somme des tronçons"):]
        assert "Genève Cornavin – Grenoble" in somme, rapport


# ---------------------------------------------------------------- import de la campagne à huit lignes
import zipfile
from xml.etree import ElementTree as ET

MAIN, NS = importer["MAIN_NS"], importer["NS"]
_DOSSIER = tempfile.TemporaryDirectory(prefix="krono-import-")
_RANGEE = {}


def changer_cases(source: Path, destination: Path, changements: dict[str, dict[str, object]]) -> Path:
    """Copie du classeur avec quelques cases changées (texte, nombre, ou None pour vider)."""
    with zipfile.ZipFile(source) as entree:
        chemins = {importer["worksheet_path"](entree, feuille): cases for feuille, cases in changements.items()}
        with zipfile.ZipFile(destination, "w", zipfile.ZIP_DEFLATED) as sortie:
            for element in entree.infolist():
                contenu = entree.read(element.filename)
                if element.filename in chemins:
                    arbre = ET.fromstring(contenu)
                    for reference, valeur in chemins[element.filename].items():
                        case = arbre.find(f'.//x:c[@r="{reference}"]', NS)
                        assert case is not None, reference
                        for enfant in list(case):
                            case.remove(enfant)
                        case.attrib.pop("t", None)
                        if isinstance(valeur, str):
                            case.set("t", "inlineStr")
                            ET.SubElement(ET.SubElement(case, f"{{{MAIN}}}is"), f"{{{MAIN}}}t").text = valeur
                        elif valeur is not None:
                            ET.SubElement(case, f"{{{MAIN}}}v").text = str(valeur)
                    contenu = ET.tostring(arbre, encoding="utf-8", xml_declaration=True)
                sortie.writestr(element, contenu)
    return destination


def classeur_rempli() -> Path:
    """Classeur 2027 à huit lignes rempli depuis une courbe d'essai (Familles Nombreuses vides), daté, OUI coché."""
    if "classeur" in _RANGEE:
        return _RANGEE["classeur"]
    dossier = Path(_DOSSIER.name)
    lignes = json.loads(LIGNES.read_text(encoding="utf-8"))
    position = {st["id"]: 7 * (i + 1) for i, st in enumerate(lignes["stations"])}
    nom = {st["id"]: st["name"] for st in lignes["stations"]}
    rangs = [ligne_km(l["kmItinerary"], nom[a], nom[b], abs(position[a] - position[b]))
             for l in lignes["lines"] for i, a in enumerate(l["stations"]) for b in l["stations"][i + 1:]]
    chemin_courbe, _ = courbe_essai(dossier)
    rempli = dossier / "rempli.xlsx"
    run("scripts/courbe-tarifaire.py", "remplir-classeur", "--classeur", preparer(dossier), "--courbe", chemin_courbe,
        "--km", ecrire_km(dossier, rangs), "--lignes", LIGNES, "--sortie", rempli)
    resume = read_sheet(rempli, "Résumé")
    oui = next(n for n, r in resume.items() if str(r.get(1, "") or "").startswith(importer["CONFIRMATION_LABEL"]))
    _RANGEE["classeur"] = changer_cases(rempli, dossier / "pret.xlsx", {"Résumé": {"B6": "2026-12-18", f"B{oui}": "OUI"}})
    return _RANGEE["classeur"]


def rang_tarif(classeur: Path, ligne: str, cle: str, profil: str) -> int:
    rows = read_sheet(classeur, "Tarifs")
    entetes = {str(v): c for c, v in rows[4].items() if v}
    return next(n for n, r in rows.items() if n >= 5 and r.get(entetes["Ligne"]) == ligne
                and r.get(entetes["Clé relation"]) == cle and r.get(entetes["Identifiant profil"]) == profil)


def importer_lignes(classeur: Path, ok=True):
    sortie = Path(_DOSSIER.name) / "base-sortie.json"
    resultat = run("scripts/import-tarifs-excel.py", "--excel", classeur, "--base", BASE, "--output", sortie,
                   "--report", Path(_DOSSIER.name) / "rapport.md", "--campagne-suivante", "2027-01-01",
                   "--source", "Courbe d'essai", "--lignes", LIGNES, ok=ok)
    return resultat, (json.loads(sortie.read_text(encoding="utf-8")) if ok else None)


def scenario_import_huit_lignes():
    classeur = classeur_rempli()
    profils = read_sheet(classeur, "Profils")
    rang = next(n for n, r in profils.items() if r.get(1) == "adult-none")
    classeur = changer_cases(classeur, Path(_DOSSIER.name) / "noms.xlsx",
                             {"Profils": {f"C{rang}": "Aucune — 1 voyage", f"E{rang}": "Tarif 1 voyage appliqué."}})
    resultat, base = importer_lignes(classeur)
    nxt = base["next"]
    assert sorted(nxt) == ["from", "lines", "meta", "pairs", "profiles", "stations"], sorted(nxt)
    assert [l["id"] for l in nxt["lines"]] == [l["id"] for l in json.loads(LIGNES.read_text(encoding="utf-8"))["lines"]]
    assert len(nxt["pairs"]) == 184 and len(nxt["stations"]) == 37, (len(nxt["pairs"]), len(nxt["stations"]))
    assert all(sorted(st) == ["id", "name"] for st in nxt["stations"])
    hors = courbe_outil["HORS_COURBE"]
    attendus = [p["id"] for p in nxt["profiles"] if p["id"] not in hors]
    for ligne in nxt["lines"]:
        assert ligne["profiles"] == attendus, (ligne["id"], ligne["profiles"])
        assert ligne["images"] == {"light": f"assets/lignes/clair/{ligne['id']}.webp",
                                   "dark": f"assets/lignes/sombre/{ligne['id']}.webp"}, ligne["images"]
        assert "kmItinerary" not in ligne
    assert all(sorted(r) == ["fares"] for r in nxt["pairs"].values())
    voyage = next(p for p in nxt["profiles"] if p["id"] == "adult-none")
    assert (voyage["label"], voyage["status"]) == ("Aucune — 1 voyage", "Tarif 1 voyage appliqué."), voyage
    assert "lyon-annecy : 8 cartes Familles Nombreuses absentes" in resultat.stdout, resultat.stdout


def refus(changements: dict) -> str:
    classeur = changer_cases(classeur_rempli(), Path(_DOSSIER.name) / "refus.xlsx", changements)
    resultat, _ = importer_lignes(classeur, ok=False)
    assert resultat.returncode != 0, "Import accepté à tort"
    return resultat.stderr


def scenario_prix_contradictoires():
    classeur = classeur_rempli()
    cle = "lyon-part-dieu|amberieu-en-bugey"
    geneve, annecy = (rang_tarif(classeur, l, cle, "adult-none") for l in ("lyon-geneve", "lyon-annecy"))
    prix = read_sheet(classeur, "Tarifs")[geneve][8]
    message = refus({"Tarifs": {f"H{annecy}": round(float(prix) + 0.10, 2)}})
    assert str(geneve) in message and str(annecy) in message, message


def scenario_profil_partiel():
    classeur = classeur_rempli()
    rang = rang_tarif(classeur, "lyon-grenoble", "lyon-part-dieu|grenoble", "adult-famille-nombreuse-30")
    message = refus({"Tarifs": {f"H{rang}": 9.0, f"I{rang}": 13.0}})
    assert "lyon-grenoble" in message and "adult-famille-nombreuse-30" in message, message


def scenario_minimum():
    rang = rang_tarif(classeur_rempli(), "lyon-geneve", "lyon-part-dieu|meximieux-perouges", "adult-none")
    message = refus({"Tarifs": {f"H{rang}": 3.9}})
    assert "4,00" in message and str(rang) in message, message


def scenario_2026_intact():
    avant = json.loads(BASE.read_text(encoding="utf-8"))
    _, apres = importer_lignes(classeur_rempli())
    for cle in avant:
        if cle not in ("meta", "next"):
            assert apres[cle] == avant[cle], cle
    assert {**apres["meta"], "revision": avant["meta"]["revision"]} == avant["meta"]
    assert apres["meta"]["revision"] in (avant["meta"]["revision"], avant["meta"]["revision"] + 1)


SCENARIOS = {name: fn for name, fn in globals().items() if name.startswith("scenario_")}

if __name__ == "__main__":
    if sys.argv[1:2] == ["--base-essai"]:  # base d'essai à huit lignes, pour les contrôles côté appli
        _, base_essai = importer_lignes(classeur_rempli())
        Path(sys.argv[2]).write_text(json.dumps(base_essai, ensure_ascii=False), encoding="utf-8")
        raise SystemExit(0)
    for nom in sys.argv[1:] or SCENARIOS:
        SCENARIOS[nom]()
        print(f"ok {nom}")
