// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>

/**
 * Interactive guided tour step definitions for SauvetageTeam.
 * Each step supports:
 *  - id: unique identifier
 *  - route: optional route to navigate to before highlighting
 *  - selector: optional CSS selector to spotlight (falls back to centered card if absent/missing)
 *  - placement: preferred popover placement ('top' | 'bottom' | 'left' | 'right' | 'center')
 *  - title: { fr, en }
 *  - body: { fr, en }
 *  - tip: optional { fr, en } callout hint
 */

export const COACH_TOUR_STEPS = [
  {
    id: 'coach-welcome',
    placement: 'center',
    title: {
      fr: 'Bienvenue dans SauvetageTeam !',
      en: 'Welcome to SauvetageTeam!',
    },
    body: {
      fr: 'Ce guide interactif vous montre comment inscrire vos athlètes, gérer vos relais et suivre vos inscriptions avant la compétition. Vous pouvez le relancer à tout moment via le lien « Visite guidée » en bas de la page.',
      en: 'This interactive tour walks you through registering your athletes, building relay teams, and reviewing your entries before the meet. You can replay it anytime from the "Guided tour" link at the bottom of the page.',
    },
    tip: {
      fr: 'Astuce : utilisez les flèches ← / → de votre clavier pour naviguer.',
      en: 'Tip: use the ← / → arrow keys on your keyboard to move between steps.',
    },
  },
  {
    id: 'coach-topbar',
    selector: '[data-tour="titlebar-controls"]',
    placement: 'bottom',
    title: {
      fr: 'Club, langue et compétition',
      en: 'Club, language & meet switcher',
    },
    body: {
      fr: 'Vérifiez ici le nom de votre club connecté et changez la langue (FR / EN) à tout moment. Si plusieurs compétitions sont ouvertes, un sélecteur apparaît ici pour basculer entre elles.',
      en: 'Check which club you are signed in as and switch language (FR / EN) anytime. When multiple meets are open, a dropdown appears here to switch between them.',
    },
  },
  {
    id: 'coach-tab-individual',
    route: '/',
    selector: '[data-tour="tab-individual"]',
    placement: 'bottom',
    title: {
      fr: '1. Inscriptions individuelles',
      en: '1. Individual Entries',
    },
    body: {
      fr: 'C’est votre espace principal pour gérer la liste des athlètes de votre club et leurs inscriptions aux épreuves individuelles.',
      en: 'This is your main workspace for managing your club roster and registering athletes in individual events.',
    },
  },
  {
    id: 'coach-ind-search',
    route: '/',
    selector: '[data-tour="ind-search"]',
    placement: 'bottom',
    title: {
      fr: 'Rechercher un athlète',
      en: 'Search for an athlete',
    },
    body: {
      fr: 'Tapez un nom, un prénom ou un numéro NRAN pour filtrer rapidement la liste de vos athlètes. Le compteur juste à droite indique combien d’athlètes sont déjà inscrits à cette compétition.',
      en: 'Type a first name, last name, or NRAN number to quickly filter your roster. The badge right next to it shows how many athletes are currently entered in this meet.',
    },
  },
  {
    id: 'coach-ind-add-delete',
    route: '/',
    selector: '[data-tour="ind-add-delete"]',
    placement: 'bottom',
    title: {
      fr: 'Ajouter ou supprimer un athlète',
      en: 'Add or delete an athlete',
    },
    body: {
      fr: 'Cliquez d’abord sur votre club dans la liste, puis sur « + Ajouter » pour créer un nouvel athlète. Une vérification automatique détecte les doublons possibles. Sélectionnez un athlète pour pouvoir le supprimer.',
      en: 'Click your club in the list first, then click "+ Add" to create a new athlete. An automatic check flags possible duplicates. Select an athlete to enable the Delete button.',
    },
    tip: {
      fr: 'Vous pouvez aussi faire un clic droit sur votre club ou sur un athlète pour accéder à ces actions.',
      en: 'You can also right-click your club or an athlete to access these actions.',
    },
  },
  {
    id: 'coach-ind-tree',
    route: '/',
    action: 'expand-club',
    selector: '[data-tour="ind-tree"]',
    placement: 'bottom',
    title: {
      fr: 'Liste des athlètes de votre club',
      en: 'Your club’s athlete list',
    },
    body: {
      fr: 'Nous venons d’ouvrir votre club pour vous montrer vos athlètes. Les lignes vertes avec ✓ indiquent les athlètes déjà inscrits à au moins une épreuve individuelle ; le compteur (ex. 24/24) montre votre progression.',
      en: 'We opened your club to show your athletes. Green rows with ✓ mark athletes who already have at least one individual entry; the counter (e.g. 24/24) tracks your progress.',
    },
  },
  {
    id: 'coach-ind-athlete-details',
    route: '/',
    action: 'expand-club-select-athlete',
    selector: '[data-tour="ind-athlete-details"]',
    placement: 'top',
    title: {
      fr: 'Fiche de l’athlète (sauvegarde auto)',
      en: 'Athlete profile (auto-save)',
    },
    body: {
      fr: 'Un athlète a été sélectionné pour l’exemple. Modifiez directement son Nom, Prénom, Sexe, Date de naissance ou numéro NRAN — chaque modification est enregistrée automatiquement dès que vous quittez le champ.',
      en: 'A sample athlete has been selected. Edit their Last name, First name, Gender, Birthdate, or NRAN directly — every change saves automatically when you leave the field.',
    },
    tip: {
      fr: 'La date de naissance détermine automatiquement la catégorie d’âge admissible de l’athlète.',
      en: 'The birthdate automatically determines the athlete’s eligible age category.',
    },
  },
  {
    id: 'coach-ind-category',
    route: '/',
    action: 'expand-club-select-athlete',
    selector: '[data-tour="ind-category-bar"]',
    placement: 'bottom',
    title: {
      fr: 'Catégorie et surclassement',
      en: 'Category & up-categorization',
    },
    body: {
      fr: 'Cette liste déroulante affiche la catégorie de l’athlète (ex. Open). Si l’organisateur permet le surclassement, vous pouvez également choisir une catégorie supérieure ici — les épreuves ci-dessous s’adaptent aussitôt.',
      en: 'This dropdown shows the athlete’s category (e.g. Open). When the organizer allows up-categorization, you can also pick a higher category here — the event list below updates immediately.',
    },
  },
  {
    id: 'coach-ind-events',
    route: '/',
    action: 'expand-club-select-athlete',
    selector: '[data-tour="ind-events-table"]',
    placement: 'top',
    title: {
      fr: 'Épreuves, meilleurs temps et HC',
      en: 'Events, best times & HC',
    },
    titleBeach: {
      fr: 'Épreuves plage et HC',
      en: 'Beach events & HC',
    },
    body: {
      fr: 'Cochez les épreuves souhaitées (ou la case en haut pour tout cocher). Les colonnes MT 50m / MT 25m rappellent les meilleurs temps des 18 derniers mois, « Temps d’inscription » permet de saisir ou corriger le temps (cliquez sur ? pour voir sa source), et HC marque une inscription hors concours.',
      en: 'Check the events you want (or the header box to select all). BT 50m / BT 25m show best times from the last 18 months, "Entry Time" lets you enter or adjust the seed time (hover/click ? to see its source), and HC marks an exhibition entry.',
    },
    bodyBeach: {
      fr: 'Cochez les épreuves de plage souhaitées (ou la case en haut pour tout cocher). Les épreuves plage sont classées par position (aucun temps d’inscription ni meilleur temps). Cochez HC pour une inscription hors concours.',
      en: 'Check the beach events you want (or the header box to select all). Beach events are ranked by position (no entry times or best times). Check HC for an exhibition entry.',
    },
    tip: {
      fr: 'Pensez à vérifier la date de clôture : après cette date, les ajouts et modifications sont verrouillés.',
      en: 'Keep an eye on the closure date: once it passes, additions and edits are locked.',
    },
  },
  {
    id: 'coach-ind-print',
    route: '/',
    selector: '[data-tour="ind-print"]',
    placement: 'bottom',
    title: {
      fr: 'Imprimer vos inscriptions individuelles',
      en: 'Print your individual entries',
    },
    body: {
      fr: 'Cliquez sur « Imprimer » à tout moment pour ouvrir une version imprimable récapitulative des inscriptions individuelles de votre club et tout vérifier avant la date limite.',
      en: 'Click "Print" anytime to open a printable summary of your club’s individual entries and double-check everything before the deadline.',
    },
  },
  {
    id: 'coach-tab-relays',
    route: '/relay-entries',
    selector: '[data-tour="tab-relay"]',
    placement: 'bottom',
    title: {
      fr: '2. Équipes de relais',
      en: '2. Relay Entries',
    },
    body: {
      fr: 'Une fois vos athlètes prêts, passez à l’onglet Relais pour créer vos équipes, choisir les nageurs et vérifier les temps d’inscription.',
      en: 'Once your athletes are ready, switch to the Relays tab to create teams, assign swimmers, and check entry times.',
    },
  },
  {
    id: 'coach-relay-header',
    route: '/relay-entries',
    selector: '[data-tour="relay-header"]',
    placement: 'bottom',
    title: {
      fr: 'Résumé des relais et alertes',
      en: 'Relay summary & warnings',
    },
    body: {
      fr: 'Cette barre affiche le nombre total d’équipes créées pour votre club. Si au moins une équipe manque de nageurs, un badge orange apparaît ici pour vous avertir avant la date limite.',
      en: 'This bar shows the total number of teams created for your club. If any team is missing swimmers, an amber badge appears here to warn you before the deadline.',
    },
  },
  {
    id: 'coach-relay-event-card',
    route: '/relay-entries',
    selector: '[data-tour="relay-event-card"]',
    placement: 'bottom',
    title: {
      fr: 'Créer une équipe par épreuve',
      en: 'Create a team per event',
    },
    body: {
      fr: 'Chaque carte correspond à une épreuve de relais avec sa catégorie d’âge, le nombre de nageurs (ex. 4x) et le sexe (Hommes, Femmes ou Mixte). Cliquez sur « + Ajouter une équipe » pour créer une nouvelle équipe.',
      en: 'Each card represents a relay event with its age category, team size (e.g. 4x), and gender (Men, Women, or Mixed). Click "+ Add team" to create a new team.',
    },
  },
  {
    id: 'coach-relay-team-controls',
    route: '/relay-entries',
    selector: '[data-tour="relay-team-controls"]',
    placement: 'bottom',
    title: {
      fr: 'Nom d’équipe, temps d’inscription et HC',
      en: 'Team name, entry time & HC',
    },
    titleBeach: {
      fr: 'Nom d’équipe et HC',
      en: 'Team name & HC',
    },
    body: {
      fr: 'Donnez un nom personnalisé à votre équipe (sinon les noms de famille sont utilisés). Le temps d’inscription est proposé automatiquement à partir de la moyenne des nageurs et peut être ajusté (cliquez sur ? pour voir sa source). Cochez HC (hors concours) pour une équipe d’exhibition sans restriction d’âge ou de sexe.',
      en: 'Give your team a custom name (otherwise last names are used). The entry time is auto-suggested from the members’ average and can be edited (hover/click ? to see its source). Check HC (exhibition) for a pickup team without age or gender restrictions.',
    },
    bodyBeach: {
      fr: 'Donnez un nom personnalisé à votre équipe (sinon les noms de famille sont utilisés). Les relais plage n’ont pas de temps d’inscription. Cochez HC (hors concours) pour une équipe d’exhibition sans restriction d’âge ou de sexe.',
      en: 'Give your team a custom name (otherwise last names are used). Beach relays do not use entry times. Check HC (exhibition) for a pickup team without age or gender restrictions.',
    },
    missingNote: {
      fr: 'Aucune équipe de relais n’existe encore : cliquez sur « + Ajouter une équipe » sur une épreuve pour voir ces contrôles.',
      en: 'No relay team exists yet — click "+ Add team" on an event card to see these controls.',
    },
    tip: {
      fr: 'Le × rouge à droite permet de supprimer l’équipe.',
      en: 'The red × on the right deletes the team.',
    },
  },
  {
    id: 'coach-relay-team-positions',
    route: '/relay-entries',
    selector: '[data-tour="relay-team-positions"]',
    placement: 'top',
    title: {
      fr: 'Assigner les nageurs à chaque position',
      en: 'Assign swimmers to each leg',
    },
    body: {
      fr: 'Sélectionnez un athlète pour chaque position (1, 2, 3, 4…). Les listes filtrent automatiquement les nageurs admissibles : aucun doublon dans la même épreuve, équilibre H/F pour les relais mixtes et respect des règles de catégorie d’âge. Une flèche ↑ indique un athlète surclassé.',
      en: 'Pick an athlete for each position (1, 2, 3, 4…). Dropdowns automatically filter eligible swimmers: no duplicate in the same event, M/F balance for mixed relays, and age-group composition rules. An ↑ arrow marks an up-categorized athlete.',
    },
    missingNote: {
      fr: 'Aucune équipe de relais n’existe encore : cliquez sur « + Ajouter une équipe » pour faire apparaître les menus déroulants de position.',
      en: 'No relay team exists yet — click "+ Add team" to see the position dropdowns.',
    },
    tip: {
      fr: 'Une équipe incomplète reste surlignée en jaune/orange jusqu’à ce que toutes les positions soient remplies.',
      en: 'Incomplete teams stay highlighted in amber until every position is filled.',
    },
  },
  {
    id: 'coach-relay-print',
    route: '/relay-entries',
    selector: '[data-tour="relay-print"]',
    placement: 'bottom',
    title: {
      fr: 'Imprimer vos équipes de relais',
      en: 'Print your relay entries',
    },
    body: {
      fr: 'Utilisez le bouton « Imprimer » pour obtenir la feuille récapitulative de toutes vos équipes de relais et vérifier leur composition avant la clôture.',
      en: 'Use the "Print" button to open a summary sheet of all your relay teams and verify their lineups before the deadline.',
    },
  },
  {
    id: 'coach-footer',
    selector: '[data-tour="footer"]',
    placement: 'top',
    title: {
      fr: 'Résultats et guide détaillé',
      en: 'Results & detailed guide',
    },
    body: {
      fr: 'Consultez les résultats archivés et meilleurs temps via le lien Résultats. Pour un mode d’emploi complet étape par étape, ouvrez le lien Aide / Mode d’emploi en bas de la page.',
      en: 'Check archived results and best times via the Results link. For a full step-by-step reference, open the Usage / Guide link at the bottom of the page.',
    },
  },
]

export const ORGANIZER_TOUR_STEPS = [
  {
    id: 'org-welcome',
    placement: 'center',
    title: {
      fr: 'Visite guidée de l’organisateur',
      en: 'Organizer Guided Tour',
    },
    body: {
      fr: 'SauvetageTeam gère le cycle complet avant et après la compétition : structure des épreuves, invitations aux clubs, facturation, export LENEX (.lxf) vers SauvetageMeet et archivage des résultats.',
      en: 'SauvetageTeam handles the full lifecycle before and after your meet: event structure, club invitations, invoicing, LENEX (.lxf) export to SauvetageMeet, and archiving results.',
    },
    tip: {
      fr: 'Vous pouvez aussi lancer la visite « Entraîneur » depuis le lien « Visite guidée » en bas de la page pour voir l’expérience des clubs.',
      en: 'You can also launch the "Coach" tour from the "Guided tour" link at the bottom of the page to preview what clubs see.',
    },
  },
  {
    id: 'org-tab-meet',
    route: '/meet',
    selector: '[data-tour="tab-meet"]',
    placement: 'bottom',
    title: {
      fr: '1. Onglet Compétition',
      en: '1. Meet tab',
    },
    body: {
      fr: 'Commencez ici pour préparer la structure de votre compétition : sessions, épreuves, catégories d’âge, frais et paramètres généraux.',
      en: 'Start here to prepare your meet structure: sessions, events, age groups, fees, and general settings.',
    },
  },
  {
    id: 'org-events-toolbar',
    route: '/meet',
    selector: '[data-tour="events-toolbar"]',
    placement: 'bottom',
    title: {
      fr: 'Barre d’outils de la compétition',
      en: 'Meet structure toolbar',
    },
    body: {
      fr: 'Ajoutez ou supprimez des sessions, épreuves et pauses. Vous pouvez aussi importer un fichier structure .lxf (depuis SauvetageMeet), exporter la structure actuelle ou créer une nouvelle compétition piscine / plage.',
      en: 'Add or delete sessions, events, and breaks. You can also import a structure .lxf file (from SauvetageMeet), export the current structure, or create a new pool / beach meet.',
    },
  },
  {
    id: 'org-events-tree',
    route: '/meet',
    selector: '[data-tour="events-tree"]',
    placement: 'right',
    title: {
      fr: 'Arborescence : sessions, épreuves et catégories',
      en: 'Tree: sessions, events & age groups',
    },
    body: {
      fr: 'Cliquez sur la compétition, une session, une épreuve ou une catégorie d’âge pour afficher ses paramètres à droite. Vous pouvez réorganiser les éléments par glisser-déposer ou utiliser le clic droit pour ajouter des éléments.',
      en: 'Click the meet, a session, an event, or an age group to edit its settings on the right. Drag and drop to reorder items, or right-click to add new ones.',
    },
  },
  {
    id: 'org-events-properties',
    route: '/meet',
    action: 'select-competition-root',
    selector: '[data-tour="events-properties"]',
    placement: 'left',
    title: {
      fr: 'Paramètres clés, clôture et surclassement',
      en: 'Key settings, closure date & up-categorization',
    },
    body: {
      fr: 'Ici vous réglez le nom, la date de clôture des inscriptions, l’option « Permettre le surclassement » ainsi que les frais, dates, heures, couloirs et sexes de chaque session ou épreuve. Tout reste synchronisé avec le fichier .lxf.',
      en: 'Edit the meet name, entry closure date, "Allow up-categorization" toggle, as well as fees, dates, times, lanes, and gender for each session or event. Everything stays synchronized with the .lxf file.',
    },
    tip: {
      fr: 'Une fois la date de clôture passée, les entraîneurs ne peuvent plus ajouter ni modifier d’inscriptions.',
      en: 'Once the closure date passes, coaches can no longer add or modify entries.',
    },
  },
  {
    id: 'org-tab-invitation',
    route: '/invitation',
    selector: '[data-tour="tab-invitation"]',
    placement: 'bottom',
    title: {
      fr: '2. Onglet Invitation',
      en: '2. Invitation tab',
    },
    body: {
      fr: 'C’est votre tableau de bord principal pendant toute la période d’inscription : suivi des clubs, invitations par courriel, facturation, export LENEX et clôture de la compétition.',
      en: 'This is your main dashboard throughout registration: club tracking, email invitations, invoicing, LENEX export, and closing the meet.',
    },
  },
  {
    id: 'org-header',
    route: '/invitation',
    selector: '[data-tour="org-header"]',
    placement: 'bottom',
    title: {
      fr: 'Résumé de la compétition et impression',
      en: 'Meet summary & print',
    },
    body: {
      fr: 'Vérifiez en un coup d’œil le nom de la compétition, le bassin (25m / 50m / plage), le nombre d’épreuves et la date de clôture. Utilisez « Imprimer » pour générer la liste complète des inscriptions de tous les clubs.',
      en: 'Check the meet name, course (25m / 50m / beach), event count, and closure date at a glance. Click "Print" to generate a full entry list across all clubs.',
    },
  },
  {
    id: 'org-actions',
    route: '/invitation',
    selector: '[data-tour="org-actions"]',
    placement: 'bottom',
    title: {
      fr: 'Invitations et facturation',
      en: 'Invitations & invoicing',
    },
    body: {
      fr: 'Avant la clôture, cochez des clubs puis envoyez leurs invitations (avec leur NIP personnel). Après la clôture, la barre passe en mode facturation : téléchargez les PDF (ZIP), exportez vers QuickBooks ou envoyez les factures par courriel.',
      en: 'Before the deadline, check clubs and send invitation emails (with their personal PIN). After closure, the bar switches to invoicing mode: download PDFs (ZIP), export to QuickBooks, or email invoices directly.',
    },
  },
  {
    id: 'org-export-lxf',
    route: '/invitation',
    selector: '[data-tour="org-export-lxf"]',
    placement: 'bottom',
    title: {
      fr: '3. Exporter les inscriptions (.lxf)',
      en: '3. Export entries (.lxf)',
    },
    body: {
      fr: 'Une fois les inscriptions terminées, téléchargez le fichier inscriptions.lxf. Importez-le ensuite dans SauvetageMeet (Fichier → Importer LENEX) pour générer les séries et gérer la compétition.',
      en: 'Once registrations close, download the entries .lxf file. Import it into SauvetageMeet (File → Import LENEX) to generate heats and run the meet.',
    },
  },
  {
    id: 'org-close-meet',
    route: '/invitation',
    selector: '[data-tour="org-close-meet"]',
    placement: 'bottom',
    title: {
      fr: '4. Importer résultats ou fermer',
      en: '4. Import results or close meet',
    },
    body: {
      fr: 'Après une compétition piscine, importez le fichier résultats .lxf pour archiver les meilleurs temps et réinitialiser le cycle (nouveaux NIP). Pour une compétition plage, utilisez « Fermer sans résultats ».',
      en: 'After a pool meet, import the results .lxf file to archive best times and reset the cycle (new PINs). For beach meets, use "Close without results".',
    },
  },
  {
    id: 'org-live-mode',
    route: '/invitation',
    selector: '[data-tour="org-live-mode"]',
    placement: 'bottom',
    title: {
      fr: 'Mode direct (résultats en temps réel)',
      en: 'Live Mode (real-time results)',
    },
    body: {
      fr: 'Activez le Mode direct le jour de la compétition pour recevoir les résultats poussés par SauvetageMeet et les afficher en direct aux spectateurs sur la page /results.',
      en: 'Enable Live Mode on meet day to receive real-time pushes from SauvetageMeet and display live results to spectators on the /results page.',
    },
  },
  {
    id: 'org-clubs-table',
    route: '/invitation',
    selector: '[data-tour="org-clubs-table"]',
    placement: 'top',
    title: {
      fr: 'Suivi des clubs et relais incomplets',
      en: 'Club status & incomplete relays',
    },
    body: {
      fr: 'Cochez les clubs à inviter ou facturer. Consultez leur courriel, leur NIP et leur statut d’inscription. Des badges orange signalent immédiatement les clubs ayant des équipes de relais incomplètes avant l’export.',
      en: 'Check clubs to invite or invoice. View their email, PIN, and registration status. Amber badges immediately flag clubs with incomplete relay teams before you export.',
    },
  },
  {
    id: 'org-fee-summary',
    route: '/invitation',
    selector: '[data-tour="org-fee-summary"]',
    placement: 'top',
    title: {
      fr: 'Résumé des frais',
      en: 'Fee summary',
    },
    body: {
      fr: 'Dépliez cette section pour vérifier rapidement les frais par club, par athlète, par relais et par épreuve utilisés lors de la génération des factures.',
      en: 'Expand this panel to quickly verify the per-club, per-athlete, per-relay, and per-event fees used when generating invoices.',
    },
  },
  {
    id: 'org-entries-tabs',
    route: '/invitation',
    selector: '[data-tour="tab-individual"]',
    placement: 'bottom',
    title: {
      fr: 'Vérifier ou corriger des inscriptions',
      en: 'Review or edit entries',
    },
    body: {
      fr: 'En tant qu’organisateur, vous pouvez ouvrir les onglets Inscriptions individuelles et Relais pour consulter ou ajuster les inscriptions de n’importe quel club.',
      en: 'As an organizer, you can open the Individual Entries and Relay Entries tabs to review or adjust registrations for any club.',
    },
  },
  {
    id: 'org-tab-serc',
    route: '/serc',
    selector: '[data-tour="tab-serc"]',
    placement: 'bottom',
    title: {
      fr: 'Épreuve SERC (optionnelle)',
      en: 'SERC event (optional)',
    },
    body: {
      fr: 'Si votre compétition comprend une épreuve SERC, cet onglet regroupe la configuration, la saisie des pointages, les résultats et les feuilles imprimables.',
      en: 'If your meet includes a SERC event, this tab brings together setup, score entry, results, and printable sheets.',
    },
  },
  {
    id: 'org-serc-setup',
    route: '/serc',
    action: 'serc-setup',
    selector: '[data-tour="serc-main"]',
    placement: 'left',
    title: {
      fr: 'SERC — Configuration et facteurs',
      en: 'SERC — Setup & Factors',
    },
    body: {
      fr: 'Définissez le scénario (nombre de victimes, descriptions d’approche, sauvetage et contrôle). Les facteurs de pondération sont calculés automatiquement à partir de vos choix.',
      en: 'Define the scenario (number of victims, approach, rescue, and control descriptions). Weighting factors are derived automatically from your selections.',
    },
  },
  {
    id: 'org-serc-scoring',
    route: '/serc',
    action: 'serc-scoring',
    selector: '[data-tour="serc-main"]',
    placement: 'left',
    title: {
      fr: 'SERC — Tirage au sort et pointages',
      en: 'SERC — Draw order & scoring',
    },
    body: {
      fr: 'Générez l’ordre de passage aléatoire des équipes, saisissez les notes dans la grille unique ou partagez les liens / codes QR pour que les juges notent directement depuis leur téléphone.',
      en: 'Generate the randomized team draw order, enter scores in the single grid, or share judge links / QR codes so judges score directly from their phone.',
    },
  },
  {
    id: 'org-serc-print',
    route: '/serc',
    selector: '[data-tour="serc-print-section"]',
    placement: 'right',
    title: {
      fr: 'SERC — Feuilles de juges et rapport',
      en: 'SERC — Judge sheets & report',
    },
    body: {
      fr: 'Imprimez les feuilles de juges en français, en anglais ou en version bilingue recto-verso, ainsi que le rapport final des résultats SERC.',
      en: 'Print judge sheets in French, English, or bilingual double-sided format, plus the final SERC results report.',
    },
  },
  {
    id: 'org-done',
    placement: 'center',
    title: {
      fr: 'Vous êtes prêt !',
      en: 'You’re all set!',
    },
    body: {
      fr: 'Cette visite remplace le manuel pour démarrer rapidement. Vous pouvez la relancer à tout moment depuis le lien « Visite guidée » en bas de la page, juste à côté du mode d’emploi.',
      en: 'This tour is your quick-start guide. You can replay it anytime from the "Guided tour" link at the bottom of the page, right next to the user guide.',
    },
  },
]

export const TOURS = {
  coach: COACH_TOUR_STEPS,
  organizer: ORGANIZER_TOUR_STEPS,
}
