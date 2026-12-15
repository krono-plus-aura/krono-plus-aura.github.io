#!/usr/bin/env python3
"""Prépare le classeur vide d'une nouvelle campagne tarifaire (exemple : 2027).

Le classeur produit reprend exactement la forme du classeur en service
(mêmes feuilles, colonnes, couleurs et contrôles), avec :
- uniquement les profils encore valables à la date de début de la campagne
  (un profil dont « validUntil » est antérieur disparaît) ;
- les libellés modifiés demandés (exemple : illico LIBERTÉ Semaine à -30 %) ;
- toutes les cases Prix 2de et Prix 1re VIDES, à remplir avec les prix reçus.

Aucun prix n'est recopié, calculé ou deviné. Seule la bibliothèque standard
de Python est utilisée.
"""

from __future__ import annotations

import argparse
import json
import re
import runpy
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
importer = runpy.run_path(str(ROOT / "scripts/import-tarifs-excel.py"))
MAIN = importer["MAIN_NS"]
REL = importer["REL_NS"]
NS = importer["NS"]
ET.register_namespace("x", MAIN)
ET.register_namespace("r", REL)
CELL = re.compile(r"^([A-Z]+)([0-9]+)$")


def q(tag: str) -> str:
    return f"{{{MAIN}}}{tag}"


def cell_text(cell: ET.Element | None) -> str:
    if cell is None:
        return ""
    value = cell.find("x:v", NS)
    if value is not None:
        return value.text or ""
    return "".join(node.text or "" for node in cell.iter(q("t")))


def set_text(cell: ET.Element, text: str) -> None:
    for child in list(cell):
        cell.remove(child)
    cell.attrib.pop("t", None)
    if text != "":
        cell.set("t", "str")
        ET.SubElement(cell, q("v")).text = text


def cells_by_column(row: ET.Element) -> dict[str, ET.Element]:
    return {CELL.match(cell.get("r", "")).group(1): cell for cell in row.findall("x:c", NS)}


def renumber(row: ET.Element, number: int) -> None:
    row.set("r", str(number))
    for cell in row.findall("x:c", NS):
        letters = CELL.match(cell.get("r", "")).group(1)
        cell.set("r", f"{letters}{number}")


def keep_rows(sheet: ET.Element, first_data_row: int, keep) -> int:
    """Retire les lignes de données refusées par keep(row), renumérote, renvoie la dernière ligne."""
    data = sheet.find("x:sheetData", NS)
    number = first_data_row
    for row in list(data.findall("x:row", NS)):
        if int(row.get("r")) < first_data_row:
            continue
        if keep(row):
            renumber(row, number)
            number += 1
        else:
            data.remove(row)
    return number - 1


def set_cell(sheet: ET.Element, reference: str, text: str) -> None:
    cell = sheet.find(f".//x:c[@r='{reference}']", NS)
    if cell is None:
        raise SystemExit(f"Cellule {reference} introuvable dans le classeur modèle.")
    set_text(cell, text)


def resize(text: str, old_last: int, new_last: int) -> str:
    """Raccourcit les plages (tableau, couleurs conditionnelles, contrôles de saisie)."""
    return re.sub(rf"([A-Z]+){old_last}\b", lambda match: f"{match.group(1)}{new_last}", text)


def xml_bytes(tree: ET.Element) -> bytes:
    return ET.tostring(tree, encoding="utf-8", xml_declaration=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="Préparer le classeur vide d'une nouvelle campagne")
    parser.add_argument("--modele", type=Path, default=ROOT / "gestion-tarifs/Base_tarifaire_KRONO_plus.xlsx")
    parser.add_argument("--base", type=Path, default=ROOT / "public/tarifs-base.json")
    parser.add_argument("--annee", type=int, required=True)
    parser.add_argument("--a-partir-du", required=True, help="Date de début, exemple 2027-01-01")
    parser.add_argument("--libelle", action="append", default=[], metavar="IDENTIFIANT=LIBELLÉ")
    parser.add_argument("--sortie", type=Path, required=True)
    args = parser.parse_args()

    base = json.loads(args.base.read_text(encoding="utf-8"))
    start = args.a_partir_du
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", start) or not start.startswith(f"{args.annee}-"):
        raise SystemExit("La date de début doit être au format AAAA-MM-JJ, dans l'année de la campagne.")
    if args.annee <= base["meta"]["year"]:
        raise SystemExit("La nouvelle campagne doit porter une année postérieure à la campagne en cours.")
    labels = {}
    for item in args.libelle:
        identifier, _, label = item.partition("=")
        if not label:
            raise SystemExit(f"--libelle attendu sous la forme identifiant=libellé (reçu : {item})")
        labels[identifier] = label
    profiles = [p for p in base["profiles"] if not p.get("validUntil") or p["validUntil"] >= start]
    kept = {p["id"] for p in profiles}
    unknown = set(labels) - kept
    if unknown:
        raise SystemExit("Libellé demandé pour un profil absent de la campagne : " + ", ".join(sorted(unknown)))
    label_of = {p["id"]: labels.get(p["id"], p["label"]) for p in profiles}
    relations = len(base["pairs"])
    lines = relations * len(profiles)

    with zipfile.ZipFile(args.modele) as source:
        path_of = {name: importer["worksheet_path"](source, name) for name in ("Résumé", "Tarifs", "Profils")}
        contents = {entry.filename: source.read(entry.filename) for entry in source.infolist()}
        entries = source.infolist()

    # --- Feuille Tarifs : profils retirés supprimés, prix vidés ---
    tarifs = ET.fromstring(contents[path_of["Tarifs"]])
    old_last = max(int(row.get("r")) for row in tarifs.find("x:sheetData", NS).findall("x:row", NS))

    def keep_tariff(row: ET.Element) -> bool:
        cells = cells_by_column(row)
        identifier = cell_text(cells.get("E"))
        if identifier not in kept:
            return False
        set_text(cells["D"], label_of[identifier])
        for letter in ("G", "H", "I", "J", "L"):
            set_text(cells[letter], "")
        set_text(cells["K"], "à remplir")
        return True

    new_last = keep_rows(tarifs, 5, keep_tariff)
    if new_last - 4 != lines:
        raise SystemExit(f"Le classeur modèle ne correspond pas à la base : {new_last - 4} lignes au lieu de {lines}.")
    set_cell(tarifs, "A1", f"TARIFS TER {args.annee} — À REMPLIR")
    set_cell(tarifs, "A2", f"Recopier les prix {args.annee} reçus dans les colonnes Prix 2de et Prix 1re, "
             "tels quels. Ne jamais calculer, arrondir ou deviner un tarif.")
    contents[path_of["Tarifs"]] = resize(xml_bytes(tarifs).decode("utf-8"), old_last, new_last).encode("utf-8")
    table_tarifs = next(name for name in contents if name.startswith("xl/tables/")
                        and b'name="TarifsDirectsTable"' in contents[name])
    contents[table_tarifs] = resize(contents[table_tarifs].decode("utf-8"), old_last, new_last).encode("utf-8")

    # --- Feuille Profils ---
    feuille_profils = ET.fromstring(contents[path_of["Profils"]])
    old_profiles_last = max(int(row.get("r")) for row in feuille_profils.find("x:sheetData", NS).findall("x:row", NS))

    def keep_profile(row: ET.Element) -> bool:
        cells = cells_by_column(row)
        identifier = cell_text(cells.get("A"))
        if identifier not in kept:
            return False
        set_text(cells["C"], label_of[identifier])
        set_text(cells["D"], f"Tarifs {args.annee}")
        return True

    new_profiles_last = keep_rows(feuille_profils, 4, keep_profile)
    contents[path_of["Profils"]] = resize(xml_bytes(feuille_profils).decode("utf-8"),
                                          old_profiles_last, new_profiles_last).encode("utf-8")
    table_profils = next(name for name in contents if name.startswith("xl/tables/")
                         and b'name="ProfilsTable"' in contents[name])
    contents[table_profils] = resize(contents[table_profils].decode("utf-8"),
                                     old_profiles_last, new_profiles_last).encode("utf-8")

    # --- Feuille Résumé ---
    resume = ET.fromstring(contents[path_of["Résumé"]])
    lignes = f"{lines:,}".replace(",", " ")
    montants = f"{lines * 2:,}".replace(",", " ")
    for reference, text in {
        "A2": f"{lignes} lignes et {montants} montants à recopier depuis les prix {args.annee} reçus — aucun tarif calculé.",
        "B5": str(args.annee),
        "B6": "",
        "B10": str(len(profiles)),
        "B11": str(lines),
        "B12": str(lines * 2),
        "B13": "",
        "A16": f"Prix {args.annee} (source à préciser)", "B16": str(lines), "C16": str(lines * 2), "D16": "",
        "A17": "", "B17": "", "C17": "", "D17": "",
        "B18": str(lines), "C18": str(lines * 2), "D18": "",
        "A20": "À faire",
        "A21": f"• {lignes} lignes : {relations} relations × {len(profiles)} profils\n"
               f"• Remplir chaque case Prix 2de et Prix 1re avec le prix {args.annee} reçu, tel quel\n"
               "• Écrire en B6 la date des prix reçus, en texte (exemple : 2026-12-20)\n"
               "• Ne rien ajouter, ne rien supprimer, ne jamais calculer un tarif",
        "A29": f"Campagne {args.annee} : en vigueur à partir du {start}.",
    }.items():
        set_cell(resume, reference, text)
    contents[path_of["Résumé"]] = xml_bytes(resume)

    args.sortie.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(args.sortie, "w", zipfile.ZIP_DEFLATED) as output:
        for entry in entries:
            output.writestr(entry, contents[entry.filename])
    print(f"Classeur {args.annee} préparé : {args.sortie} — {len(profiles)} profils, {lines} lignes à remplir.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
