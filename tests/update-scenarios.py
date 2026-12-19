"""Scénarios de maintenance exécutés dans une copie temporaire du projet."""
import json
import runpy
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
module = runpy.run_path(str(ROOT / 'scripts/import-tarifs-excel.py'))
NS = module['NS']
MAIN = module['MAIN_NS']
original = ROOT / 'gestion-tarifs/Base_tarifaire_KRONO_plus.xlsx'


def change_cells(destination, changes, workbook=None):
    with zipfile.ZipFile(workbook or original) as source:
        paths = {module['worksheet_path'](source, sheet): cells for sheet, cells in changes.items()}
        with zipfile.ZipFile(destination, 'w', zipfile.ZIP_DEFLATED) as output:
            for entry in source.infolist():
                content = source.read(entry.filename)
                if entry.filename in paths:
                    tree = ET.fromstring(content)
                    for reference, value in paths[entry.filename].items():
                        cell = tree.find(f'.//x:c[@r="{reference}"]', NS)
                        assert cell is not None, reference
                        for child in list(cell):
                            cell.remove(child)
                        cell.attrib.pop('t', None)
                        if isinstance(value, tuple):
                            formula, cached = value
                            ET.SubElement(cell, f'{{{MAIN}}}f').text = formula
                            ET.SubElement(cell, f'{{{MAIN}}}v').text = cached
                        elif isinstance(value, str):
                            cell.set('t', 'inlineStr')
                            inline = ET.SubElement(cell, f'{{{MAIN}}}is')
                            ET.SubElement(inline, f'{{{MAIN}}}t').text = value
                        else:
                            ET.SubElement(cell, f'{{{MAIN}}}v').text = str(value)
                    content = ET.tostring(tree, encoding='utf-8', xml_declaration=True)
                output.writestr(entry, content)


def run(*args, cwd):
    result = subprocess.run(args, cwd=cwd, text=True, capture_output=True)
    assert result.returncode == 0, result.stdout + result.stderr


with tempfile.TemporaryDirectory(prefix='krono-scenarios-') as temporary:
    project = Path(temporary)
    for folder in ('public', 'scripts', 'gestion-tarifs'):
        shutil.copytree(ROOT / folder, project / folder)
    excel = project / 'gestion-tarifs/Base_tarifaire_KRONO_plus.xlsx'
    base_path = project / 'public/tarifs-base.json'
    baseline = json.loads(base_path.read_text())
    valid = {
        'sans modification': {},
        'hausse de prix': {'Tarifs': {'G5': 9.7}},
        'grosse baisse confirmée par OUI': {'Tarifs': {'G5': 1.2}, 'Résumé': {'B13': 'OUI'}},
        'grosse hausse confirmée par oui': {'Tarifs': {'H5': 96}, 'Résumé': {'B13': 'oui'}},
        'OUI sans aucun changement de prix': {'Résumé': {'B13': 'OUI'}},
        'campagne suivante': {'Résumé': {'B5': baseline['meta']['year'] + 1, 'B6': '2027-01-15'}},
        'date Excel numérique': {'Résumé': {'B6': 46268}},
    }
    for name, cells in valid.items():
        # Changer l'année du classeur en cours n'a de sens que si aucune campagne suivante n'est prévue.
        start_base = {k: v for k, v in baseline.items() if k != 'next'} if name == 'campagne suivante' else baseline
        base_path.write_text(json.dumps(start_base))
        change_cells(excel, cells)
        updated, changes, report = module['import_tariffs'](excel, base_path)
        base_path.write_text(json.dumps(updated))
        run('node', 'scripts/sync-app-from-tariff-base.mjs', cwd=project)
        run('node', 'scripts/verify-app-data.mjs', cwd=project)
        repeated, _, _ = module['import_tariffs'](excel, base_path)
        assert repeated == updated, f'{name} : une relance doit être idempotente'
        # Lyon Perrache n'est pas dans l'Excel : chaque mise à jour la garde, assimilée à Lyon Part-Dieu.
        assert updated['stationAliases'] == baseline['stationAliases'], f'{name} : gare assimilée perdue'
        if changes or cells.get('Résumé'):
            if updated != baseline:
                assert updated['meta']['revision'] == baseline['meta']['revision'] + 1
        print('OK :', name, '+ relance identique')

    invalid = {
        'formule avec résultat enregistré': ({'Tarifs': {'G5': ('9.6*1', '9.6')}}, 'Formule interdite'),
        'prix sous le plancher': ({'Tarifs': {'G5': 1.19}}, '1,20'),
        'classes inversées': ({'Tarifs': {'G5': 99}}, 'inférieur'),
        'plus de deux décimales': ({'Tarifs': {'G5': 9.601}}, 'décimales'),
        'prix vide': ({'Tarifs': {'G5': ''}}, 'manquant'),
        'année décimale': ({'Résumé': {'B5': 2027.5}}, 'Année tarifaire'),
        'année en recul': ({'Résumé': {'B5': baseline['meta']['year'] - 1}}, 'antérieure'),
        'année aberrante': ({'Résumé': {'B5': 9999}}, 'invraisemblable'),
        'date inexistante': ({'Résumé': {'B6': '2027-02-30'}}, 'Date inexistante'),
        'date illisible': ({'Résumé': {'B6': 'demain'}}, 'AAAA-MM-JJ'),
        'doublon': ({'Tarifs': {'E6': 'adult-none'}}, 'Doublon'),
        'virgule déplacée (96,00 au lieu de 14,60)': ({'Tarifs': {'H5': 96}}, 'plus de 60 %'),
        'grosse baisse non confirmée': ({'Tarifs': {'G5': 1.2}}, 'écrivez OUI dans la cellule B13'),
        'au-dessus du maximum, même avec OUI': ({'Tarifs': {'H5': 150.1}, 'Résumé': {'B13': 'OUI'}}, '150,00'),
        'OUI oublié depuis la mise à jour précédente': ({'Tarifs': {'G5': 9.7}, 'Résumé': {'B13': 'OUI'}}, 'contient encore OUI'),
        'confirmation illisible': ({'Résumé': {'B13': 'peut-être'}}, 'OUI ou rester vide'),
        **({'année de la campagne déjà prévue': ({'Résumé': {'B5': baseline['next']['meta']['year'], 'B6': '2027-01-15'}}, 'déjà prévue')}
           if baseline.get('next') else {}),
        'ancien classeur (version plus ancienne)': ({'Tarifs': {'G5': 9.5}, 'Résumé': {'B6': '2026-08-15'}}, 'plus ancien que les tarifs en ligne'),
        'ancien classeur (date au format Excel)': ({'Résumé': {'B6': 46265}}, 'plus ancien que les tarifs en ligne'),
    }
    for name, (cells, message) in invalid.items():
        base_path.write_text(json.dumps(baseline))
        change_cells(excel, cells)
        try:
            module['import_tariffs'](excel, base_path)
        except module['ImportErrorWithDetails'] as error:
            assert message in str(error), str(error)
        else:
            raise AssertionError(f'Saisie invalide acceptée : {name}')
        assert json.loads(base_path.read_text()) == baseline
        print('BLOQUÉ :', name)

    # Changer seulement la date ne fait pas croire à un nouveau relevé des sources.
    sources = lambda base: [source['checkedAt'] for source in base['meta']['sources']]
    base_path.write_text(json.dumps(baseline))
    change_cells(excel, {'Résumé': {'B6': '2027-01-15'}})
    updated, _, _ = module['import_tariffs'](excel, base_path)
    assert sources(updated) == sources(baseline), 'Dates de vérification réécrites sans nouveau prix'
    # Avec des prix réellement relevés, elles suivent la nouvelle version.
    change_cells(excel, {'Tarifs': {'G5': 9.7}, 'Résumé': {'B6': '2027-01-15'}})
    updated, _, _ = module['import_tariffs'](excel, base_path)
    assert set(sources(updated)) == {'2027-01-15'}
    print('OK : dates de vérification des sources')

    # --- Campagne suivante (2027) : préparée à l'avance, prise par l'appli à sa date ---
    year = baseline['meta']['year'] + 1
    start = f'{year}-01-01'
    retired = [p['id'] for p in baseline['profiles'] if p.get('validUntil') and p['validUntil'] < start]
    assert retired == ['adult-liberte-nationale'], retired
    empty = project / 'gestion-tarifs/vide.xlsx'
    run('python3', 'scripts/preparer-classeur-campagne.py', '--annee', str(year), '--a-partir-du', start,
        '--libelle', 'adult-illico-liberte-weekday=illico LIBERTÉ — Semaine (-30 %)', '--sortie', str(empty), cwd=project)
    rows = module['read_sheet'](empty, 'Tarifs')
    header = {value: column for column, value in rows[4].items() if value}
    letter = module['column_letters']
    # Prix d'essai : ceux de la campagne en cours, recopiés (jamais publiés, uniquement dans cette copie temporaire).
    fill = {}
    for number in sorted(n for n in rows if n >= 5):
        pair = rows[number][header['Clé relation']]
        profile = rows[number][header['Identifiant profil']]
        assert profile not in retired, 'Profil retiré encore présent dans le classeur de la campagne suivante'
        assert rows[number].get(header['Prix 2de (€)']) in (None, '') and rows[number].get(header['Prix 1re (€)']) in (None, ''), \
            'Le classeur préparé ne doit contenir aucun prix'
        second, first = baseline['pairs'][pair]['fares'][profile]
        fill[f"{letter(header['Prix 2de (€)'])}{number}"] = second / 100
        fill[f"{letter(header['Prix 1re (€)'])}{number}"] = first / 100
    filled = project / 'gestion-tarifs/rempli.xlsx'
    change_cells(filled, {'Tarifs': fill, 'Résumé': {'B6': '2026-12-20'}}, workbook=empty)

    base_path.write_text(json.dumps(baseline))
    updated, report = module['import_next_campaign'](filled, base_path, start, 'Grille officielle 2027')
    assert updated['next']['from'] == start and updated['next']['meta']['year'] == year
    assert [p['id'] for p in updated['next']['profiles']] == [p['id'] for p in baseline['profiles'] if p['id'] not in retired]
    assert updated['next']['profiles'][1]['label'] == 'illico LIBERTÉ — Semaine (-30 %)'
    assert updated['pairs'] == baseline['pairs'] and updated['profiles'] == baseline['profiles'], 'Tarifs en cours modifiés'
    assert updated['meta']['revision'] == baseline['meta']['revision'] + 1
    base_path.write_text(json.dumps(updated))
    run('node', 'scripts/sync-app-from-tariff-base.mjs', cwd=project)
    run('node', 'scripts/verify-app-data.mjs', cwd=project)
    repeated, _ = module['import_next_campaign'](filled, base_path, start, 'Grille officielle 2027')
    assert repeated == updated, 'Relancer la campagne suivante à l’identique ne doit rien changer'
    # Une mise à jour ordinaire depuis le classeur en cours garde la campagne suivante et la date de fin.
    change_cells(excel, {'Tarifs': {'G5': 9.7}})
    kept, _, _ = module['import_tariffs'](excel, base_path)
    assert kept['next'] == updated['next'], 'Campagne suivante perdue par une mise à jour ordinaire'
    assert [p.get('validUntil') for p in kept['profiles']] == [p.get('validUntil') for p in baseline['profiles']]
    print('OK : campagne suivante préparée, contrôlée et conservée')

    first_price = f"{letter(header['Prix 2de (€)'])}5"
    first_class = f"{letter(header['Prix 1re (€)'])}5"
    blocked = {
        'prix vide': ({'Tarifs': {first_price: ''}, 'Résumé': {'B6': '2026-12-20'}}, 'manquant'),
        'date des prix absente': ({'Tarifs': fill}, 'Version des données'),
        'même année que la campagne en cours': ({'Tarifs': fill, 'Résumé': {'B5': year - 1, 'B6': '2026-12-20'}}, 'postérieure'),
        'faute de frappe (x10)': ({'Tarifs': {**fill, first_class: 146}, 'Résumé': {'B6': '2026-12-20'}}, 'plus de 60 %'),
        'classes inversées': ({'Tarifs': {**fill, first_class: 1.2}, 'Résumé': {'B6': '2026-12-20'}}, 'inférieur'),
    }
    for name, (cells, message) in blocked.items():
        base_path.write_text(json.dumps(baseline))
        change_cells(filled, cells, workbook=empty)
        try:
            module['import_next_campaign'](filled, base_path, start, 'Grille officielle 2027')
        except module['ImportErrorWithDetails'] as error:
            assert message in str(error), str(error)
        else:
            raise AssertionError(f'Campagne suivante invalide acceptée : {name}')
        print('BLOQUÉ (campagne suivante) :', name)
    # L'ancien profil (Carte Liberté SNCF) ne peut pas revenir dans la campagne suivante.
    change_cells(filled, {'Résumé': {'B5': year, 'B6': '2026-12-20'}})
    try:
        module['import_next_campaign'](filled, base_path, start, 'Grille officielle 2027')
    except module['ImportErrorWithDetails'] as error:
        assert 'adult-liberte-nationale' in str(error), str(error)
    else:
        raise AssertionError('Carte Liberté SNCF acceptée dans la campagne suivante')
    print('BLOQUÉ (campagne suivante) : Carte Liberté SNCF')

    # --- Prix lus sur une courbe tarifaire (prix par km et par réduction) ---
    # Courbe d'ESSAI fabriquée ici : la vraie courbe est un document interne, jamais dans ce dépôt.
    courbe = runpy.run_path(str(ROOT / 'scripts/courbe-tarifaire.py'))
    colonnes = courbe['COLONNES']
    hors_courbe = courbe['HORS_COURBE']
    profils_courbe = courbe['COLONNE_DU_PROFIL'][year]
    assert set(profils_courbe) | hors_courbe == {p['id'] for p in baseline['profiles'] if p['id'] not in retired}

    def ligne_essai(km):
        valeurs = []
        for plein, plancher in ((300 + 20 * km, 120), (((300 + 20 * km) * 15) // 100 * 10, 180)):
            for colonne in colonnes:
                reduction = 0 if colonne == 'plein' else float(colonne)
                valeurs.append(max(plancher, int(round(plein * (100 - reduction) / 1000)) * 10))
        return valeurs

    essai = {km: ligne_essai(km) for km in range(1, 300)}
    with tempfile.TemporaryDirectory(prefix='krono-courbe-') as interne:
        interne = Path(interne)
        csv_courbe = interne / 'courbe-essai.csv'
        courbe['ecrire_courbe'](essai, csv_courbe)
        assert courbe['lire_courbe'](csv_courbe) == essai, 'La courbe relue doit être identique'
        # km tarifaires d'essai, donnés gare par gare depuis Lyon Part-Dieu
        km_gare = {'Lyon Part-Dieu': 0}
        for station in baseline['stations'][1:]:
            km_gare[station['name']] = baseline['pairs'][f"lyon-part-dieu|{station['id']}"]['km']
        km_fichier = interne / 'km.csv'
        km_fichier.write_text('Gare;km\n' + ''.join(f'{nom};{km}\n' for nom, km in km_gare.items()), encoding='utf-8')
        rempli_courbe = project / 'gestion-tarifs/rempli-courbe.xlsx'
        commande = ['python3', 'scripts/courbe-tarifaire.py', 'remplir-classeur', '--classeur', str(empty),
                    '--courbe', str(csv_courbe), '--km', str(km_fichier), '--sortie', str(rempli_courbe)]
        run(*commande, cwd=project)
        lignes = module['read_sheet'](rempli_courbe, 'Tarifs')
        vides = 0
        for number in sorted(n for n in lignes if n >= 5):
            row = lignes[number]
            pair, profile = row[header['Clé relation']], row[header['Identifiant profil']]
            second, first = row.get(header['Prix 2de (€)']), row.get(header['Prix 1re (€)'])
            if profile in hors_courbe:
                assert second in (None, '') and first in (None, ''), 'Un profil hors courbe doit rester vide'
                vides += 1
                continue
            index = colonnes.index(profils_courbe[profile])
            attendu = essai[baseline['pairs'][pair]['km']]
            assert module['to_cents'](second, 'G') == attendu[index], (pair, profile, second)
            assert module['to_cents'](first, 'H') == attendu[len(colonnes) + index], (pair, profile, first)
        assert vides == len(baseline['pairs']) * len(hors_courbe)
        # Familles Nombreuses vides : la campagne ne peut pas passer (choix « tout attendre »).
        base_path.write_text(json.dumps(baseline))
        change_cells(filled, {'Résumé': {'B6': '2026-12-20'}}, workbook=rempli_courbe)
        try:
            module['import_next_campaign'](filled, base_path, start, 'Courbe tarifaire 2027')
        except module['ImportErrorWithDetails'] as error:
            assert 'manquant' in str(error), str(error)
        else:
            raise AssertionError('Campagne acceptée sans les prix Familles Nombreuses')
        print('BLOQUÉ (courbe) : prix Familles Nombreuses absents')
        # Avec les Familles Nombreuses (prix d'essai), la campagne passe.
        fn = {}
        for number in sorted(n for n in lignes if n >= 5):
            pair, profile = lignes[number][header['Clé relation']], lignes[number][header['Identifiant profil']]
            if profile in hors_courbe:
                second, first = baseline['pairs'][pair]['fares'][profile]
                fn[f"{letter(header['Prix 2de (€)'])}{number}"] = second / 100
                fn[f"{letter(header['Prix 1re (€)'])}{number}"] = first / 100
        change_cells(filled, {'Tarifs': fn, 'Résumé': {'B6': '2026-12-20'}}, workbook=rempli_courbe)
        updated, _ = module['import_next_campaign'](filled, base_path, start, 'Courbe tarifaire 2027')
        assert updated['next']['pairs']['lyon-part-dieu|geneve']['fares']['adult-none'] == [essai[173][0], essai[173][len(colonnes)]]
        print('OK : prix lus sur la courbe, Familles Nombreuses laissées vides')

        refus = {
            'courbe rangée dans le dépôt': (['--courbe', str(project / 'courbe.csv')], 'document interne'),
            'gare sans km': (['--km', str(interne / 'km-incomplet.csv')], 'Genève'),
            'km non entier': (['--km', str(interne / 'km-decimal.csv')], 'entier'),
        }
        shutil.copy(csv_courbe, project / 'courbe.csv')
        (interne / 'km-incomplet.csv').write_text(''.join(f'{n};{k}\n' for n, k in km_gare.items() if n != 'Genève'), encoding='utf-8')
        (interne / 'km-decimal.csv').write_text(''.join(f'{n};{k},5\n' for n, k in km_gare.items()), encoding='utf-8')
        for name, (options, message) in refus.items():
            essai_commande = list(commande)
            essai_commande[essai_commande.index(options[0]) + 1] = options[1]
            result = subprocess.run(essai_commande, cwd=project, text=True, capture_output=True)
            assert result.returncode != 0 and message in result.stdout + result.stderr, result.stdout + result.stderr
            print('BLOQUÉ (courbe) :', name)
        # Une courbe incohérente (colonnes inversées) est refusée.
        abimee = dict(essai)
        abimee[50] = essai[50][:1] + [essai[50][2], essai[50][1]] + essai[50][3:]
        try:
            courbe['ecrire_courbe'](abimee, interne / 'abimee.csv')
        except SystemExit as error:
            assert 'km 50' in str(error), str(error)
        else:
            raise AssertionError('Courbe incohérente acceptée')
        print('BLOQUÉ (courbe) : colonnes de réduction dans le désordre')
