#!/usr/bin/env python3
"""Prépare le classeur vide d'une nouvelle campagne tarifaire (exemple : 2027).

Le classeur produit reprend exactement la forme du classeur en service
(mêmes feuilles, colonnes, couleurs et contrôles), avec :
- uniquement les profils encore valables à la date de début de la campagne
  (un profil dont « validUntil » est antérieur disparaît) ;
- les libellés modifiés demandés (exemple : illico LIBERTÉ Semaine à -30 %) ;
- toutes les cases Prix 2de et Prix 1re VIDES, à remplir avec les prix reçus.

Avec --lignes (fichier des lignes, exemple gestion-tarifs/lignes-2027.json), la
feuille Tarifs est reconstruite ligne par ligne : une colonne « Ligne » en tête,
une ligne de classeur par ligne TER × trajet × profil. La feuille Profils reçoit
la colonne « Texte affiché », et la feuille Gares la liste de toutes les gares.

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


def paires_de_ligne(ligne: dict) -> list[tuple[str, str]]:
    """Trajets d'une ligne, dans l'ordre de la ligne, sans les gares assimilées."""
    gares = ligne["stations"]
    return [(a, b) for i, a in enumerate(gares) for b in gares[i + 1:]]


def add_cell(row: ET.Element, reference: str, style: str | None, text: str = "") -> ET.Element:
    cell = ET.SubElement(row, q("c"), {"r": reference})
    if style:
        cell.set("s", style)
    set_text(cell, text)
    return cell


def style_of(row: ET.Element, letter: str) -> str | None:
    cell = cells_by_column(row).get(letter)
    return None if cell is None else cell.get("s")


def set_columns(sheet: ET.Element, widths: list[float]) -> None:
    cols = sheet.find("x:cols", NS)
    for child in list(cols):
        cols.remove(child)
    for number, width in enumerate(widths, start=1):
        ET.SubElement(cols, q("col"), {"min": str(number), "max": str(number), "width": str(width),
                                       "hidden": "0", "customWidth": "1"})


def widths_of(sheet: ET.Element) -> list[float]:
    return [float(col.get("width")) for col in sheet.find("x:cols", NS).findall("x:col", NS)]


def set_table(contents: dict, table_name: str, reference: str, headers: list[str]) -> None:
    path = next(name for name in contents if name.startswith("xl/tables/")
                and f'name="{table_name}"'.encode() in contents[name])
    table = ET.fromstring(contents[path])
    table.set("ref", reference)
    columns = table.find("x:tableColumns", NS)
    for child in list(columns):
        columns.remove(child)
    columns.set("count", str(len(headers)))
    for number, header in enumerate(headers, start=1):
        ET.SubElement(columns, q("tableColumn"), {"id": str(number), "name": header})
    contents[path] = xml_bytes(table)


TARIFS_LIGNES = ["Ligne", "Départ", "Arrivée", "Voyageur", "Profil / carte", "Identifiant profil", "Clé relation",
                 "Prix 2de (€)", "Prix 1re (€)", "Source", "Date de vérification", "Statut", "Écart vs valeur actuelle"]


def tarifs_par_ligne(tarifs: ET.Element, lignes: dict, profiles: list[dict], label_of: dict[str, str],
                     voyageur_of: dict[str, str]) -> int:
    """Reconstruit la feuille Tarifs (colonne « Ligne » en tête). Renvoie la dernière ligne."""
    data = tarifs.find("x:sheetData", NS)
    rows = {int(row.get("r")): row for row in data.findall("x:row", NS)}
    last_template = max(rows)
    first, middle, last = (style_of(rows[5], "A"), style_of(rows[6], "A"), style_of(rows[last_template], "A"))
    header_style, price_style = style_of(rows[4], "A"), style_of(rows[5], "G")
    for number, row in rows.items():
        if number >= 4:
            data.remove(row)
    for number in (1, 2):
        add_cell(rows[number], f"M{number}", style_of(rows[number], "A"))
    header = ET.SubElement(data, q("row"), {"r": "4"})
    for index, text in enumerate(TARIFS_LIGNES, start=1):
        add_cell(header, f"{chr(64 + index)}4", header_style, text)

    ordre = {station["id"]: index for index, station in enumerate(lignes["stations"])}
    nom = {station["id"]: station["name"] for station in lignes["stations"]}
    contenu = []
    for ligne in lignes["lines"]:
        for a, b in paires_de_ligne(ligne):
            key = f"{a}|{b}" if ordre[a] < ordre[b] else f"{b}|{a}"
            for profile in profiles:
                contenu.append([ligne["id"], nom[a], nom[b], voyageur_of[profile["id"]], label_of[profile["id"]],
                                profile["id"], key, "", "", "", "", "à remplir", ""])
    final = 4 + len(contenu)
    for offset, values in enumerate(contenu):
        number = 5 + offset
        style = first if number == 5 else last if number == final else middle
        row = ET.SubElement(data, q("row"), {"r": str(number)})
        for index, text in enumerate(values, start=1):
            letter = chr(64 + index)
            add_cell(row, f"{letter}{number}", price_style if letter in "HI" else style, text)

    set_columns(tarifs, [34.0] + widths_of(tarifs))
    for merge in tarifs.find("x:mergeCells", NS).findall("x:mergeCell", NS):
        merge.set("ref", merge.get("ref").replace(":L", ":M"))
    for formatting in tarifs.findall("x:conditionalFormatting", NS):
        rule = formatting.find("x:cfRule", NS).get("text")
        formatting.set("sqref", f"L5:L{final}" if rule == "lu directement" else f"M5:M{final}")
    for validation in tarifs.find("x:dataValidations", NS).findall("x:dataValidation", NS):
        validation.set("sqref", f"H5:I{final}")
    return final


def profils_texte_affiche(feuille: ET.Element, status_of: dict[str, str]) -> int:
    """Ajoute la colonne E « Texte affiché » (texte d'état montré après le calcul). Renvoie la dernière ligne."""
    data = feuille.find("x:sheetData", NS)
    rows = {int(row.get("r")): row for row in data.findall("x:row", NS)}
    add_cell(rows[1], "E1", style_of(rows[1], "A"))
    add_cell(rows[3], "E3", style_of(rows[3], "D"), "Texte affiché")
    for number, row in rows.items():
        if number >= 4:
            add_cell(row, f"E{number}", style_of(row, "D"), status_of[cell_text(cells_by_column(row).get("A"))])
    set_columns(feuille, widths_of(feuille) + [60.0])
    for merge in feuille.find("x:mergeCells", NS).findall("x:mergeCell", NS):
        merge.set("ref", merge.get("ref").replace(":D", ":E"))
    return max(rows)


def gares_des_lignes(feuille: ET.Element, lignes: dict, annee: int) -> tuple[int, int]:
    """Remplace la liste des gares par toutes celles des lignes. Renvoie (ligne d'en-tête, dernière ligne)."""
    data = feuille.find("x:sheetData", NS)
    rows = {int(row.get("r")): row for row in data.findall("x:row", NS)}
    header = next(number for number, row in rows.items() if cell_text(cells_by_column(row).get("A")) == "Ordre")
    styles = {letter: style_of(rows[header + 1], letter) for letter in "ABC"}
    for number, row in rows.items():
        if number > header:
            data.remove(row)
    set_text(cells_by_column(rows[1])["A"], f"GARES DES LIGNES TER {annee}")
    for index, station in enumerate(lignes["stations"], start=1):
        number = header + index
        row = ET.SubElement(data, q("row"), {"r": str(number)})
        for letter, text in zip("ABC", (str(index), station["id"], station["name"])):
            add_cell(row, f"{letter}{number}", styles[letter], text)
    return header, header + len(lignes["stations"])


def main() -> int:
    parser = argparse.ArgumentParser(description="Préparer le classeur vide d'une nouvelle campagne")
    parser.add_argument("--modele", type=Path, default=ROOT / "gestion-tarifs/Base_tarifaire_KRONO_plus.xlsx")
    parser.add_argument("--base", type=Path, default=ROOT / "public/tarifs-base.json")
    parser.add_argument("--annee", type=int, required=True)
    parser.add_argument("--a-partir-du", required=True, help="Date de début, exemple 2027-01-01")
    parser.add_argument("--libelle", action="append", default=[], metavar="IDENTIFIANT=LIBELLÉ")
    parser.add_argument("--sortie", type=Path, required=True)
    parser.add_argument("--lignes", type=Path, help="Fichier des lignes : une feuille Tarifs par ligne TER")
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
    lignes = json.loads(args.lignes.read_text(encoding="utf-8")) if args.lignes else None
    relations = (sum(len(paires_de_ligne(ligne)) for ligne in lignes["lines"]) if lignes
                 else len(base["pairs"]))
    lines = relations * len(profiles)

    with zipfile.ZipFile(args.modele) as source:
        path_of = {name: importer["worksheet_path"](source, name) for name in ("Résumé", "Tarifs", "Profils", "Gares")}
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

    if lignes:
        voyageur_of = {}
        for row in ET.fromstring(contents[path_of["Profils"]]).find("x:sheetData", NS).findall("x:row", NS):
            cells = cells_by_column(row)
            voyageur_of[cell_text(cells.get("A"))] = cell_text(cells.get("B"))
        new_last = tarifs_par_ligne(tarifs, lignes, profiles, label_of, voyageur_of)
    else:
        new_last = keep_rows(tarifs, 5, keep_tariff)
    if new_last - 4 != lines:
        raise SystemExit(f"Le classeur modèle ne correspond pas à la base : {new_last - 4} lignes au lieu de {lines}.")
    set_cell(tarifs, "A1", f"TARIFS TER {args.annee} — À REMPLIR")
    set_cell(tarifs, "A2", f"Recopier les prix {args.annee} reçus dans les colonnes Prix 2de et Prix 1re, "
             "tels quels. Ne jamais calculer, arrondir ou deviner un tarif.")
    if lignes:
        contents[path_of["Tarifs"]] = xml_bytes(tarifs)
        set_table(contents, "TarifsDirectsTable", f"A4:M{new_last}", TARIFS_LIGNES)
    else:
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
    if lignes:
        profils_texte_affiche(feuille_profils, {p["id"]: p["status"] for p in profiles})
        contents[path_of["Profils"]] = xml_bytes(feuille_profils)
        set_table(contents, "ProfilsTable", f"A3:E{new_profiles_last}",
                  ["Identifiant", "Voyageur", "Profil / carte", "Source du relevé", "Texte affiché"])
        feuille_gares = ET.fromstring(contents[path_of["Gares"]])
        header, last_station = gares_des_lignes(feuille_gares, lignes, args.annee)
        contents[path_of["Gares"]] = xml_bytes(feuille_gares)
        table_gares = next(name for name in contents if name.startswith("xl/tables/") and name not in
                           {n for n in contents if b'name="TarifsDirectsTable"' in contents[n]
                            or b'name="ProfilsTable"' in contents[n]})
        gares_table = ET.fromstring(contents[table_gares])
        gares_table.set("ref", f"A{header}:C{last_station}")
        contents[table_gares] = xml_bytes(gares_table)
    else:
        contents[path_of["Profils"]] = resize(xml_bytes(feuille_profils).decode("utf-8"),
                                              old_profiles_last, new_profiles_last).encode("utf-8")
        table_profils = next(name for name in contents if name.startswith("xl/tables/")
                             and b'name="ProfilsTable"' in contents[name])
        contents[table_profils] = resize(contents[table_profils].decode("utf-8"),
                                         old_profiles_last, new_profiles_last).encode("utf-8")

    # --- Feuille Résumé ---
    resume = ET.fromstring(contents[path_of["Résumé"]])
    nombre_lignes = f"{lines:,}".replace(",", " ")
    montants = f"{lines * 2:,}".replace(",", " ")
    for reference, text in {
        "A2": f"{nombre_lignes} lignes et {montants} montants à recopier depuis les prix {args.annee} reçus — aucun tarif calculé.",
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
        "A21": (f"• {nombre_lignes} lignes : {relations} trajets sur {len(lignes['lines'])} lignes TER "
                f"× {len(profiles)} profils\n" if lignes else
                f"• {nombre_lignes} lignes : {relations} relations × {len(profiles)} profils\n") +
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
