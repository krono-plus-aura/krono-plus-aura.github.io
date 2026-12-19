#!/usr/bin/env python3
"""Courbe tarifaire TER : prix 2de et 1re selon les km, pour chaque réduction.

La courbe reçue est un document INTERNE. Elle reste sur le PC, par exemple
dans C:\\kp\\donnees-internes, et ne doit jamais entrer dans ce dépôt public.
L'outil refuse de lire ou d'écrire une courbe rangée dans le dépôt. Seuls les
prix des trajets, lus dans la courbe, vont dans le classeur de la campagne.

Commandes :
  lire-pdf          PDF de la courbe -> fichier CSV contrôlé (prix en centimes)
  remplir-classeur  CSV + km tarifaires -> cases Prix 2de et Prix 1re du
                    classeur de la campagne ; les profils hors courbe
                    (Familles Nombreuses) restent vides. Avec --lignes, le
                    relevé des km est celui des itinéraires (colonne
                    « Itinéraire »), lui aussi interne et hors dépôt.

Aucun prix n'est calculé : chaque prix est recopié tel quel, depuis la ligne
du km du trajet et la colonne de réduction du profil. Seule la bibliothèque
standard de Python est utilisée.
"""

from __future__ import annotations

import argparse
import csv
import json
import re
import runpy
import sys
import unicodedata
import zipfile
import zlib
from datetime import date
from pathlib import Path
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
COLONNES = ["plein", "20", "25", "30", "40", "50", "60", "62.5", "65", "70", "75", "80", "87.5", "90"]
CLASSES = ("2de", "1re")
ENTETE_CSV = ["km"] + [f"{classe} {colonne}" for classe in CLASSES for colonne in COLONNES]
ENTETE_PDF = ["20,0%", "25,0%", "30,0%", "40,0%", "50,0%", "60,0%", "62,5%", "65,0%",
              "70,0%", "75,0%", "80,0%", "87,5%", "90,0%"]

# Colonne de la courbe lue par chaque profil, validée par Hamza le 17/12/2026 pour 2027.
COLONNE_DU_PROFIL = {
    2027: {
        "adult-none": "plein",
        "adult-illico-liberte-weekday": "30",
        "adult-illico-liberte-weekend": "50",
        "adult-illico-liberte-weekend-companion": "50",
        "adult-illico-jeunes": "50",
        "adult-military": "75",
        "adult-family-military": "40",
        "child-none": "50",
        "child-illico-liberte-weekend-companion": "75",
        "child-family-military": "70",
    },
}
# Les Familles Nombreuses ne suivent pas la courbe : leurs prix viennent d'une autre source.
HORS_COURBE = {
    f"{voyageur}-famille-nombreuse-{taux}" for voyageur in ("adult", "child") for taux in (30, 40, 50, 75)
}


def arret(message: str) -> SystemExit:
    return SystemExit(f"COURBE REFUSÉE : {message}")


def hors_du_depot(chemin: Path, quoi: str = "la courbe") -> Path:
    """La courbe et le relevé des km sont internes : jamais de lecture ni d'écriture dans le dépôt."""
    chemin = chemin.resolve()
    if chemin == ROOT or ROOT in chemin.parents:
        raise arret(
            f"{quoi} est un document interne, il ne doit jamais se trouver dans le dépôt ({chemin}). "
            "Rangez-le hors du dépôt, par exemple dans C:\\kp\\donnees-internes."
        )
    return chemin


# ---------------------------------------------------------------- contrôles

def controler(courbe: dict[int, list[int]]) -> None:
    """Refuse une courbe incomplète ou incohérente (lecture ratée, colonnes décalées…)."""
    problemes = []
    if not courbe or sorted(courbe) != list(range(1, max(courbe) + 1)):
        raise arret("les km doivent se suivre sans trou à partir de 1 km.")
    largeur = len(COLONNES)
    for km, valeurs in courbe.items():
        if len(valeurs) != 2 * largeur or any(not isinstance(v, int) or v <= 0 for v in valeurs):
            problemes.append(f"km {km} : {2 * largeur} prix positifs attendus")
            continue
        for numero, classe in enumerate(CLASSES):
            ligne = valeurs[numero * largeur:(numero + 1) * largeur]
            if any(a < b for a, b in zip(ligne, ligne[1:])):
                problemes.append(f"km {km} : en {classe}, une réduction plus forte donne un prix plus cher")
        if any(valeurs[i + largeur] < valeurs[i] for i in range(largeur)):
            problemes.append(f"km {km} : un prix 1re est inférieur au prix 2de")
        precedent = courbe.get(km - 1)
        if precedent and len(precedent) == len(valeurs):
            if any(v < p for v, p in zip(valeurs, precedent)):
                problemes.append(f"km {km} : un prix baisse alors que la distance augmente")
    if not problemes:
        # Chaque colonne doit correspondre à son pourcentage (à 10 centimes près, ou au prix minimum) :
        # ce contrôle sert seulement à vérifier l'ordre des colonnes, il ne produit aucun prix.
        for numero, classe in enumerate(CLASSES):
            debut = numero * largeur
            plancher = min(v[debut + i] for v in courbe.values() for i in range(largeur))
            for km, valeurs in courbe.items():
                plein = valeurs[debut]
                for i, colonne in enumerate(COLONNES[1:], start=1):
                    attendu = plein * (100 - float(colonne)) / 100
                    lu = valeurs[debut + i]
                    if abs(lu - attendu) > 10 and not (lu == plancher and attendu <= plancher + 10):
                        problemes.append(f"km {km} : en {classe}, la colonne -{colonne} % ne correspond pas")
    if problemes:
        raise arret("; ".join(problemes[:12]) + (f" (et {len(problemes) - 12} autres)" if len(problemes) > 12 else ""))


def ecrire_courbe(courbe: dict[int, list[int]], chemin: Path) -> None:
    controler(courbe)
    chemin = hors_du_depot(chemin)
    chemin.parent.mkdir(parents=True, exist_ok=True)
    with chemin.open("w", encoding="utf-8", newline="") as fichier:
        ecriture = csv.writer(fichier, delimiter=";")
        ecriture.writerow(ENTETE_CSV)
        for km in sorted(courbe):
            ecriture.writerow([km, *courbe[km]])


def lire_courbe(chemin: Path) -> dict[int, list[int]]:
    chemin = hors_du_depot(chemin)
    with chemin.open(encoding="utf-8", newline="") as fichier:
        lignes = list(csv.reader(fichier, delimiter=";"))
    if not lignes or lignes[0] != ENTETE_CSV:
        raise arret(f"en-tête inattendu dans {chemin.name}.")
    try:
        courbe = {int(ligne[0]): [int(v) for v in ligne[1:]] for ligne in lignes[1:] if ligne}
    except ValueError as erreur:
        raise arret(f"valeur non entière dans {chemin.name} ({erreur}).") from erreur
    controler(courbe)
    return courbe


# ---------------------------------------------------------------- lecture du PDF

JETON = re.compile(
    rb"\s*(?:(\((?:\\.|[^\\)])*\))|(<[0-9A-Fa-f\s]*>)|(/[^\s/\[\]()<>]+)|(\[)|(\])|([-+]?\d*\.?\d+)|([A-Za-z'\"*]+))",
    re.S,
)


def _texte_echappe(brut: bytes) -> bytes:
    brut, sortie, i = brut[1:-1], bytearray(), 0
    while i < len(brut):
        octet = brut[i]
        if octet == 0x5C:
            i += 1
            octet = brut[i]
            if octet in b"01234567":
                fin = i
                while fin < len(brut) and fin < i + 3 and brut[fin] in b"01234567":
                    fin += 1
                sortie.append(int(brut[i:fin], 8) & 255)
                i = fin
                continue
            sortie.append({ord("n"): 10, ord("r"): 13, ord("t"): 9, ord("b"): 8, ord("f"): 12}.get(octet, octet))
        else:
            sortie.append(octet)
        i += 1
    return bytes(sortie)


def _produit(a: list[float], b: list[float]) -> list[float]:
    return [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2],
            a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]]


def textes_du_pdf(donnees: bytes) -> list[tuple[int, float, float, str]]:
    """Textes du PDF avec leur page et leur position. Les espaces entre cases deviennent « ~ »."""
    flux, objets = {}, {}
    for trouve in re.finditer(rb"(?<![0-9])(\d+) 0 obj((?:(?!endobj).)*?)stream\r?\n", donnees, re.S):
        debut = trouve.end()
        try:
            flux[int(trouve.group(1))] = zlib.decompress(donnees[debut:donnees.find(b"endstream", debut)])
        except zlib.error:
            pass
        if b"/ObjStm" in trouve.group(2):
            premier = int(re.search(rb"/First (\d+)", trouve.group(2)).group(1))
            contenu = flux[int(trouve.group(1))]
            nombres = list(map(int, contenu[:premier].split()))
            couples = list(zip(nombres[::2], nombres[1::2]))
            for rang, (numero, decalage) in enumerate(couples):
                fin = couples[rang + 1][1] if rang + 1 < len(couples) else len(contenu) - premier
                objets[numero] = contenu[premier + decalage:premier + fin]
    for trouve in re.finditer(rb"(?<![0-9])(\d+) 0 obj\s*(<<.*?>>)\s*endobj", donnees, re.S):
        objets.setdefault(int(trouve.group(1)), trouve.group(2))

    def reference(objet: bytes, cle: bytes) -> int | None:
        trouve = re.search(rb"/" + cle + rb"\s+(\d+) 0 R", objet)
        return int(trouve.group(1)) if trouve else None

    def table_unicode(numero: int | None) -> dict[int, str]:
        table = {}
        if numero in flux:
            for a, b, u in re.findall(r"<([0-9a-fA-F]+)><([0-9a-fA-F]+)><([0-9a-fA-F]+)>", flux[numero].decode("latin-1")):
                for code in range(int(a, 16), int(b, 16) + 1):
                    table[code] = chr(int(u, 16) + code - int(a, 16))
        return table

    pages = sorted(n for n, o in objets.items() if re.search(rb"/Type\s*/Page(?!s)", o))
    textes = []
    for rang_page, numero_page in enumerate(pages, start=1):
        page = objets[numero_page]
        polices = {
            nom.decode(): table_unicode(reference(objets.get(int(num), b""), b"ToUnicode"))
            for nom, num in re.findall(rb"/(R\d+)\s+(\d+) 0 R", objets.get(reference(page, b"Font"), b""))
        }
        ctm, pile, tm, lm, police, interligne, operandes = [1, 0, 0, 1, 0, 0], [], [1, 0, 0, 1, 0, 0], [1, 0, 0, 1, 0, 0], None, 0.0, []
        for jeton in JETON.finditer(flux.get(reference(page, b"Contents"), b"")):
            chaine, hexa, nom, ouvre, ferme, nombre, operateur = jeton.groups()
            if chaine:
                operandes.append(("s", _texte_echappe(chaine)))
            elif hexa:
                operandes.append(("s", bytes.fromhex(hexa[1:-1].decode().replace(" ", ""))))
            elif nom:
                operandes.append(("n", nom[1:].decode()))
            elif ouvre:
                operandes.append(("[", None))
            elif ferme:
                tableau = []
                while operandes and operandes[-1][0] != "[":
                    tableau.insert(0, operandes.pop())
                operandes.pop()
                operandes.append(("a", tableau))
            elif nombre:
                operandes.append(("f", float(nombre)))
            elif operateur:
                op, args = operateur.decode(), [valeur for _, valeur in operandes]
                operandes = []
                if op == "q":
                    pile.append(ctm)
                elif op == "Q" and pile:
                    ctm = pile.pop()
                elif op == "cm":
                    ctm = _produit(args, ctm)
                elif op == "BT":
                    tm = lm = [1, 0, 0, 1, 0, 0]
                elif op == "Tf":
                    police = args[0]
                elif op == "TL":
                    interligne = args[0]
                elif op == "Tm":
                    tm = lm = list(args)
                elif op in ("Td", "TD"):
                    if op == "TD":
                        interligne = -args[1]
                    tm = lm = _produit([1, 0, 0, 1, args[0], args[1]], lm)
                elif op == "T*":
                    tm = lm = _produit([1, 0, 0, 1, 0, -interligne], lm)
                elif op in ("Tj", "TJ", "'", '"'):
                    if op in ("'", '"'):
                        tm = lm = _produit([1, 0, 0, 1, 0, -interligne], lm)
                    morceaux = [v for _, v in args[-1]] if op == "TJ" else [args[-1]]
                    table = polices.get(police, {})
                    texte = "".join(
                        "".join(table.get(code, "?") for code in morceau) if isinstance(morceau, bytes)
                        else ("~" if morceau < -150 else "")
                        for morceau in morceaux
                    )
                    position = _produit(tm, ctm)
                    textes.append((rang_page, round(position[4], 1), round(position[5], 1), texte))
    return textes


def lire_pdf(chemin: Path) -> dict[int, list[int]]:
    textes = textes_du_pdf(hors_du_depot(chemin).read_bytes())
    entetes = [t.split("~") for _, _, _, t in textes if t.startswith(ENTETE_PDF[0])]
    if len(entetes) != 2 or any(e != ENTETE_PDF for e in entetes):
        raise arret("en-têtes de colonnes inattendus dans le PDF (20,0 % … 90,0 % en 2de puis en 1re).")
    kms, prix = [], {}
    for page, x, _, texte in textes:
        if re.fullmatch(r"\s*\d+\s*", texte):
            kms.append((page, x, int(texte)))
        elif "~" in texte and re.fullmatch(r"\d+,\d", texte.split("~")[0]):
            cases = texte.split("~")
            if len(cases) != 2 * len(COLONNES) or not all(re.fullmatch(r"\d+,\d", c) for c in cases):
                raise arret(f"page {page} : ligne de {len(cases)} cases illisible ({texte[:60]}…).")
            prix[(page, x)] = [int(c.replace(",", "")) * 10 for c in cases]
    courbe = {}
    for cle, valeurs in prix.items():
        km = [k for page, x, k in kms if page == cle[0] and abs(x - cle[1]) < 1.5]
        if len(km) != 1:
            raise arret(f"page {cle[0]} : km introuvable ou ambigu pour une ligne de prix.")
        if km[0] in courbe:
            raise arret(f"km {km[0]} présent deux fois dans le PDF.")
        courbe[km[0]] = valeurs
    controler(courbe)
    return courbe


# ---------------------------------------------------------------- remplissage du classeur

def cle_de_gare(texte: str) -> str:
    texte = unicodedata.normalize("NFKD", texte).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "-", texte).strip("-")


def lire_km(chemin: Path, gares: dict[str, str]) -> dict[frozenset, int]:
    """Fichier des km tarifaires : « gare;km » (depuis le départ de la ligne) ou « départ;arrivée;km »."""
    lignes = [l.strip() for l in chemin.read_text(encoding="utf-8-sig").splitlines()]
    lignes = [l for l in lignes if l and not l.startswith("#")]
    champs = [re.split(r"\s*[;\t]\s*", l) for l in lignes]
    if champs and not re.fullmatch(r"[\d.,]+", champs[0][-1]):
        champs = champs[1:]  # ligne d'en-tête
    if not champs or len({len(c) for c in champs}) != 1 or len(champs[0]) not in (2, 3):
        raise arret(f"{chemin.name} : chaque ligne doit être « gare;km » ou « départ;arrivée;km ».")

    def gare(nom: str) -> str:
        identifiant = gares.get(cle_de_gare(nom))
        if not identifiant:
            raise arret(f"{chemin.name} : gare inconnue « {nom} ».")
        return identifiant

    def entier(valeur: str) -> int:
        if not re.fullmatch(r"\d+", valeur):
            raise arret(f"{chemin.name} : km entier attendu (lu : « {valeur} »).")
        return int(valeur)

    if len(champs[0]) == 2:
        par_gare = {}
        for nom, km in champs:
            if gare(nom) in par_gare:
                raise arret(f"{chemin.name} : gare « {nom} » donnée deux fois.")
            par_gare[gare(nom)] = entier(km)
        return {frozenset((a, b)): abs(ka - kb) for a, ka in par_gare.items() for b, kb in par_gare.items() if a < b}
    par_trajet = {}
    for depart, arrivee, km in champs:
        cle = frozenset((gare(depart), gare(arrivee)))
        if len(cle) != 2 or cle in par_trajet:
            raise arret(f"{chemin.name} : trajet « {depart} – {arrivee} » vide ou donné deux fois.")
        par_trajet[cle] = entier(km)
    return par_trajet


COLONNES_KM = ("Itinéraire", "Départ", "Arrivée", "Km parcours", "Somme des tronçons (km)",
               "Km équivalents au tarif 2026", "2de (€)", "1re (€)")


def lire_releve_itineraires(chemin: Path, lignes: dict) -> tuple[dict[frozenset, int], dict[frozenset, tuple[str, str]],
                                                                  set[frozenset]]:
    """Relevé des km par itinéraire : km de chaque trajet, prix 2026 relevés, trajets connus par la seule somme.

    Km retenus : « Km équivalents au tarif 2026 » si la case est remplie, sinon « Km parcours », sinon
    « Somme des tronçons (km) » (trajet alors listé à part dans le rapport). Les trajets d'une gare
    assimilée (Lyon Perrache) sont ignorés : elle a les prix de sa gare de référence.
    """
    chemin = hors_du_depot(chemin, "le relevé des km")
    with chemin.open(encoding="utf-8-sig", newline="") as fichier:
        rangs = list(csv.DictReader(fichier, delimiter=";"))
    absentes = [c for c in COLONNES_KM if not rangs or c not in rangs[0]]
    if absentes:
        raise arret(f"{chemin.name} : colonnes absentes : {', '.join(absentes)}.")
    gares = {cle_de_gare(nom): station["id"] for station in lignes["stations"] for nom in station["kmNames"]}
    noms = {station["id"]: station["name"] for station in lignes["stations"]}
    assimilees = {cle_de_gare(alias["name"]) for ligne in lignes["lines"] for alias in ligne["aliases"]}
    itineraires = {ligne["kmItinerary"] for ligne in lignes["lines"]}
    km: dict[frozenset, tuple[int, str]] = {}
    prix_2026: dict[frozenset, tuple[str, str]] = {}
    par_la_somme: set[frozenset] = set()
    for numero, rang in enumerate(rangs, start=2):
        itineraire = rang["Itinéraire"].strip()
        if itineraire not in itineraires:
            raise arret(f"{chemin.name}, ligne {numero} : itinéraire inconnu « {itineraire} ».")
        depart, arrivee = rang["Départ"].strip(), rang["Arrivée"].strip()
        if cle_de_gare(depart) in assimilees or cle_de_gare(arrivee) in assimilees:
            continue
        identifiants = [gares.get(cle_de_gare(nom)) for nom in (depart, arrivee)]
        for nom, identifiant in zip((depart, arrivee), identifiants):
            if not identifiant:
                raise arret(f"{chemin.name}, ligne {numero} : gare inconnue « {nom} ».")
        cle = frozenset(identifiants)
        if len(cle) != 2:
            raise arret(f"{chemin.name}, ligne {numero} : trajet vide « {depart} – {arrivee} ».")
        valeurs = [rang[c].strip() for c in ("Km équivalents au tarif 2026", "Km parcours", "Somme des tronçons (km)")]
        lu = next((v for v in valeurs if v), "")
        if not re.fullmatch(r"\d+", lu):
            raise arret(f"{chemin.name}, ligne {numero} : km entier attendu pour {depart} – {arrivee} (lu : « {lu} »).")
        if not valeurs[0] and not valeurs[1]:
            par_la_somme.add(cle)
        if cle in km and km[cle][0] != int(lu):
            raise arret(f"{depart} – {arrivee} : {km[cle][0]} km sur « {km[cle][1]} » "
                        f"mais {lu} km sur « {itineraire} ». Corrigez le relevé des km.")
        km.setdefault(cle, (int(lu), itineraire))
        if rang["2de (€)"].strip() and cle not in prix_2026:
            prix_2026[cle] = (rang["2de (€)"].strip(), rang["1re (€)"].strip())
    for ligne in lignes["lines"]:
        gares_ligne = ligne["stations"]
        for i, a in enumerate(gares_ligne):
            for b in gares_ligne[i + 1:]:
                if frozenset((a, b)) not in km:
                    raise arret(f"{ligne['kmItinerary']} : km absents pour {noms[a]} – {noms[b]}.")
    return {cle: valeur for cle, (valeur, _) in km.items()}, prix_2026, par_la_somme


def lire_km_itineraires(chemin: Path, lignes: dict) -> dict[frozenset, int]:
    return lire_releve_itineraires(chemin, lignes)[0]


def centimes_lus(texte: str) -> int | None:
    trouve = re.fullmatch(r"(\d+)(?:[,.](\d{1,2}))?", texte.replace("€", "").strip())
    return None if not trouve else int(trouve.group(1)) * 100 + int((trouve.group(2) or "0").ljust(2, "0"))


def remplir_classeur(classeur: Path, courbe: dict[int, list[int]], km_fichier: Path, sortie: Path,
                     base: dict, source: str, jour: str, lignes: dict | None = None) -> str:
    importer = runpy.run_path(str(ROOT / "scripts/import-tarifs-excel.py"))
    outils = runpy.run_path(str(ROOT / "scripts/preparer-classeur-campagne.py"))
    ns, cellules, ecrire_texte, q = importer["NS"], outils["cells_by_column"], outils["set_text"], outils["q"]
    try:
        annee = int(float(str(importer["read_sheet"](classeur, "Résumé")[5][2])))
    except (KeyError, ValueError) as erreur:
        raise arret("année du classeur (Résumé B5) illisible.") from erreur
    if annee not in COLONNE_DU_PROFIL:
        raise arret(f"aucune correspondance profil → colonne validée pour l'année {annee}.")
    colonne_du_profil = COLONNE_DU_PROFIL[annee]
    prix_2026, par_la_somme = {}, set()
    if lignes:
        noms = {s["id"]: s["name"] for s in lignes["stations"]}
        km_des_trajets, prix_2026, par_la_somme = lire_releve_itineraires(km_fichier, lignes)
    else:
        noms = {s["id"]: s["name"] for s in base["stations"]}
        gares = {cle_de_gare(nom): ident for ident, nom in noms.items()} | {cle_de_gare(i): i for i in noms}
        km_des_trajets = lire_km(hors_du_depot(km_fichier, "le relevé des km"), gares)

    with zipfile.ZipFile(classeur) as source_zip:
        chemin_tarifs = importer["worksheet_path"](source_zip, "Tarifs")
        contenus = {entree.filename: source_zip.read(entree.filename) for entree in source_zip.infolist()}
        entrees = source_zip.infolist()
    feuille = ET.fromstring(contenus[chemin_tarifs])
    valeurs = importer["read_sheet"](classeur, "Tarifs")
    entete = {str(v): importer["column_letters"](col) for col, v in valeurs.get(4, {}).items() if v}
    lettre = {nom: entete[nom] for nom in ("Clé relation", "Identifiant profil", "Prix 2de (€)", "Prix 1re (€)",
                                           "Source", "Date de vérification", "Statut", "Écart vs valeur actuelle")}
    remplis, vides, utilises = 0, 0, {}
    for ligne in feuille.find("x:sheetData", ns).findall("x:row", ns):
        if int(ligne.get("r")) < 5:
            continue
        c, lues = cellules(ligne), valeurs.get(int(ligne.get("r")), {})
        trajet, profil = (str(lues.get(importer["column_number"](lettre[nom] + "1")) or "").strip()
                          for nom in ("Clé relation", "Identifiant profil"))
        if not trajet and not profil:
            continue
        if profil in HORS_COURBE:
            vides += 1
            continue
        if profil not in colonne_du_profil:
            raise arret(f"ligne {ligne.get('r')} : profil « {profil} » sans colonne validée dans la courbe.")
        depart, _, arrivee = trajet.partition("|")
        km = km_des_trajets.get(frozenset((depart, arrivee)))
        if km is None:
            manquante = next((noms.get(g, g) for g in (depart, arrivee)
                              if not any(g in k for k in km_des_trajets)), f"{noms.get(depart)} – {noms.get(arrivee)}")
            raise arret(f"km tarifaires absents pour {manquante}.")
        if km not in courbe:
            raise arret(f"{noms.get(depart)} – {noms.get(arrivee)} : {km} km, hors de la courbe (1 à {max(courbe)} km).")
        rang = COLONNES.index(colonne_du_profil[profil])
        for nom, centimes in (("Prix 2de (€)", courbe[km][rang]), ("Prix 1re (€)", courbe[km][len(COLONNES) + rang])):
            case = c.get(lettre[nom])
            if case is None:
                raise arret(f"ligne {ligne.get('r')} : case {nom} absente du classeur.")
            for enfant in list(case):
                case.remove(enfant)
            case.attrib.pop("t", None)
            ET.SubElement(case, q("v")).text = f"{centimes // 100}.{centimes % 100:02d}"
        for nom, valeur in (("Source", source), ("Date de vérification", jour), ("Statut", "lu sur la courbe"),
                            ("Écart vs valeur actuelle", "")):
            if c.get(lettre[nom]) is not None:
                ecrire_texte(c[lettre[nom]], valeur)
        utilises[trajet] = km
        remplis += 1
    contenus[chemin_tarifs] = outils["xml_bytes"](feuille)
    sortie.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(sortie, "w", zipfile.ZIP_DEFLATED) as sortie_zip:
        for entree in entrees:
            sortie_zip.writestr(entree, contenus[entree.filename])

    def euros(centimes: int) -> str:
        return f"{centimes // 100},{centimes % 100:02d} €"

    rapport = [f"Classeur {annee} rempli depuis la courbe : {remplis} lignes remplies, "
               f"{vides} lignes hors courbe laissées vides (Familles Nombreuses).", "",
               "Trajet | km tarifaires | plein tarif 2de | plein tarif 1re"]
    for trajet, km in utilises.items():
        depart, _, arrivee = trajet.partition("|")
        rapport.append(f"{noms[depart]} – {noms[arrivee]} | {km} | {euros(courbe[km][0])} | "
                       f"{euros(courbe[km][len(COLONNES)])}")
    if lignes:
        ecarts = []
        for trajet, km in utilises.items():
            depart, _, arrivee = trajet.partition("|")
            ancien = prix_2026.get(frozenset((depart, arrivee)))
            if not ancien:
                continue
            for classe, texte, nouveau in (("2de", ancien[0], courbe[km][0]), ("1re", ancien[1], courbe[km][len(COLONNES)])):
                avant = centimes_lus(texte)
                if not avant:
                    continue
                hausse = (nouveau - avant) * 100 / avant
                if not 1.5 <= hausse <= 6:
                    ecarts.append(f"{noms[depart]} – {noms[arrivee]} | {classe} | {euros(avant)} → {euros(nouveau)} | "
                                  f"{hausse:+.1f} %".replace(".", ","))
        rapport += ["", f"Écarts du plein tarif 2026 → {annee} hors de +1,5 % à +6 % (à regarder, rien n'est bloqué) : "
                    f"{len(ecarts)}", "Trajet | classe | 2026 → " + str(annee) + " | écart", *ecarts]
        somme = sorted(f"{noms[a]} – {noms[b]}" for a, b in (sorted(c, key=list(noms).index) for c in par_la_somme))
        rapport += ["", f"Trajets dont les km viennent de la somme des tronçons (ni km parcours, ni km équivalents) : "
                    f"{len(somme)}. À vérifier.", *somme]
    return "\n".join(rapport)


def main() -> int:
    analyse = argparse.ArgumentParser(description="Courbe tarifaire TER (document interne, hors dépôt)")
    commandes = analyse.add_subparsers(dest="commande", required=True)
    pdf = commandes.add_parser("lire-pdf", help="PDF de la courbe -> CSV contrôlé")
    pdf.add_argument("--pdf", type=Path, required=True)
    pdf.add_argument("--sortie", type=Path, required=True)
    remplir = commandes.add_parser("remplir-classeur", help="Remplir le classeur de la campagne depuis la courbe")
    remplir.add_argument("--classeur", type=Path, required=True)
    remplir.add_argument("--courbe", type=Path, required=True)
    remplir.add_argument("--km", type=Path, required=True)
    remplir.add_argument("--sortie", type=Path, required=True)
    remplir.add_argument("--base", type=Path, default=ROOT / "public/tarifs-base.json")
    remplir.add_argument("--source", default="Courbe tarifaire")
    remplir.add_argument("--date", default=date.today().isoformat(), help="Date de vérification (AAAA-MM-JJ)")
    remplir.add_argument("--lignes", type=Path, help="Fichier des lignes (relevé des km par itinéraire)")
    args = analyse.parse_args()
    try:
        if args.commande == "lire-pdf":
            courbe = lire_pdf(args.pdf)
            ecrire_courbe(courbe, args.sortie)
            print(f"Courbe lue et contrôlée : {len(courbe)} km, {len(courbe) * 2 * len(COLONNES)} prix -> {args.sortie}")
        else:
            base = json.loads(args.base.read_text(encoding="utf-8"))
            lignes = json.loads(args.lignes.read_text(encoding="utf-8")) if args.lignes else None
            print(remplir_classeur(args.classeur, lire_courbe(args.courbe), args.km, args.sortie, base,
                                   args.source, args.date, lignes))
    except SystemExit as erreur:
        print(erreur, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
