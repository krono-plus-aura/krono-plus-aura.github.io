#!/usr/bin/env python3
"""Convertit le classeur tarifaire validé vers tarifs-base.json.

Le script n'utilise aucune bibliothèque externe et ne calcule aucun tarif.
Il recopie uniquement les colonnes Prix 2de et Prix 1re du classeur, après
avoir vérifié que toutes les combinaisons relation/profil sont présentes une
et une seule fois.
"""

from __future__ import annotations

import argparse
import copy
import json
import os
import re
import sys
import zipfile
from decimal import Decimal, InvalidOperation
from datetime import date, timedelta
from pathlib import Path, PurePosixPath
from xml.etree import ElementTree as ET


MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PKG_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
NS = {"x": MAIN_NS, "r": REL_NS, "p": PKG_REL_NS}
CELL_RE = re.compile(r"^([A-Z]+)([0-9]+)$")

# Garde-fous contre les fautes de frappe (virgule déplacée, zéro en trop ou en moins).
# Au-dessus de 150,00 €, un prix est toujours refusé : aucune confirmation ne le débloque.
MAXIMUM_CENTS = 15000
# Un prix qui s'écarte de plus de 60 % du prix publié doit être confirmé par OUI dans la
# feuille Résumé, ligne « Grosse variation vérifiée ».
MAX_VARIATION = Decimal("0.60")
CONFIRMATION_LABEL = "Grosse variation vérifiée"


class ImportErrorWithDetails(ValueError):
    """Erreur de validation destinée à être affichée telle quelle."""


def column_number(reference: str) -> int:
    match = CELL_RE.match(reference)
    if not match:
        raise ImportErrorWithDetails(f"Référence de cellule Excel invalide : {reference}")
    value = 0
    for character in match.group(1):
        value = value * 26 + ord(character) - 64
    return value


def column_letters(number: int) -> str:
    """Convertit un numéro de colonne Excel (1, 2, …) en lettres (A, B, …)."""
    if number < 1:
        raise ImportErrorWithDetails(f"Numéro de colonne Excel invalide : {number}")
    letters = ""
    while number:
        number, remainder = divmod(number - 1, 26)
        letters = chr(65 + remainder) + letters
    return letters


def text_nodes(element: ET.Element | None) -> str:
    if element is None:
        return ""
    return "".join(node.text or "" for node in element.iter(f"{{{MAIN_NS}}}t"))


def normalize_target(target: str) -> str:
    target = target.lstrip("/")
    if target.startswith("xl/"):
        return target
    return str(PurePosixPath("xl") / target)


def worksheet_path(archive: zipfile.ZipFile, sheet_name: str) -> str:
    workbook = ET.fromstring(archive.read("xl/workbook.xml"))
    relationships = ET.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
    relation_id = None
    for sheet in workbook.findall("x:sheets/x:sheet", NS):
        if sheet.get("name") == sheet_name:
            relation_id = sheet.get(f"{{{REL_NS}}}id")
            break
    if not relation_id:
        raise ImportErrorWithDetails(f"Feuille Excel introuvable : {sheet_name}")
    for relation in relationships.findall("p:Relationship", NS):
        if relation.get("Id") == relation_id:
            return normalize_target(relation.get("Target", ""))
    raise ImportErrorWithDetails(f"Fichier XML introuvable pour la feuille {sheet_name}")


def shared_strings(archive: zipfile.ZipFile) -> list[str]:
    try:
        root = ET.fromstring(archive.read("xl/sharedStrings.xml"))
    except KeyError:
        return []
    return [text_nodes(item) for item in root.findall("x:si", NS)]


def read_sheet(path: Path, sheet_name: str) -> dict[int, dict[int, str | None]]:
    try:
        archive = zipfile.ZipFile(path)
    except (OSError, zipfile.BadZipFile) as error:
        raise ImportErrorWithDetails(f"Le fichier Excel ne peut pas être ouvert : {error}") from error
    with archive:
        strings = shared_strings(archive)
        root = ET.fromstring(archive.read(worksheet_path(archive, sheet_name)))
        rows: dict[int, dict[int, str | None]] = {}
        for row in root.findall("x:sheetData/x:row", NS):
            row_number = int(row.get("r", "0"))
            values: dict[int, str | None] = {}
            for cell in row.findall("x:c", NS):
                reference = cell.get("r", "")
                cell_type = cell.get("t")
                raw = cell.findtext("x:v", default="", namespaces=NS)
                formula = cell.find("x:f", NS)
                if formula is not None:
                    # Ne jamais prendre le résultat mis en cache d'une formule
                    # pour un prix relevé, même s'il a exactement deux décimales.
                    value = "=" + (formula.text or "")
                elif cell_type == "s":
                    try:
                        value = strings[int(raw)]
                    except (ValueError, IndexError) as error:
                        raise ImportErrorWithDetails(
                            f"Chaîne partagée invalide dans la cellule {reference}"
                        ) from error
                elif cell_type == "inlineStr":
                    value = text_nodes(cell.find("x:is", NS))
                else:
                    value = raw
                values[column_number(reference)] = value
            rows[row_number] = values
        return rows


def to_cents(raw_value: str | None, cell_name: str) -> int:
    if raw_value is None or str(raw_value).strip() == "":
        raise ImportErrorWithDetails(f"Tarif manquant dans la cellule {cell_name}")
    if str(raw_value).lstrip().startswith("="):
        raise ImportErrorWithDetails(
            f"Formule interdite dans la cellule {cell_name} : saisir le prix relevé directement."
        )
    try:
        euros = Decimal(str(raw_value).strip().replace(",", "."))
    except InvalidOperation as error:
        raise ImportErrorWithDetails(f"Tarif non numérique dans la cellule {cell_name}") from error
    cents = euros * 100
    if not cents.is_finite() or cents != cents.to_integral_value():
        raise ImportErrorWithDetails(
            f"Tarif avec plus de deux décimales dans la cellule {cell_name} : {raw_value}. "
            "Un prix doit être saisi tel qu'il est relevé (exemple : 12,40), jamais issu d'un "
            "calcul, d'un pourcentage ou d'un arrondi."
        )
    value = int(cents)
    if value <= 0:
        raise ImportErrorWithDetails(f"Tarif non positif dans la cellule {cell_name} : {raw_value}")
    if value < 120:
        raise ImportErrorWithDetails(
            f"Tarif inférieur au plancher de 1,20 € dans la cellule {cell_name} : {raw_value}"
        )
    if value > MAXIMUM_CENTS:
        raise ImportErrorWithDetails(
            f"Tarif supérieur au maximum de 150,00 € dans la cellule {cell_name} : {raw_value}. "
            "Vérifiez la virgule et le nombre de zéros."
        )
    return value


def euro(cents: int) -> str:
    return f"{cents / 100:.2f}".replace(".", ",") + " €"


def serial_to_iso(serial: str) -> str | None:
    """Convertit un numéro de série de date Excel en date ISO AAAA-MM-JJ.

    Si le responsable ressaisit la date de version dans Excel, la cellule peut
    basculer du format texte au format date : Excel n'y stocke alors plus
    « 2026-09-02 » mais « 46265 ». Sans cette conversion, la mise à jour serait
    bloquée pour une raison incompréhensible côté utilisateur.
    """
    try:
        number = Decimal(serial)
    except InvalidOperation:
        return None
    if number != number.to_integral_value() or not (1 <= number <= 2958465):
        return None
    days = int(number)
    if days == 60:
        # Numéro réservé au 29/02/1900, date qui n'a jamais existé.
        return None
    # Excel considère à tort 1900 comme bissextile : à partir du 01/03/1900 les
    # numéros sont décalés d'un jour, d'où le changement d'origine.
    origin = date(1899, 12, 30) if days >= 61 else date(1899, 12, 31)
    return (origin + timedelta(days=days)).isoformat()


def summary_value(rows: dict[int, dict[int, str | None]], row: int) -> str:
    """Lit la colonne B de la feuille Résumé, en texte nettoyé."""
    return str(rows.get(row, {}).get(2, "") or "").strip()


def import_tariffs(excel_path: Path, base_path: Path) -> tuple[dict, list[dict], str]:
    try:
        base = json.loads(base_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise ImportErrorWithDetails(f"La base JSON de référence est illisible : {error}") from error

    tariff_rows = read_sheet(excel_path, "Tarifs")
    summary_rows = read_sheet(excel_path, "Résumé")
    headers = {str(value): column for column, value in tariff_rows.get(4, {}).items() if value}
    required_headers = [
        "Départ",
        "Arrivée",
        "Prix 2de (€)",
        "Prix 1re (€)",
        "Identifiant profil",
        "Clé relation",
    ]
    missing_headers = [header for header in required_headers if header not in headers]
    if missing_headers:
        raise ImportErrorWithDetails(
            "Colonnes absentes de la feuille Tarifs : " + ", ".join(missing_headers)
        )

    profile_ids = [profile["id"] for profile in base.get("profiles", [])]
    pair_keys = list(base.get("pairs", {}))
    expected = {(pair_key, profile_id) for pair_key in pair_keys for profile_id in profile_ids}
    seen: dict[tuple[str, str], dict] = {}

    for row_number in sorted(number for number in tariff_rows if number >= 5):
        row = tariff_rows[row_number]
        pair_key = str(row.get(headers["Clé relation"], "") or "").strip()
        profile_id = str(row.get(headers["Identifiant profil"], "") or "").strip()
        if not pair_key and not profile_id:
            continue
        if not pair_key or not profile_id:
            raise ImportErrorWithDetails(
                f"Ligne {row_number} incomplète : clé relation ou identifiant profil absent"
            )
        combination = (pair_key, profile_id)
        if combination in seen:
            raise ImportErrorWithDetails(
                f"Doublon ligne {row_number} : {pair_key} / {profile_id}"
            )
        second = to_cents(
            row.get(headers["Prix 2de (€)"]),
            f"{column_letters(headers['Prix 2de (€)'])}{row_number}",
        )
        first = to_cents(
            row.get(headers["Prix 1re (€)"]),
            f"{column_letters(headers['Prix 1re (€)'])}{row_number}",
        )
        if first < second:
            raise ImportErrorWithDetails(
                f"Ligne {row_number} : le prix 1re est inférieur au prix 2de"
            )
        seen[combination] = {
            "second": second,
            "first": first,
            "departure": str(row.get(headers["Départ"], "") or "").strip(),
            "arrival": str(row.get(headers["Arrivée"], "") or "").strip(),
            "row": row_number,
        }

    found = set(seen)
    extras = sorted(found - expected)
    missing = sorted(expected - found)
    if extras or missing:
        details = []
        if extras:
            details.append("combinaisons inconnues : " + ", ".join(f"{a}/{b}" for a, b in extras[:10]))
        if missing:
            details.append("combinaisons absentes : " + ", ".join(f"{a}/{b}" for a, b in missing[:10]))
        raise ImportErrorWithDetails("Structure Excel non conforme ; " + " ; ".join(details))

    updated = copy.deepcopy(base)
    changes: list[dict] = []
    profiles_by_id = {profile["id"]: profile for profile in base["profiles"]}
    for pair_key, profile_id in sorted(expected):
        entry = seen[(pair_key, profile_id)]
        before = base["pairs"][pair_key]["fares"][profile_id]
        after = [entry["second"], entry["first"]]
        updated["pairs"][pair_key]["fares"][profile_id] = after
        if before != after:
            changes.append(
                {
                    "pair": pair_key,
                    "route": f"{entry['departure']} → {entry['arrival']}",
                    "profile": profile_id,
                    "label": profiles_by_id[profile_id]["label"],
                    "row": entry["row"],
                    "before": before,
                    "after": after,
                }
            )

    # --- Grosses variations -------------------------------------------------
    # Comparées aux prix publiés. Une vraie grosse variation se confirme par OUI ;
    # un OUI resté d'une mise à jour précédente est refusé, pour qu'il ne couvre
    # jamais une faute de frappe sans que personne ne l'ait vérifiée.
    confirmation_row = next(
        (
            number
            for number, row in summary_rows.items()
            if str(row.get(1, "") or "").strip().startswith(CONFIRMATION_LABEL)
        ),
        None,
    )
    confirmation_cell = (
        f"B{confirmation_row} de la feuille Résumé"
        if confirmation_row
        else "« Grosse variation vérifiée » de la feuille Résumé (ligne absente de ce classeur : "
        "reprenez le classeur à jour du dépôt GitHub)"
    )
    confirmation_raw = summary_value(summary_rows, confirmation_row) if confirmation_row else ""
    confirmation = confirmation_raw.upper()
    if confirmation not in ("", "OUI"):
        raise ImportErrorWithDetails(
            f"La cellule {confirmation_cell} doit contenir OUI ou rester vide "
            f"(contenu actuel : {confirmation_raw})."
        )
    big_variations = []
    for change in changes:
        for index, travel_class in ((0, "2de"), (1, "1re")):
            before_cents, after_cents = change["before"][index], change["after"][index]
            variation = Decimal(after_cents - before_cents) / Decimal(before_cents)
            if abs(variation) > MAX_VARIATION:
                big_variations.append(
                    f"ligne {change['row']}, {change['route']}, {change['label']}, prix {travel_class} : "
                    f"{euro(before_cents)} → {euro(after_cents)} ({variation * 100:+.0f} %)"
                )
    if big_variations and confirmation != "OUI":
        shown = "\n".join(f"- {line}" for line in big_variations[:10])
        more = f"\n- et {len(big_variations) - 10} autre(s)" if len(big_variations) > 10 else ""
        raise ImportErrorWithDetails(
            f"Variation de plus de 60 % par rapport au prix en ligne :\n\n{shown}{more}\n\n"
            f"Si ces prix sont justes, écrivez OUI dans la cellule {confirmation_cell}, "
            "puis déposez de nouveau le classeur. Sinon, corrigez ces prix."
        )
    if confirmation == "OUI" and changes and not big_variations:
        raise ImportErrorWithDetails(
            f"La cellule {confirmation_cell} contient encore OUI, alors qu'aucun prix ne varie "
            "de plus de 60 %. Videz cette cellule puis déposez de nouveau le classeur : OUI ne "
            "sert que pour la mise à jour qui contient la grosse variation."
        )

    # --- Année tarifaire ---------------------------------------------------
    # Une nouvelle campagne (2026 -> 2027) doit pouvoir se faire depuis Excel,
    # sans intervention technique. Deux garde-fous seulement : l'année reste un
    # entier plausible et ne recule jamais.
    base_year = int(base["meta"]["year"])
    year_changed = False
    excel_year_raw = summary_value(summary_rows, 5)
    if excel_year_raw:
        try:
            year_number = Decimal(excel_year_raw)
            if not year_number.is_finite() or year_number != year_number.to_integral_value():
                raise ValueError("L'année doit être un entier fini")
            excel_year = int(year_number)
        except (InvalidOperation, ValueError, OverflowError) as error:
            raise ImportErrorWithDetails(
                "La cellule « Année tarifaire » de la feuille Résumé doit contenir une année "
                f"à quatre chiffres (lu : {excel_year_raw!r})."
            ) from error
        if excel_year < base_year:
            raise ImportErrorWithDetails(
                f"L'année du classeur ({excel_year}) est antérieure à celle de la base publiée "
                f"({base_year}). Une année tarifaire ne recule jamais."
            )
        if not 2026 <= excel_year <= 2100:
            raise ImportErrorWithDetails(
                f"Année tarifaire invraisemblable dans le classeur : {excel_year}."
            )
        if excel_year != base_year:
            updated["meta"]["year"] = excel_year
            year_changed = True
            ancienne = str(base_year)
            if ancienne in str(updated["meta"].get("label", "")):
                updated["meta"]["label"] = updated["meta"]["label"].replace(ancienne, str(excel_year))

    # --- Version des données ------------------------------------------------
    # Si la cellule a basculé en format date, Excel n'y stocke plus « 2026-09-02 »
    # mais un numéro de série : il est reconverti au lieu de bloquer la mise à jour.
    excel_version = summary_value(summary_rows, 6)
    if excel_version:
        converted = serial_to_iso(excel_version)
        if converted:
            excel_version = converted
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", excel_version):
            raise ImportErrorWithDetails(
                "La cellule « Version des données » doit contenir une date au format "
                f"AAAA-MM-JJ (lu : {excel_version!r}). Saisir la date en texte, par exemple 2027-01-15."
            )
        try:
            date.fromisoformat(excel_version)
        except ValueError as error:
            raise ImportErrorWithDetails(
                f"Date inexistante dans la cellule « Version des données » : {excel_version}."
            ) from error
        # Un ancien classeur déposé par erreur ne doit jamais republier des prix dépassés.
        # Un retour en arrière voulu se fait en annulant la publication dans GitHub.
        if excel_version < base["meta"]["version"]:
            raise ImportErrorWithDetails(
                f"Ce classeur est plus ancien que les tarifs en ligne : sa « Version des données » "
                f"({excel_version}) est antérieure à celle publiée ({base['meta']['version']}). "
                "Reprenez le classeur à jour sur GitHub."
            )
        updated["meta"]["version"] = excel_version

    # --- Révision technique -------------------------------------------------
    # Elle sert à nommer le cache hors connexion : elle DOIT augmenter dès que
    # quelque chose change, sinon les agents déjà équipés garderaient les anciens
    # tarifs. Elle est calculée ici, jamais recopiée depuis Excel.
    if changes or year_changed or updated["meta"]["version"] != base["meta"]["version"]:
        updated["meta"]["revision"] = int(base["meta"].get("revision", 0)) + 1

    # La date de vérification des sources suit la version, mais seulement quand des
    # prix ont réellement changé : changer la date seule ne prouve aucun nouveau relevé.
    if changes and updated["meta"]["version"] != base["meta"]["version"]:
        for source in updated["meta"].get("sources", []):
            source["checkedAt"] = updated["meta"]["version"]

    # La cellule « Révision technique » du classeur n'est qu'un affichage : elle
    # est signalée au responsable si elle ne correspond plus, sans rien bloquer.
    excel_revision = summary_value(summary_rows, 7)

    report_lines = [
        "# Résumé de la mise à jour tarifaire",
        "",
        "## Résultat",
        "",
        "- Structure Excel : conforme",
        f"- Gares : {len(base['stations'])}",
        f"- Relations : {len(pair_keys)}",
        f"- Profils : {len(profile_ids)}",
        f"- Lignes contrôlées : {len(seen)}",
        f"- Montants contrôlés : {len(seen) * 2}",
        "- Vérification technique complète : réussie",
        f"- Lignes tarifaires modifiées : {len(changes)}",
        f"- Année tarifaire : {base['meta']['year']} → {updated['meta']['year']}",
        f"- Version des données : {base['meta']['version']} → {updated['meta']['version']}",
        f"- Révision technique : {base['meta']['revision']} → {updated['meta']['revision']}",
        "",
    ]
    if year_changed:
        report_lines.extend(
            [
                "> **Changement d'année tarifaire.** La nouvelle année est reprise du classeur et "
                "s'affichera dans l'application. Vérifier que le relevé porte bien sur les tarifs "
                "de cette nouvelle année avant de diffuser.",
                "",
            ]
        )
    if excel_revision and excel_revision != str(updated["meta"]["revision"]):
        report_lines.extend(
            [
                f"> Rappel : la cellule « Révision technique » du classeur indique {excel_revision}, "
                f"alors que la révision réelle est {updated['meta']['revision']}. Cette cellule est "
                "purement informative : elle est recalculée automatiquement et n'a pas à être modifiée.",
                "",
            ]
        )
    if big_variations:
        report_lines.extend(
            [
                "> **Grosses variations confirmées par OUI.** Avant la prochaine mise à jour, "
                f"videz la cellule {confirmation_cell}.",
                "",
                *(f"> - {line}" for line in big_variations),
                "",
            ]
        )
    if changes:
        report_lines.extend(
            [
                "## Tarifs modifiés et contrôlés automatiquement",
                "",
                "| Ligne Excel | Relation | Profil | 2de avant | 2de après | 1re avant | 1re après |",
                "| ---: | --- | --- | ---: | ---: | ---: | ---: |",
            ]
        )
        for change in changes:
            report_lines.append(
                "| {row} | {route} | {label} | {b2} | {a2} | {b1} | {a1} |".format(
                    row=change["row"],
                    route=change["route"].replace("|", "/"),
                    label=change["label"].replace("|", "/"),
                    b2=euro(change["before"][0]),
                    a2=euro(change["after"][0]),
                    b1=euro(change["before"][1]),
                    a1=euro(change["after"][1]),
                )
            )
    else:
        report_lines.extend(["## Information", "", "Aucun tarif n'a changé."])
    report_lines.extend(
        [
            "",
            "## Règle de sécurité",
            "",
            "Le convertisseur a uniquement recopié les deux prix présents dans Excel. "
            "Il n'a calculé, arrondi, déduit ni complété aucun tarif.",
            "Les informations de provenance sont conservées sans modification. Une provenance "
            "commerciale à confirmer ne devient pas confirmée par ce contrôle technique.",
            "",
        ]
    )
    return updated, changes, "\n".join(report_lines)


MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août",
        "septembre", "octobre", "novembre", "décembre"]


def french_date(iso: str) -> str:
    day = date.fromisoformat(iso)
    return f"{'1er' if day.day == 1 else day.day} {MOIS[day.month - 1]} {day.year}"


def import_next_campaign(excel_path: Path, base_path: Path, start: str, source: str) -> tuple[dict, str]:
    """Recopie le classeur d'une nouvelle campagne dans « next » : l'appli la prendra
    toute seule à partir de la date « start », sans toucher aux tarifs en cours.

    Mêmes règles que pour la campagne en cours : aucun prix calculé, chaque
    combinaison relation × profil présente une seule fois, plancher 1,20 €,
    maximum 150 €, 1re ≥ 2de, grosse variation (> 60 %) confirmée par OUI.
    """
    try:
        base = json.loads(base_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise ImportErrorWithDetails(f"La base JSON de référence est illisible : {error}") from error
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", start or ""):
        raise ImportErrorWithDetails(f"Date de début de campagne invalide : {start!r} (attendu AAAA-MM-JJ).")
    try:
        date.fromisoformat(start)
    except ValueError as error:
        raise ImportErrorWithDetails(f"Date de début de campagne inexistante : {start}.") from error
    if not source.strip():
        raise ImportErrorWithDetails("La provenance des prix (--source) est obligatoire.")

    tariff_rows = read_sheet(excel_path, "Tarifs")
    summary_rows = read_sheet(excel_path, "Résumé")

    # Année : postérieure à la campagne en cours, et la campagne commence dans son année.
    year_raw = summary_value(summary_rows, 5)
    try:
        year_number = Decimal(year_raw)
        if not year_number.is_finite() or year_number != year_number.to_integral_value():
            raise ValueError
        year = int(year_number)
    except (InvalidOperation, ValueError) as error:
        raise ImportErrorWithDetails(
            f"La cellule « Année tarifaire » (B5) doit contenir une année à quatre chiffres (lu : {year_raw!r})."
        ) from error
    if year <= int(base["meta"]["year"]):
        raise ImportErrorWithDetails(
            f"L'année du classeur ({year}) doit être postérieure à la campagne en cours ({base['meta']['year']})."
        )
    if not start.startswith(f"{year}-"):
        raise ImportErrorWithDetails(f"La campagne {year} doit commencer en {year} (date reçue : {start}).")

    # Version : date des prix reçus, obligatoire.
    version = summary_value(summary_rows, 6)
    converted = serial_to_iso(version) if version else None
    if converted:
        version = converted
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", version):
        raise ImportErrorWithDetails(
            "La cellule « Version des données » (B6) doit contenir la date des prix reçus, au format "
            f"AAAA-MM-JJ, saisie en texte (lu : {version!r})."
        )
    try:
        date.fromisoformat(version)
    except ValueError as error:
        raise ImportErrorWithDetails(f"Date inexistante dans la cellule « Version des données » : {version}.") from error

    headers = {str(value): column for column, value in tariff_rows.get(4, {}).items() if value}
    required = ["Départ", "Arrivée", "Profil / carte", "Prix 2de (€)", "Prix 1re (€)", "Identifiant profil", "Clé relation"]
    missing_headers = [header for header in required if header not in headers]
    if missing_headers:
        raise ImportErrorWithDetails("Colonnes absentes de la feuille Tarifs : " + ", ".join(missing_headers))

    # Profils de la campagne : ceux de la base encore valables à la date de début, dans le même ordre.
    profiles = [p for p in base["profiles"] if not p.get("validUntil") or p["validUntil"] >= start]
    profile_ids = [p["id"] for p in profiles]
    pair_keys = list(base["pairs"])
    expected = {(pair_key, profile_id) for pair_key in pair_keys for profile_id in profile_ids}
    seen: dict[tuple[str, str], dict] = {}
    labels: dict[str, str] = {}
    for row_number in sorted(number for number in tariff_rows if number >= 5):
        row = tariff_rows[row_number]
        pair_key = str(row.get(headers["Clé relation"], "") or "").strip()
        profile_id = str(row.get(headers["Identifiant profil"], "") or "").strip()
        if not pair_key and not profile_id:
            continue
        if not pair_key or not profile_id:
            raise ImportErrorWithDetails(f"Ligne {row_number} incomplète : clé relation ou identifiant profil absent")
        if (pair_key, profile_id) in seen:
            raise ImportErrorWithDetails(f"Doublon ligne {row_number} : {pair_key} / {profile_id}")
        label = str(row.get(headers["Profil / carte"], "") or "").strip()
        if not label:
            raise ImportErrorWithDetails(f"Ligne {row_number} : libellé « Profil / carte » vide")
        if labels.setdefault(profile_id, label) != label:
            raise ImportErrorWithDetails(
                f"Ligne {row_number} : le profil {profile_id} porte deux libellés différents "
                f"(« {labels[profile_id]} » et « {label} »)."
            )
        second = to_cents(row.get(headers["Prix 2de (€)"]), f"{column_letters(headers['Prix 2de (€)'])}{row_number}")
        first = to_cents(row.get(headers["Prix 1re (€)"]), f"{column_letters(headers['Prix 1re (€)'])}{row_number}")
        if first < second:
            raise ImportErrorWithDetails(f"Ligne {row_number} : le prix 1re est inférieur au prix 2de")
        seen[(pair_key, profile_id)] = {
            "fares": [second, first],
            "route": f"{str(row.get(headers['Départ'], '') or '').strip()} → {str(row.get(headers['Arrivée'], '') or '').strip()}",
            "row": row_number,
        }
    extras = sorted(set(seen) - expected)
    missing = sorted(expected - set(seen))
    if extras or missing:
        details = []
        if extras:
            details.append("combinaisons inconnues : " + ", ".join(f"{a}/{b}" for a, b in extras[:10]))
        if missing:
            details.append("combinaisons absentes : " + ", ".join(f"{a}/{b}" for a, b in missing[:10]))
        raise ImportErrorWithDetails("Structure Excel non conforme ; " + " ; ".join(details))

    # Grosses variations par rapport aux prix en cours (faute de frappe probable).
    confirmation_row = next(
        (number for number, row in summary_rows.items()
         if str(row.get(1, "") or "").strip().startswith(CONFIRMATION_LABEL)),
        None,
    )
    confirmation = (summary_value(summary_rows, confirmation_row) if confirmation_row else "").upper()
    if confirmation not in ("", "OUI"):
        raise ImportErrorWithDetails(f"La cellule B{confirmation_row} de la feuille Résumé doit contenir OUI ou rester vide.")
    big_variations = []
    for (pair_key, profile_id), entry in sorted(seen.items(), key=lambda item: item[1]["row"]):
        before = base["pairs"][pair_key]["fares"][profile_id]
        for index, travel_class in ((0, "2de"), (1, "1re")):
            variation = Decimal(entry["fares"][index] - before[index]) / Decimal(before[index])
            if abs(variation) > MAX_VARIATION:
                big_variations.append(
                    f"ligne {entry['row']}, {entry['route']}, {labels[profile_id]}, prix {travel_class} : "
                    f"{euro(before[index])} → {euro(entry['fares'][index])} ({variation * 100:+.0f} %)"
                )
    if big_variations and confirmation != "OUI":
        shown = "\n".join(f"- {line}" for line in big_variations[:10])
        more = f"\n- et {len(big_variations) - 10} autre(s)" if len(big_variations) > 10 else ""
        raise ImportErrorWithDetails(
            f"Variation de plus de 60 % par rapport aux prix en cours :\n\n{shown}{more}\n\n"
            f"Si ces prix sont justes, écrivez OUI dans la cellule B{confirmation_row} de la feuille Résumé. "
            "Sinon, corrigez ces prix."
        )

    rule = f"Relevé direct {source.strip()} du {french_date(version)}"
    lines = len(pair_keys) * len(profiles)
    next_campaign = {
        "from": start,
        "meta": {
            "year": year,
            "label": f"Tarifs TER {year} — {len(profiles)} profils relevés directement",
            "version": version,
            "sources": [{"label": source.strip(), "checkedAt": version}],
            "profileCount": len(profiles),
            "audit": {
                "relations": len(pair_keys),
                "profiles": len(profiles),
                "tariffLines": lines,
                "amounts": lines * 2,
            },
        },
        "profiles": [
            {"id": p["id"], "travelerType": p["travelerType"], "label": labels[p["id"]],
             "status": p["status"], "sourceRule": rule}
            for p in profiles
        ],
        "pairs": {
            pair_key: {
                "km": base["pairs"][pair_key]["km"],
                "fares": {profile_id: seen[(pair_key, profile_id)]["fares"] for profile_id in profile_ids},
            }
            for pair_key in pair_keys
        },
    }
    updated = copy.deepcopy(base)
    changed = base.get("next") != next_campaign
    updated["next"] = next_campaign
    if changed:
        # Nouveau nom de cache : les téléphones déjà équipés reçoivent la campagne suivante.
        updated["meta"]["revision"] = int(base["meta"].get("revision", 0)) + 1

    report = "\n".join([
        f"# Campagne {year} préparée",
        "",
        f"- En vigueur à partir du : {french_date(start)}",
        f"- Prix reçus le : {french_date(version)} — {source.strip()}",
        f"- Profils : {len(profiles)} (retirés : "
        + (", ".join(p["label"] for p in base["profiles"] if p["id"] not in profile_ids) or "aucun") + ")",
        f"- Lignes contrôlées : {lines}",
        f"- Montants contrôlés : {lines * 2}",
        f"- Grosses variations confirmées par OUI : {len(big_variations)}",
        f"- Révision technique : {base['meta']['revision']} → {updated['meta']['revision']}",
        "",
        "Les tarifs en cours ne sont pas modifiés. Aucun tarif n'a été calculé, arrondi, déduit ni complété.",
        "",
    ])
    return updated, report


def main() -> int:
    parser = argparse.ArgumentParser(description="Importer les tarifs validés depuis Excel")
    parser.add_argument("--excel", required=True, type=Path)
    parser.add_argument("--base", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--report", required=True, type=Path)
    parser.add_argument("--allow-no-change", action="store_true")
    parser.add_argument("--campagne-suivante", metavar="AAAA-MM-JJ",
                        help="Classeur d'une nouvelle campagne, en vigueur à partir de cette date (tarifs en cours inchangés)")
    parser.add_argument("--source", default="", help="Provenance des prix de la campagne suivante")
    args = parser.parse_args()

    if args.campagne_suivante:
        try:
            updated, report = import_next_campaign(args.excel, args.base, args.campagne_suivante, args.source)
        except ImportErrorWithDetails as error:
            print(f"CAMPAGNE SUIVANTE BLOQUÉE : {error}", file=sys.stderr)
            return 1
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(updated, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        args.report.write_text(report, encoding="utf-8")
        print(report)
        return 0

    try:
        updated, changes, report = import_tariffs(args.excel, args.base)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(
            json.dumps(updated, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        args.report.write_text(report, encoding="utf-8")
        print(report)
        if not changes and not args.allow_no_change:
            print("Aucun tarif modifié : aucune publication à préparer.", file=sys.stderr)
            return 2
        return 0
    except ImportErrorWithDetails as error:
        print(f"MISE À JOUR BLOQUÉE : {error}", file=sys.stderr)
        # Sur GitHub, le message s'affiche aussi en tête de la page de l'exécution (voyant rouge).
        summary = os.environ.get("GITHUB_STEP_SUMMARY")
        if summary:
            with open(summary, "a", encoding="utf-8") as page:
                page.write(f"# MISE À JOUR BLOQUÉE\n\n{error}\n\nL'ancienne version reste en ligne.\n")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
