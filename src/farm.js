// Berry layouts, the plot keeper that holds them, and the Farm modal's Auto tab.

    // ---------------------------------------------------------------------
    // Layouts
    // ---------------------------------------------------------------------

    const FARM_PLOT_COUNT = 25;
    const FARM_WIDTH = 5;
    const FARM_TARGET = 'T';
    // No 't', which would read like the T that marks the player's berry.
    const FARM_SETUP_DIGITS = '0123456789abcdefghijklmnopqrsuvwxyz';
    // Early enough that a throttled tick cannot miss the wither; a harvest a few
    // seconds early loses nothing.
    const FARM_WITHER_MARGIN_SECONDS = 10;

    // The Layout goal's setups, from the Farm Simulator codes on
    // wiki.pokeclicker.com/#!Farm/Setups. Each formation is [label, legend, grid,
    // harvested]: the legend holds BerryType ids, the grid reads row by row with
    // a character indexing the legend, 'T' for the berry the player picks and
    // '.' for an empty plot, and harvested lists the characters the keeper
    // picks and replants rather than holds. The codes leave the player's berry
    // out, so their empty plots are where it goes. A formation given as
    // { around, edges } is built at runtime around the berry instead.
    const FARM_SETUPS = {
        growth: {
            label: 'Growth',
            choice: 'Berry to grow',
            formations: [
                { label: 'Wacan around the berry', around: 'Wacan' },
                { label: 'Wacan + Lum around the berry', around: 'Wacan', edges: 'Lum' },
            ],
        },
        harvest: {
            label: 'Harvest',
            choice: 'Berry to harvest',
            formations: [
                ['Passho', [37], '00000|TTTTT|00000|TTTTT|00000', 'T'], // Passho
                ['Passho + Petaya', [64, 37], '01111|TTTTT|11111|TTTTT|11111', 'T'], // Petaya, Passho
                { label: 'Passho around the berry', around: 'Passho' },
            ],
        },
        handoff: {
            label: 'Wacan-Passho Handoff',
            choice: 'Berry to grow',
            formations: [
                ['Wacan phase — grow', [38], '00000|0T0T0|00000|0T0T0|00000', ''], // Wacan
                ['Passho phase — harvest', [37], '00000|0T0T0|00000|0T0T0|00000', 'T'], // Passho
            ],
        },
        wandering: {
            label: 'Wandering Pokémon',
            choice: 'Berry to attract with',
            formations: [
                ['Roseli + Lum', [53, 19], 'TTTTT|TTTTT|00000|01010|00000', ''], // Roseli, Lum
                ['Roseli + Lum + Petaya', [53, 19, 64], 'TTTTT|TTTTT|00000|01010|00002', ''], // Roseli, Lum, Petaya
                ['Roseli + Lum + Babiri (parasite berries)', [51, 53, 19], 'TTTTT|TTT0T|TT111|T0121|TT111', ''], // Babiri, Roseli, Lum
                ['Roseli + Lum + Babiri + Petaya (parasite berries)', [51, 53, 19, 64], 'TTTTT|TTT0T|TT111|T0121|TT113', ''], // Babiri, Roseli, Lum, Petaya
            ],
        },
        roaming: {
            label: 'Roaming Pokémon',
            formations: [
                ['Jaboca + Lum', [57, 19], '00000|01010|00000|01010|00000', ''], // Jaboca, Lum
                ['Jaboca + Lum + Petaya', [57, 19, 64], '00000|01010|00000|01010|00002', ''], // Jaboca, Lum, Petaya
            ],
        },
        eggSteps: {
            label: 'Egg Step Gain',
            formations: [
                ['Chople + Lum', [41, 19], '00000|.1.1.|00000|.1.1.|00000', ''], // Chople, Lum
                ['Chople + Lum + Petaya', [41, 19, 64], '00000|.121.|00000|.1.1.|00000', ''], // Chople, Lum, Petaya
                ['Chople + Lum + Yache', [41, 40, 19], '00000|12121|00000|12121|00000', ''], // Chople, Yache, Lum
                ['Chople + Lum + Haban', [41, 49, 19], '00000|12121|00000|12121|00000', ''], // Chople, Haban, Lum
                ['Chople + Babiri + Petaya + Lum', [41, 19, 64, 51], '01010|2.000|00030|10310|00000', ''], // Chople, Lum, Petaya, Babiri
                ['Chople + Babiri + Petaya + Lum + Haban', [41, 19, 64, 49, 51], '01010|23000|00040|10410|00000', ''], // Chople, Lum, Petaya, Haban, Babiri
                ['Chople + Babiri + Petaya + Lum + Starf', [41, 19, 64, 67, 51], '01010|23000|00040|10410|00000', ''], // Chople, Lum, Petaya, Starf, Babiri
                ['True Infinite Farm', [41, 51, 19, 64, 50], '00100|02002|10000|00013|02034', ''], // Chople, Babiri, Lum, Petaya, Colbur
            ],
        },
        evGains: {
            label: 'EV Gains',
            formations: [
                ['Rowap + Lum', [58, 19], '00000|01010|00000|01010|00000', ''], // Rowap, Lum
                ['Rowap + Lum + Petaya', [58, 19, 64], '00000|01010|00000|01010|00002', ''], // Rowap, Lum, Petaya
            ],
        },
        colburNonsense: {
            label: 'Colbur Nonsense',
            formations: [
                ['Colbur Nonsense', [51, 64, 0, 45, 50], '01222|33242|22222|24242|22222', '2'], // Babiri, Petaya, Cheri, Payapa, Colbur
            ],
        },
        infinite: {
            label: 'Infinite Farm',
            choice: 'Aura to maintain',
            formations: [
                ['Haban + Lum + Petaya', [19, 49, 64], 'T0TTT|T1110|T121T|0111T|TTT0T', ''], // Lum, Haban, Petaya
            ],
        },
    };

    // What "Farm a berry" plants: every plot, picked and replanted.
    const FILL_FORMATION = ['Every plot', [], 'TTTTT|TTTTT|TTTTT|TTTTT|TTTTT', 'T'];

    // Parasites overtake their neighbours, so they get the Babiri formations.
    const PARASITE_BERRY_NAMES = ['Occa', 'Kebia', 'Colbur', 'Enigma'];

    // Auras that act on the whole game rather than on the farm, by what they do.
    const PASSIVE_AURAS = {
        Egg: 'egg steps',
        Attract: 'wanderers',
        Shiny: 'shiny chance',
        Roaming: 'roamers',
        Ev: 'EVs',
        Xp: 'experience',
        Pickup: 'item drops',
    };

    // Surprise first: it is the stronger of the two at mutating.
    const FARM_MUTATION_MULCHES = ['Surprise_Mulch', 'Amaze_Mulch'];

    const berryName = (berryType) => BerryType[berryType] ?? '?';
    const berryData = (berryType) => BerryList[berryType];
    const farmPlot = (index) => App.game.farming.plotList[index];
    const isBerryUnlocked = (berryType) => !!App.game.farming.unlockedBerries[berryType]?.();

    // As Plot.harvestAmount has it, before auras: never under one, so every
    // berry can replant its own plot, half-harvest ones included.
    const berriesPerHarvest = (berryType) => Math.floor(Math.max(1, berryData(berryType).harvestAmount));

    const unlockedBerries = () => App.game.farming.unlockedBerries
        .map((isUnlocked, berryType) => (isUnlocked() ? berryType : null))
        .filter((berryType) => berryType !== null);

    const spreadSetupGrid = (grid) => grid.replace(/\|/g, '');

    // [label, legend, grid, harvested], with the player's berry put in.
    const formationLayout = (formation, targetBerry) => [...spreadSetupGrid(formation[2])].map((cell) => {
        if (cell === '.') {
            return null;
        }
        const berry = cell === FARM_TARGET ? targetBerry : formation[1][FARM_SETUP_DIGITS.indexOf(cell)];
        if (berry === null || berry === undefined) {
            return null;
        }
        return { berry, harvest: (formation[3] ?? '').includes(cell), target: cell === FARM_TARGET };
    });

    const formationNeedsTarget = (formation) => formation[2].includes(FARM_TARGET);

    const formationCanBePlanted = (formation) => formation[1].every(isBerryUnlocked);

    // A setup is offered once any of its formations can be planted at all.
    const availableSetups = () => Object.keys(FARM_SETUPS)
        .filter((key) => FARM_SETUPS[key].formations.some((formation) => formationCanBePlanted(resolveFormation(formation, null))));

    const isParasiteBerry = (berryType) => PARASITE_BERRY_NAMES.includes(berryName(berryType));

    // Everything a setup is built from. The tabs edit the selected one; Start
    // copies it, and the keeper works from that copy until Stop.
    const selectedFarmChoice = () => ({
        mode: farmMode,
        preset: farmPreset,
        layoutFormation: farmLayoutFormation,
        targetBerry: farmTargetBerry,
        singleBerry: farmSingleBerry,
        mutationBerry: farmMutationBerry,
        formationLabel: farmFormationLabel,
        sweet: alcremieSweet,
        spins: alcremieSpinsWanted,
    });

    // Wanderer formations come in pairs: Babiri around a parasite attractor, or
    // none, since Babiri also stops the mutations nothing else here wants.
    // The plot the berry already grows in, so one that has just mutated in is
    // grown where it stands rather than needing another from the bag.
    const farmAnchorFor = (targetBerry) => {
        const index = targetBerry === null || targetBerry === undefined
            ? -1
            : App.game.farming.plotList.findIndex((plot) => plot.isUnlocked && plot.berry === targetBerry);
        return index === -1 ? Math.floor(FARM_PLOT_COUNT / 2) : index;
    };

    // { around, edges }: the berry in the middle, `around` in the eight plots
    // touching it, `edges` two plots out in a straight line, clipped to the farm.
    const resolveFormation = (formation, targetBerry) => {
        if (Array.isArray(formation)) {
            return formation;
        }
        const anchor = farmAnchorFor(targetBerry);
        const legend = [BerryType[formation.around]].concat(formation.edges ? [BerryType[formation.edges]] : []);
        const cells = Array.from({ length: FARM_PLOT_COUNT }, (_, index) => {
            const dx = Math.abs((index % FARM_WIDTH) - (anchor % FARM_WIDTH));
            const dy = Math.abs(Math.floor(index / FARM_WIDTH) - Math.floor(anchor / FARM_WIDTH));
            if (!dx && !dy) {
                return FARM_TARGET;
            }
            if (dx <= 1 && dy <= 1) {
                return '0';
            }
            return formation.edges && dx + dy === 2 && (!dx || !dy) ? '1' : '.';
        });
        const grid = [0, 5, 10, 15, 20].map((start) => cells.slice(start, start + FARM_WIDTH).join('')).join('|');
        return [formation.label, legend, grid, FARM_TARGET];
    };

    const layoutFormations = (setupKey, targetBerry) => {
        const setup = FARM_SETUPS[setupKey];
        if (!setup) {
            return [];
        }
        const wantsBabiri = setupKey === 'wandering' && targetBerry !== null && isParasiteBerry(targetBerry);
        return setup.formations
            .map((formation) => resolveFormation(formation, targetBerry))
            .filter(formationCanBePlanted)
            .filter((formation) => setupKey !== 'wandering' || formation[1].includes(BerryType.Babiri) === wantsBabiri);
    };

    const passiveAuraOf = (berryType) => {
        const aura = berryData(berryType)?.aura;
        const name = aura ? AuraType[aura.auraType] : null;
        // Chilan and Micle carry these auras too, but turned down.
        return PASSIVE_AURAS[name] && aura.getAuraValue(PlotStage.Berry) > 1 ? PASSIVE_AURAS[name] : null;
    };

    const layoutChoiceBerries = (setupKey) => (setupKey === 'infinite'
        ? unlockedBerries().filter((berryType) => passiveAuraOf(berryType))
        : unlockedBerries());

    // ---------------------------------------------------------------------
    // Mutation layouts
    // ---------------------------------------------------------------------

    // Every planting formation the wiki publishes for a berry, keyed by the
    // berry it produces: [label, legend, grid, sites]. The legend holds BerryType
    // ids; the grid reads row by row, a digit indexing the legend and '.' for a
    // plot the formation leaves empty; sites marks the plots the wiki shades as
    // able to mutate, and is left off where its picture disagreed with its code.
    //
    // Decoded from the Farm Simulator code beside each formation on
    // wiki.pokeclicker.com/#!Berries/<name>, which is a base64 save holding all
    // 25 plots, so these are the wiki's own layouts and not a reading of its
    // pictures. They beat anything derived from the mutation alone, which knows
    // nothing about which berries are expensive: for Kee the wiki spends 4 Liechi
    // and 4 Ganlon and leaves 17 plots able to mutate, against 5 and 5 for 11.
    const FARM_WIKI_SETUPS = {
        Persim: [
            ['Persim Mutation', [2, 6], '0..0.|.1..1|.....|0..0.|.1..1', '.**.*|*.**.|*****|.**.*|*.**.'], // Pecha, Oran
        ],
        Razz: [
            ['Razz Mutation', [0, 5], '0..0.|.1..1|.....|0..0.|.1..1', '.**.*|*.**.|*****|.**.*|*.**.'], // Cheri, Leppa
        ],
        Bluk: [
            ['Bluk Mutation', [1, 5], '0..0.|.1..1|.....|0..0.|.1..1', '.**.*|*.**.|*****|.**.*|*.**.'], // Chesto, Leppa
        ],
        Nanab: [
            ['Nanab Mutation', [2, 4], '0..0.|.1..1|.....|0..0.|.1..1', '.**.*|*.**.|*****|.**.*|*.**.'], // Pecha, Aspear
        ],
        Wepear: [
            ['Wepear Mutation', [3, 6], '0..0.|.1..1|.....|0..0.|.1..1', '.**.*|*.**.|*****|.**.*|*.**.'], // Rawst, Oran
        ],
        Pinap: [
            ['Pinap Mutation', [4, 7], '0..0.|.1..1|.....|0..0.|.1..1', '.**.*|*.**.|*****|.**.*|*.**.'], // Aspear, Sitrus
        ],
        Figy: [
            ['Figy Mutation', [0], '.0..0|00.00|.....|.0..0|00.00', '*.**.|..*..|*****|*.**.|..*..'], // Cheri
        ],
        Wiki: [
            ['Wiki Mutation', [1], '.0..0|00.00|.....|.0..0|00.00', '*.**.|..*..|*****|*.**.|..*..'], // Chesto
        ],
        Mago: [
            ['Mago Mutation', [2], '.0..0|00.00|.....|.0..0|00.00', '*.**.|..*..|*****|*.**.|..*..'], // Pecha
        ],
        Aguav: [
            ['Aguav Mutation', [3], '.0..0|00.00|.....|.0..0|00.00', '*.**.|..*..|*****|*.**.|..*..'], // Rawst
        ],
        Iapapa: [
            ['Iapapa Mutation', [4], '.0..0|00.00|.....|.0..0|00.00', '*.**.|..*..|*****|*.**.|..*..'], // Aspear
        ],
        Lum: [
            ['Lum Mutation', [7, 6, 4, 5, 2, 3, 1, 0], '01210|3.4.3|56765|3.4.3|01210', '.....|.*.*.|.....|.*.*.|.....'], // Sitrus, Oran, Aspear, Leppa, Pecha, Rawst, Chesto, Cheri
        ],
        Pomeg: [
            ['Pomeg Mutation', [16, 18], '0..0.|.1..1|.....|0..0.|.1..1', '.**.*|*.**.|*****|.**.*|*.**.'], // Mago, Iapapa
        ],
        Kelpsy: [
            ['Kelpsy Mutation', [1, 8], '0..0.|.1..1|.....|0..0.|.1..1', '.**.*|*.**.|*****|.**.*|*.**.'], // Chesto, Persim
        ],
        Qualot: [
            ['PM Qualot Mutation', [13, 16], '0..0.|.1..1|.....|0..0.|.1..1', '.**.*|*.**.|*****|.**.*|*.**.'], // Pinap, Mago
            ['CAP Qualot Mutation', [0, 2, 4, 1], '.0..0|12.12|.....|30..0|12.12'], // Cheri, Pecha, Aspear, Chesto
        ],
        Hondew: [
            ['Hondew Mutation', [17, 14, 15], '.0..0|12.12|.....|.0..0|12.12', '*.**.|..*..|*****|*.**.|..*..'], // Aguav, Figy, Wiki
        ],
        Grepa: [
            ['Grepa Mutation', [14, 17], '0..0.|.1..1|.....|0..0.|.1..1', '.**.*|*.**.|*****|.**.*|*.**.'], // Figy, Aguav
        ],
        Tamato: [
            ['Tamato Mutation', [9, 20], '00000|01001|00000|00000|01001', '*****|*.**.|*****|*****|*.**.'], // Razz, Pomeg
        ],
        Cornn: [
            ['Cornn Mutation', [5, 10, 15], '.0..0|12.12|.....|.0..0|12.12', '*.**.|..*..|*****|*.**.|..*..'], // Leppa, Bluk, Wiki
        ],
        Magost: [
            ['Magost Mutation', [2, 11, 16], '.0..0|12.12|.....|.0..0|12.12', '*.**.|..*..|*****|*.**.|..*..'], // Pecha, Nanab, Mago
        ],
        Rabuta: [
            ['Rabuta Mutation', [4, 17], '00000|01001|00000|00000|01001', '*****|*.**.|*****|*****|*.**.'], // Aspear, Aguav
        ],
        Nomel: [
            ['Nomel Mutation', [12, 13], '0..0.|.1..1|.....|0..0.|.1..1', '.**.*|*.**.|*****|.**.*|*.**.'], // Wepear, Pinap
        ],
        Spelon: [
            ['Spelon Mutation', [25], '00000|00000|00000|00000|00000', '.....|.***.|.***.|.***.|.....'], // Tamato
        ],
        Pamtre: [
            ['Pamtre Mutation', [26], '00000|00000|00000|00000|00000', '.....|.***.|.***.|.***.|.....'], // Cornn
        ],
        Watmel: [
            ['Watmel Mutation', [27], '00000|00000|00000|00000|00000', '.....|.***.|.***.|.***.|.....'], // Magost
        ],
        Durin: [
            ['Durin Mutation', [28], '00000|00000|00000|00000|00000', '.....|.***.|.***.|.***.|.....'], // Rabuta
        ],
        Belue: [
            ['Belue Mutation', [29], '00000|00000|00000|00000|00000', '.....|.***.|.***.|.***.|.....'], // Nomel
        ],
        Pinkan: [
            ['Pinkan Mutation', [11, 2, 16, 8, 22, 27, 32], '0.1.0|2.3.2|45654|2.3.2|0.1.0', '.....|.*.*.|.....|.*.*.|.....'], // Nanab, Pecha, Mago, Persim, Qualot, Magost, Watmel
        ],
        Occa: [
            ['Occa Mutation', [9, 14, 25, 30], '0.1.0|2.3.2|.....|1.0.1|3.2.3', '.*.*.|.*.*.|.*.*.|.*.*.|.*.*.'], // Razz, Figy, Tamato, Spelon
        ],
        Passho: [
            ['Passho Mutation', [1, 6, 21, 44], '0.1.0|2.3.2|.....|1.0.1|3.2.3', '.*.*.|.*.*.|.*.*.|.*.*.|.*.*.'], // Chesto, Oran, Kelpsy, Coba
        ],
        Wacan: [
            ['Wacan Mutation', [13, 18, 22, 24], '0.1.0|2.3.2|.....|1.0.1|3.2.3', '.*.*.|.*.*.|.*.*.|.*.*.|.*.*.'], // Pinap, Iapapa, Qualot, Grepa
        ],
        Rindo: [
            ['Rindo Mutation', [14, 17], '0..0.|.1..1|.....|0..0.|.1..1', '.**.*|*.**.|*****|.**.*|*.**.'], // Figy, Aguav
            ['', [0, 17], '0..0.|.1..1|.....|0..0.|.1..1', '.**.*|*.**.|*****|.**.*|*.**.'], // Cheri, Aguav
        ],
        Chople: [
            ['Chople Mutation', [30], '00.00|00.00|.....|00.00|00.00', '**.**|**.**|.....|**.**|**.**'], // Spelon
        ],
        Kebia: [
            ['Kebia Mutation', [31], '00.00|00.00|.....|00.00|00.00', '**.**|**.**|.....|**.**|**.**'], // Pamtre
        ],
        Shuca: [
            ['Shuca Mutation', [32], '00.00|00.00|.....|00.00|00.00', '**.**|**.**|.....|**.**|**.**'], // Watmel
        ],
        Charti: [
            ['Charti Mutation', [26], '00.00|00.00|.....|00.00|00.00', '**.**|**.**|.....|**.**|**.**'], // Cornn
        ],
        Kasib: [
            ['Kasib Mutation', [0], '00000|00000|00000|00000|00000', '*****|*****|*****|*****|*****'], // Cheri
        ],
        Haban: [
            ['Haban Mutation', [39, 38, 37, 36], '.012.|2...0|1.3.1|0...2|.210.', '.....|.***.|.*.*.|.***.|.....'], // Rindo, Wacan, Passho, Occa
        ],
        Colbur: [
            ['Colbur Mutation', [28, 48, 45], '.0..0|12.12|.....|.0..0|12.12', '*.**.|..*..|*****|*.**.|..*..'], // Rabuta, Kasib, Payapa
        ],
        Babiri: [
            ['Babiri Mutation', [43, 47], '00000|1.0.1|11111|1.0.1|00000', '.....|.*.*.|.....|.*.*.|.....'], // Shuca, Charti
        ],
        Chilan: [
            ['Chilan Mutation', [41], '00000|00000|00000|00000|00000', '*****|*****|*****|*****|*****'], // Chople
        ],
        Roseli: [
            ['Roseli Mutation', [16, 27, 11, 32], '0.1.0|2.3.2|.....|1.0.1|3.2.3', '.*.*.|.*.*.|.*.*.|.*.*.|.*.*.'], // Mago, Magost, Nanab, Watmel
        ],
        Snover: [
            ['Snover Mutation', [51], '00000|00000|00000|000..|00...', '.....|.....|.....|.....|....*'], // Babiri
            ['Snover Mutation w/ Freeze Mulch', [51], '00000|00000|00000|00000|.....', '.....|.....|.....|.....|*****'], // Babiri
            ['Snover Nonsense w/ Freeze Mulch', [51, 42], '00000|01010|00.00|01010|00000', '.....|.....|..*..|.....|.....'], // Babiri, Kebia
        ],
        Micle: [
            ['Center Micle Mutation', [31], '00000|00.00|0...0|00.00|00000', '.....|..*..|.***.|..*..|.....'], // Pamtre
            ['Corner Micle Mutation', [31], '00000|00000|00000|000..|00...', '.....|.....|.....|...**|..***'], // Pamtre
        ],
        Custap: [
            ['Custap Mutation w/ Watmel', [32], '.000.|00000|00.00|00000|.000.', '*...*|.....|..*..|.....|*...*'], // Watmel
            ['Custap Mutation w/ Pinkan', [35], '00000|00..0|0...0|0..00|00000', '.....|..**.|.***.|.**..|.....'], // Pinkan
        ],
        Jaboca: [
            ['Jaboca Mutation', [33], '00000|00.00|0...0|00.00|00000', '.....|..*..|.***.|..*..|.....'], // Durin
        ],
        Rowap: [
            ['Rowap Mutation', [34], '00000|00.00|0...0|00.00|00000', '.....|..*..|.***.|..*..|.....'], // Belue
        ],
        Kee: [
            ['Kee Mutation', [61, 62], '0..0.|.1..1|.....|0..0.|.1..1', '.**.*|*.**.|*****|.**.*|*.**.'], // Liechi, Ganlon
            ['Kee Mutation w/ Kebia', [61, 62, 42], '.0.1.|1...0|..2..|0...1|.1.0.', '*.*.*|.***.|**.**|.***.|*.*.*'], // Liechi, Ganlon, Kebia
        ],
        Maranga: [
            ['Maranga Mutation', [63, 64], '0..0.|.1..1|.....|0..0.|.1..1', '.**.*|*.**.|*****|.**.*|*.**.'], // Salac, Petaya
            ['Maranga Mutation w/ Kebia', [63, 64, 42], '.0.1.|1...0|..2..|0...1|.1.0.', '*.*.*|.***.|**.**|.***.|*.*.*'], // Salac, Petaya, Kebia
        ],
        Liechi: [
            ['Liechi Mutation', [37], '00000|00000|00..0|00000|00000', '.....|.....|..**.|.....|.....'], // Passho
        ],
        Ganlon: [
            ['Ganlon Mutation', [43], '00000|00000|00..0|00000|00000', '.....|.....|..**.|.....|.....'], // Shuca
        ],
        Salac: [
            ['Salac Mutation', [44], '00000|00000|00..0|00000|00000', '.....|.....|..**.|.....|.....'], // Coba
        ],
        Petaya: [
            ['Classic 4 Petaya', [48, 45, 40, 43, 38, 41, 44, 42, 49, 50, 51, 47, 46, 36, 39, 37, 53, 52], '0.1.2|3...4|567.8|9ab.c|defgh', '.*.*.|.***.|...*.|...*.|.....'], // Kasib, Payapa, Yache, Shuca, Wacan, Chople, Coba, Kebia, Haban, Colbur, Babiri, Charti, Tanga, Occa, Rindo, Passho, Roseli, Chilan
            ['Reverse L Petaya', [48, 42, 43, 41, 44, 53, 45, 52, 50, 51, 47, 40, 49, 36, 39, 37, 38, 46], '0.111|2....|34567|89abc|defgh', '.*...|.****|.....|.....|.....'], // Kasib, Kebia, Shuca, Chople, Coba, Roseli, Payapa, Chilan, Colbur, Babiri, Charti, Yache, Haban, Occa, Rindo, Passho, Wacan, Tanga
            ['Two Spot Petaya', [36, 51, 46, 40, 48, 50, 42, 38, 49, 44, 37, 52, 45, 43, 53, 39, 47, 41], '01234|56789|a6..b|166cd|efg1h', '.....|.....|..**.|.....|.....'], // Occa, Babiri, Tanga, Yache, Kasib, Colbur, Kebia, Wacan, Haban, Coba, Passho, Chilan, Payapa, Shuca, Roseli, Rindo, Charti, Chople
        ],
        Apicot: [
            ['Apicot Mutation', [52], '00000|00000|00..0|00000|00000', '.....|.....|..**.|.....|.....'], // Chilan
        ],
        Lansat: [
            ['Lansat Mutation', [53], '00000|00000|00..0|00000|00000', '.....|.....|..**.|.....|.....'], // Roseli
        ],
        Starf: [
            ['Roseli Setup', [53], '00000|00000|0...0|00000|00000', '.....|.....|.***.|.....|.....'], // Roseli
            ['Roseli + Lum Setup', [53, 19], '00000|01010|00.00|01010|00000', '.....|.....|..*..|.....|.....'], // Roseli, Lum
        ],
    };

    const wikiSetupLayout = (setup) => [...spreadSetupGrid(setup[2])]
        .map((cell) => (cell === '.' ? null : { berry: setup[1][FARM_SETUP_DIGITS.indexOf(cell)], harvest: false }));

    const wikiSetupSites = (setup) => (setup[3]
        ? [...spreadSetupGrid(setup[3])].map((cell) => cell === '*')
        : null);

    // The four Enigma asks of this player. getReqs reseeds from the trainer id,
    // so it agrees with the Berrydex hints; the game itself calls it every second.
    const enigmaRequirements = () => {
        try {
            return typeof EnigmaMutation !== 'undefined' ? EnigmaMutation.getReqs() : null;
        } catch (error) {
            return null;
        }
    };

    // Plot.findPlusPlots order, which is the order getReqs answers in.
    const ENIGMA_SIDES = [
        { name: 'north', dx: 0, dy: -1 },
        { name: 'west', dx: -1, dy: 0 },
        { name: 'east', dx: 1, dy: 0 },
        { name: 'south', dx: 0, dy: 1 },
    ];
    // Corners of the inner square first: they share no side with each other.
    const ENIGMA_SITE_ORDER = [6, 18, 8, 16, 12, 7, 11, 13, 17];

    // Every inner plot that can be given its four sides without breaking one
    // already placed; a site needs all four, so the edge never qualifies.
    const enigmaFormation = (reqs) => {
        const grid = new Array(FARM_PLOT_COUNT).fill(undefined);
        const sites = new Array(FARM_PLOT_COUNT).fill(false);
        ENIGMA_SITE_ORDER.forEach((site) => {
            if (grid[site] !== undefined) {
                return;
            }
            const x = site % FARM_WIDTH;
            const y = Math.floor(site / FARM_WIDTH);
            const sides = ENIGMA_SIDES.map(({ dx, dy }) => (y + dy) * FARM_WIDTH + x + dx);
            if (!sides.every((cell, side) => grid[cell] === undefined || grid[cell] === reqs[side])) {
                return;
            }
            grid[site] = null;
            sites[site] = true;
            sides.forEach((cell, side) => { grid[cell] = reqs[side]; });
        });
        return {
            layout: grid.map((cell) => (typeof cell === 'number' ? { berry: cell, harvest: false } : null)),
            sites,
        };
    };

    const canMutateInto = (berryType) => !isBerryUnlocked(berryType)
        && App.game.farming.mutations.some((mutation) => mutation.mutatedBerry === berryType && mutation.unlocked);

    // One entry per formation, across every berry the game would let this save
    // mutate now.
    const mutationOptions = () => {
        const options = [];
        Object.keys(FARM_WIKI_SETUPS).forEach((name) => {
            const berryType = BerryType[name];
            if (!canMutateInto(berryType)) {
                return;
            }
            FARM_WIKI_SETUPS[name].forEach((setup) => {
                options.push({
                    berryType,
                    formationLabel: setup[0],
                    label: setup[0],
                    layout: wikiSetupLayout(setup),
                    sites: wikiSetupSites(setup),
                });
            });
        });

        // The wiki cannot draw this one: the four berries differ per player.
        const reqs = enigmaRequirements();
        if (reqs && canMutateInto(BerryType.Enigma)) {
            options.push(Object.assign(enigmaFormation(reqs), {
                berryType: BerryType.Enigma,
                formationLabel: 'Enigma',
                label: reqs.map((berry, side) => `${berryName(berry)} ${ENIGMA_SIDES[side].name}`).join(', '),
                enigma: reqs,
            }));
        }
        return options;
    };

    const selectedMutationOption = (choice, options = mutationOptions()) => options
        .find((option) => option.berryType === choice.mutationBerry && option.formationLabel === choice.formationLabel)
        ?? options.find((option) => option.berryType === choice.mutationBerry)
        ?? options[0]
        ?? null;

    // ---------------------------------------------------------------------
    // Goals
    // ---------------------------------------------------------------------

    // Seconds to ripe, as the plot would actually grow it. The aura part is an
    // estimate: the neighbours it reads are the ones growing there now.
    const ripeSeconds = (berryType, plot) => {
        const multiplier = App.game.farming.getGrowthMultiplier() * (plot?.getGrowthMultiplier() ?? 1);
        return berryData(berryType).growthTime[3] / (multiplier || 1);
    };

    const ALL_SWEETS = -1;

    const alcremieSweets = () => (typeof BattleCafeController === 'undefined'
        ? []
        : Object.keys(BattleCafeController.evolutions).map(Number));

    const sweetName = (sweet) => GameConstants.AlcremieSweet?.[sweet] ?? `Sweet ${sweet}`;

    // What the Battle Cafe charges for the chosen sweet, or every sweet, times
    // the spins wanted. getPrice is private in the game's TypeScript, which
    // erases at runtime.
    const alcremieShortfalls = (choice) => {
        const sweets = choice.sweet === ALL_SWEETS ? alcremieSweets() : [choice.sweet];
        const needed = new Map();
        sweets.forEach((sweet) => {
            (BattleCafeController.getPrice(sweet) ?? []).forEach((cost) => {
                needed.set(cost.berry, (needed.get(cost.berry) ?? 0) + cost.amount * choice.spins);
            });
        });

        const shortfalls = [];
        needed.forEach((amount, berryType) => {
            const short = amount - App.game.farming.berryInventory[berryType]();
            if (short > 0) {
                shortfalls.push({ berryType, short });
            }
        });
        return shortfalls;
    };

    // Locked, or none left to plant: short for good until something else makes it.
    const canGrowBerry = (berryType) => isBerryUnlocked(berryType)
        && App.game.farming.berryInventory[berryType]() > 0;

    const alcremieUngrowable = (choice) => alcremieShortfalls(choice)
        .filter(({ berryType }) => !canGrowBerry(berryType))
        .map(({ berryType }) => berryType);

    // The berry that takes longest to grow the rest of, not the one you are
    // shortest of: a thousand Passho are quicker than a hundred Haban.
    const alcremieTargetBerry = (choice) => {
        let worst = null;
        alcremieShortfalls(choice).filter(({ berryType }) => canGrowBerry(berryType)).forEach(({ berryType, short }) => {
            const seconds = (short / berriesPerHarvest(berryType)) * berryData(berryType).growthTime[3];
            if (!worst || seconds > worst.seconds) {
                worst = { berryType, seconds };
            }
        });
        return worst?.berryType ?? null;
    };

    const findFormation = (setupKey, label) => FARM_SETUPS[setupKey].formations.find((formation) => formation[0] === label);

    const selectedLayoutFormation = (choice) => {
        const formations = layoutFormations(choice.preset, choice.targetBerry);
        return formations.find((formation) => formation[0] === choice.layoutFormation) ?? formations[0] ?? null;
    };

    // The formation each goal plants and the berry it plants it around.
    const farmModeFormation = (choice) => {
        if (choice.mode === FarmMode.single) {
            return { formation: FILL_FORMATION, target: choice.singleBerry };
        }
        if (choice.mode === FarmMode.alcremie) {
            const target = alcremieTargetBerry(choice);
            // Half-berry harvests need the harvest aura more than they need plots.
            const isHalf = target !== null && berryData(target).harvestAmount < 1;
            return {
                formation: isHalf ? findFormation('handoff', 'Passho phase — harvest') : findFormation('harvest', 'Passho + Petaya'),
                target,
            };
        }
        return { formation: selectedLayoutFormation(choice), target: choice.targetBerry };
    };

    // ---------------------------------------------------------------------
    // The keeper
    // ---------------------------------------------------------------------

    let farmLayout = null;
    // Where the chosen formation says the berry can appear, for mulch and preview.
    let farmLayoutSites = null;
    let farmLayoutKey = '';
    let farmLayoutStartedAt = 0;
    let farmStatusText = 'Idle';
    // With replanting off, each plot is planted once per run.
    const farmPlantedPlots = new Set();
    const farmModeTarget = (choice) => (choice.mode === FarmMode.mutation
        ? selectedMutationOption(choice)?.berryType ?? null
        : farmModeFormation(choice).target);

    // Everything the tab needs to draw for a choice.
    const buildFarmLayout = (choice) => {
        if (choice.mode === FarmMode.mutation) {
            const option = selectedMutationOption(choice);
            return option
                ? { layout: option.layout, sites: option.sites, enigma: option.enigma ?? null }
                : { layout: null, sites: null, enigma: null };
        }
        const { formation, target } = farmModeFormation(choice);
        if (!formation || (formationNeedsTarget(formation) && target === null)) {
            return { layout: null, sites: null, enigma: null };
        }
        return { layout: formationLayout(formation, target), sites: null, enigma: null };
    };

    // Rebuilt only when the layout itself would change, so the planting
    // schedule is not restarted every tick. Within a run that is only Alcremie
    // moving on to its next berry.
    const farmLayoutSignature = (choice) => JSON.stringify([choice, farmModeTarget(choice)]);

    const ensureFarmLayout = (choice) => {
        const signature = farmLayoutSignature(choice);
        if (signature !== farmLayoutKey) {
            const built = buildFarmLayout(choice);
            farmLayoutKey = signature;
            farmLayout = built.layout;
            farmLayoutSites = built.sites;
            farmLayoutStartedAt = Date.now();
            // A plot already holding its berry counts as planted this run.
            farmPlantedPlots.clear();
            (farmLayout ?? []).forEach((cell, index) => {
                if (cell && farmPlot(index)?.berry === cell.berry) {
                    farmPlantedPlots.add(index);
                }
            });
        }
        return farmLayout;
    };

    // The berries a setup is built on, and how many plots call for each. Held
    // plots are the structure: their berries have to be in the bag up front,
    // since nothing in the layout ever harvests one back. Harvested plots pay
    // for themselves, so one berry is enough to get those going.
    const farmCoreBerries = (layout) => {
        const needed = new Map();
        layout.forEach((cell) => {
            if (cell && !cell.harvest) {
                needed.set(cell.berry, (needed.get(cell.berry) ?? 0) + 1);
            }
        });
        return needed;
    };

    // What the bag is short of, counting the plots already holding the berry:
    // a setup half planted by hand needs only the rest.
    const farmCoreShortfall = (layout) => {
        const planted = new Map();
        layout.forEach((cell, index) => {
            const plot = farmPlot(index);
            if (cell && !cell.harvest && plot?.isUnlocked && !plot.isEmpty() && plot.berry === cell.berry) {
                planted.set(cell.berry, (planted.get(cell.berry) ?? 0) + 1);
            }
        });

        const shortfall = [];
        farmCoreBerries(layout).forEach((count, berryType) => {
            const wanted = count - (planted.get(berryType) ?? 0);
            const have = App.game.farming.berryInventory[berryType]();
            if (have < wanted) {
                shortfall.push({ berryType, wanted, have });
            }
        });
        return shortfall;
    };

    const farmShortfallText = (shortfall) => shortfall
        .map(({ berryType, wanted, have }) => `${berryName(berryType)} ${have}/${wanted}`)
        .join(', ');

    const berriesMissingFor = (layout) => {
        const missing = new Set();
        layout.forEach((cell, index) => {
            const plot = farmPlot(index);
            if (cell && plot?.isUnlocked && plot.isEmpty() && !App.game.farming.hasBerry(cell.berry)) {
                missing.add(cell.berry);
            }
        });
        return [...missing];
    };

    // A setup only works while all of it is ripe, so each berry waits out the
    // difference between its own growing time and the slowest one in the layout,
    // which is what the wiki's timing tables do by hand. A berry there is none of
    // sets no pace, or it would hold up the whole layout.
    // The player's own berry stays out of it: it is what the setup is for, so it
    // goes in at once and never holds the setup back.
    const plantingDelays = (layout) => {
        const seconds = layout.map((cell, index) => {
            const plot = farmPlot(index);
            const isComing = cell && !cell.target && (!plot.isEmpty() || App.game.farming.hasBerry(cell.berry));
            return isComing ? ripeSeconds(cell.berry, plot) : 0;
        });
        const slowest = seconds.reduce((left, right) => Math.max(left, right), 0);
        return { slowest, delays: seconds.map((value, index) => (layout[index]?.target ? 0 : slowest - value)) };
    };

    const isAboutToWither = (plot) => plot.stage() === PlotStage.Berry
        && plot.calcTimeLeft(true) <= FARM_WITHER_MARGIN_SECONDS;

    const applyFarmLayout = (layout, isManual) => {
        const farming = App.game.farming;
        const elapsed = (Date.now() - farmLayoutStartedAt) / 1000;
        const { slowest, delays } = plantingDelays(layout);

        layout.forEach((cell, index) => {
            const plot = farming.plotList[index];
            // Safe-locked plots are the player saying "not this one".
            if (!plot?.isUnlocked || plot.isSafeLocked) {
                return;
            }
            const isRipe = !plot.isEmpty() && plot.stage() === PlotStage.Berry;

            if (!cell) {
                // Only clear a plot the layout wants bare when asked to by hand.
                if (isManual && isRipe) {
                    farming.harvest(index);
                }
                return;
            }
            if (!plot.isEmpty()) {
                if (plot.berry === cell.berry && !cell.harvest) {
                    // Held for its aura, then picked just before it withers: a
                    // berry and its Farm Points back, where withering gives none.
                    if (isAboutToWither(plot)) {
                        farming.harvest(index);
                    }
                    return;
                }
                if (isRipe) {
                    farming.harvest(index);
                } else if (isManual && plot.berry !== cell.berry) {
                    farming.shovel(index);
                }
                return;
            }
            if (!isFarmReplanting && farmPlantedPlots.has(index)) {
                return;
            }
            if (!farming.hasBerry(cell.berry)) {
                return;
            }
            // Past the slowest berry's own growing time the schedule is over, so
            // a replacement goes straight in.
            if (elapsed < slowest && elapsed < delays[index]) {
                return;
            }
            farming.plant(index, cell.berry);
            if (!plot.isEmpty()) {
                farmPlantedPlots.add(index);
            }
        });
    };

    // With replanting off the run ends once every plot it planted is picked.
    const isFarmHarvestedOut = (layout) => !isFarmReplanting && layout.every((cell, index) => {
        const plot = farmPlot(index);
        return !cell || !plot?.isUnlocked || plot.isSafeLocked || (farmPlantedPlots.has(index) && plot.isEmpty());
    });

    // Mulch only counts while the mutation can roll, which is once every
    // requirement is ripe; before that it would run out for nothing. One at a
    // time, topped up as each runs out.
    // Plots holding something the layout does not put there: another mutation,
    // or the Starf a shiny wanderer leaves behind.
    const farmStrayPlots = (layout) => layout
        .map((cell, index) => {
            const plot = farmPlot(index);
            const isStray = plot?.isUnlocked && !plot.isSafeLocked && !plot.isEmpty() && plot.berry !== cell?.berry;
            return isStray ? index : null;
        })
        .filter((index) => index !== null);

    // Ripe or not: an unripe one costs a shovel, which Farming.shovel takes or
    // refuses on its own.
    const removeStrayBerries = (layout) => {
        farmStrayPlots(layout).forEach((index) => App.game.farming.shovel(index));
    };

    const mulchMutationSites = (layout, sites) => {
        const farming = App.game.farming;
        // A stray berry means some mutation already landed, and the formation is
        // not the one the mulch was meant for until it goes.
        const isReady = farmStrayPlots(layout).length === 0 && layout.every((cell, index) => {
            const plot = farmPlot(index);
            return !cell || !plot?.isUnlocked || plot.stage() === PlotStage.Berry;
        });
        if (!isReady) {
            return;
        }
        const mulch = FARM_MUTATION_MULCHES.map((name) => MulchType[name])
            .find((type) => farming.mulchList[type]?.() > 0);
        if (mulch === undefined) {
            return;
        }
        // Without the wiki's squares, a growing mutation lands in the empty plots.
        (sites ?? layout.map((cell) => cell === null)).forEach((isSite, index) => {
            const plot = farmPlot(index);
            if (isSite && plot?.isUnlocked && !plot.isSafeLocked && plot.mulch === MulchType.None) {
                farming.addMulch(index, mulch, 1);
            }
        });
    };

    // Through handleWanderer, as a click on it would be: the player's own ball
    // filters choose the ball, and with none it flees as it would anyway.
    const catchFarmWanderers = () => {
        App.game.farming.plotList.forEach((plot) => {
            if (plot.canCatchWanderer?.()) {
                App.game.farming.handleWanderer(plot);
            }
        });
    };

    const stopFarm = (message, isFinished = false) => {
        isFarmRunning = false;
        farmRun = null;
        farmStatusText = message;
        notify(message);
        if (isFinished) {
            playDoneSound();
        }
        refreshPanel();
    };

    // True when the run is over; the layout itself follows the target, so a goal
    // that still has work to do simply rebuilds around the next berry.
    const isFarmGoalReached = (run) => {
        if (run.mode === FarmMode.mutation) {
            return run.mutationBerry !== null && isBerryUnlocked(run.mutationBerry);
        }
        if (run.mode === FarmMode.alcremie) {
            return alcremieTargetBerry(run) === null;
        }
        return false;
    };

    const alcremieDoneMessage = (run) => {
        const ungrowable = alcremieUngrowable(run);
        return ungrowable.length
            ? `Alcremie: grown all it can — ${ungrowable.map(berryName).join(', ')} still short, none to plant`
            : 'Alcremie berries stocked';
    };

    const farmTick = () => {
        if (!App.game?.farming?.canAccess()) {
            return;
        }
        // Wanderers turn up whether or not a layout is being kept.
        if (isWandererCatching) {
            catchFarmWanderers();
        }
        if (!isFarmRunning) {
            return;
        }
        // A run saved by an older version has no copy; the tabs are the best guess.
        if (!farmRun) {
            farmRun = resolveFarmChoice(selectedFarmChoice());
        }
        if (isFarmGoalReached(farmRun)) {
            stopFarm(farmRun.mode === FarmMode.mutation
                ? `${berryName(farmRun.mutationBerry)} unlocked`
                : alcremieDoneMessage(farmRun), true);
            return;
        }

        const layout = ensureFarmLayout(farmRun);
        if (!layout) {
            stopFarm('Nothing to plant — pick a berry');
            return;
        }

        if (farmRun.mode === FarmMode.mutation && isRemovingStrayBerries) {
            removeStrayBerries(layout);
        }
        applyFarmLayout(layout, false);
        if (farmRun.mode === FarmMode.mutation && isMulchingMutations) {
            mulchMutationSites(layout, farmLayoutSites);
        }
        if (isFarmHarvestedOut(layout)) {
            stopFarm('Farm harvested — replanting is off', true);
            return;
        }

        const missing = berriesMissingFor(layout);
        const strays = farmRun.mode === FarmMode.mutation
            ? [...new Set(farmStrayPlots(layout).map((index) => farmPlot(index).berry))]
            : [];
        farmStatusText = (missing.length
            ? `Waiting for ${missing.map(berryName).join(', ')}`
            : `Keeping ${farmModeStatus(farmRun)}`)
            + (strays.length
                ? ` — ${isMulchingMutations ? 'mulch paused, ' : ''}${strays.map(berryName).join(', ')} in the formation`
                : '');
    };

    const farmModeStatus = (choice) => {
        const target = farmModeTarget(choice);
        if (choice.mode === FarmMode.mutation) {
            return `the ${berryName(target)} mutation`;
        }
        if (choice.mode === FarmMode.alcremie) {
            const short = alcremieShortfalls(choice).find((entry) => entry.berryType === target);
            const ungrowable = alcremieUngrowable(choice);
            return `${berryName(target)} — ${Math.ceil(short?.short ?? 0).toLocaleString('en-US')} to go`
                + (ungrowable.length ? ` (none to plant: ${ungrowable.map(berryName).join(', ')})` : '');
        }
        if (choice.mode === FarmMode.single) {
            return `${berryName(target)} in every plot`;
        }
        const formation = selectedLayoutFormation(choice);
        const setupLabel = FARM_SETUPS[choice.preset]?.label ?? '';
        return `${setupLabel} — ${formation?.[0] ?? ''}`
            + (formation && formationNeedsTarget(formation) ? ` with ${berryName(target)}` : '');
    };

    // ---------------------------------------------------------------------
    // Auto tab
    // ---------------------------------------------------------------------

    let farmControlElements = null;

    // Fixed, so the grid keeps its shape whatever a plot's note says.
    const FARM_PLOT_SIZE = '56px';

    // Each goal's panel opens with what it does and what it leaves to you.
    const FARM_GOAL_HINTS = {
        single: 'Plants one berry in every plot, harvests it ripe and plants it again.',
        layout: 'Plants a setup from the wiki and keeps it.',
        alcremie: 'Grows what the Battle Cafe charges for a sweet, slowest berry first.',
        mutation: 'Plants a wiki formation for a berry you have not unlocked, and mulches it once it is ripe.',
    };

    const formatFarmWait = (seconds) => (typeof GameConstants?.formatTimeShortWords === 'function'
        // Takes milliseconds, and says "now" at zero.
        ? GameConstants.formatTimeShortWords(Math.ceil(seconds) * 1000)
        : `${Math.ceil(seconds / 60)} mins`);

    // Pins the fallbacks: once Kee unlocks, the mutation list would otherwise
    // hand the run the next berry along.
    const resolveFarmChoice = (choice) => {
        const resolved = Object.assign({}, choice);
        if (resolved.mode === FarmMode.mutation) {
            const option = selectedMutationOption(resolved);
            resolved.mutationBerry = option?.berryType ?? null;
            resolved.formationLabel = option?.formationLabel ?? null;
        } else if (resolved.mode === FarmMode.layout) {
            resolved.layoutFormation = selectedLayoutFormation(resolved)?.[0] ?? null;
        }
        return resolved;
    };

    const toggleFarm = () => {
        if (isFarmRunning) {
            stopFarm('Auto farm stopped');
            return;
        }
        // A fresh start replants on its own schedule rather than the last one's.
        const run = resolveFarmChoice(selectedFarmChoice());
        farmLayoutKey = '';
        const layout = ensureFarmLayout(run);
        if (!layout) {
            notify('Pick a berry for the farm first');
            return;
        }
        // Half a setup is not a setup: its auras and its mutation requirements
        // only work once every held plot is filled.
        const shortfall = farmCoreShortfall(layout);
        if (shortfall.length) {
            notify(`Not enough of the setup's own berries — ${farmShortfallText(shortfall)}`);
            return;
        }
        isFarmRunning = true;
        farmRun = run;
        farmStatusText = `Keeping ${farmModeStatus(run)}`;
        notify(`Auto farm started — ${farmModeStatus(run)}`);
        refreshPanel();
    };

    // Shovels the berries the layout does not want, which the tick never does.
    // While running it acts on the run, not on whichever tab is open.
    const plantFarmLayoutNow = () => {
        const choice = farmRun ?? resolveFarmChoice(selectedFarmChoice());
        farmLayoutKey = '';
        const layout = ensureFarmLayout(choice);
        if (!layout) {
            notify('Pick a berry for the farm first');
            return;
        }
        const shortfall = farmCoreShortfall(layout);
        if (shortfall.length) {
            notify(`Not enough of the setup's own berries — ${farmShortfallText(shortfall)}`);
            return;
        }
        applyFarmLayout(layout, true);
        refreshPanel();
    };

    const berryOptions = (berries, describe = () => '') => berries.map((berryType) => ({
        value: berryType,
        label: berryName(berryType) + describe(berryType),
    }));

    // One labelled control per row, so hiding the row takes its label with it.
    const buildFarmField = (parent, labelText, control) => {
        const row = buildRow();
        const label = buildElement('span', 'text-nowrap', labelText);
        label.style.minWidth = '8.5rem';
        row.appendChild(label);
        row.appendChild(control);
        parent.appendChild(row);
        return { row, label, control };
    };

    const buildFarmSelect = (parent, elementId, labelText, onChange) => {
        const select = buildSelect(elementId);
        select.addEventListener('change', () => {
            onChange(select.value);
            refreshPanel();
        });
        return buildFarmField(parent, labelText, select);
    };

    const buildFarmPreview = () => {
        // mx-auto centres it; the fixed cells keep it from stretching to fill.
        const table = buildElement('table', 'table table-bordered mx-auto my-2');
        Object.assign(table.style, { tableLayout: 'fixed', width: 'auto' });
        const body = buildElement('tbody');
        const cells = [];
        for (let row = 0; row < FARM_PLOT_COUNT / FARM_WIDTH; row++) {
            const tableRow = buildElement('tr');
            for (let column = 0; column < FARM_WIDTH; column++) {
                const cell = buildElement('td', 'text-center align-middle');
                Object.assign(cell.style, {
                    width: FARM_PLOT_SIZE, minWidth: FARM_PLOT_SIZE, maxWidth: FARM_PLOT_SIZE,
                    height: FARM_PLOT_SIZE, padding: '2px', overflow: 'hidden',
                });
                const image = buildElement('img');
                image.height = 24;
                cell.appendChild(image);
                const note = buildElement('div');
                Object.assign(note.style, {
                    fontSize: '0.7rem', lineHeight: '1.1', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                });
                cell.appendChild(note);
                tableRow.appendChild(cell);
                cells.push({ cell, image, note });
            }
            body.appendChild(tableRow);
        }
        table.appendChild(body);
        return { table, cells };
    };

    // What a plot is waiting for. The keeper plants a cell once the elapsed time
    // passes its own delay, so the same arithmetic gives the countdown.
    const farmPlotNote = (cell, plot, schedule, index) => {
        if (plot && !plot.isEmpty()) {
            if (plot.berry !== cell.berry) {
                return berryName(plot.berry);
            }
            return plot.stage() === PlotStage.Berry ? 'ripe' : formatFarmWait(plot.calcTimeLeft(true));
        }
        if (!App.game.farming.hasBerry(cell.berry)) {
            return 'none left';
        }
        if (!isFarmReplanting && farmPlantedPlots.has(index)) {
            return 'done';
        }
        const wait = schedule.elapsed >= schedule.slowest
            ? 0
            : Math.max(0, schedule.delays[index] - schedule.elapsed);
        return wait > 0 ? formatFarmWait(wait) : 'now';
    };

    const refreshFarmPreview = (layout, sites) => {
        const schedule = layout
            ? Object.assign(plantingDelays(layout), { elapsed: isFarmRunning ? (Date.now() - farmLayoutStartedAt) / 1000 : 0 })
            : { slowest: 0, delays: [], elapsed: 0 };

        farmControlElements.previewCells.forEach(({ cell, image, note }, index) => {
            const wanted = layout?.[index] ?? null;
            const plot = App.game.farming.plotList[index];
            // The wiki shades the plots a formation expects the berry to appear in.
            cell.style.backgroundColor = sites?.[index] ? 'rgba(128, 0, 128, 0.35)' : '';
            if (!wanted) {
                // Blanked, not just hidden, or the cell keeps the last berry it drew.
                image.style.display = 'none';
                image.removeAttribute('src');
                image.alt = '';
                note.textContent = plot && !plot.isEmpty() ? berryName(plot.berry) : '—';
                return;
            }
            image.style.display = '';
            image.src = FarmController.getBerryImage(wanted.berry);
            image.alt = berryName(wanted.berry);
            note.textContent = farmPlotNote(wanted, plot, schedule, index);
        });
    };

    const buildFarmButton = (elementId, className, onClick) => {
        const button = buildElement('button', className);
        button.type = 'button';
        button.id = elementId;
        button.addEventListener('click', onClick);
        return button;
    };

    // The farm modal's own tab strip, copied for the goals.
    const buildFarmGoalTabs = (body) => {
        const tabList = buildElement('ul', 'nav nav-tabs nav-fill');
        const panels = {};
        const links = {};
        const panelHolder = buildElement('div', 'pt-2');

        Object.keys(FarmMode).forEach((mode) => {
            const item = buildElement('li', 'nav-item');
            const link = buildElement('a', 'nav-link', FARM_MODE_LABELS[mode]);
            link.id = `helperFarmGoal-${mode}`;
            link.setAttribute('href', '#');
            // Not data-toggle: Bootstrap would hunt for a pane inside the farm
            // modal's own tab content, which these panels are not part of.
            link.addEventListener('click', (event) => {
                event?.preventDefault();
                farmMode = mode;
                refreshPanel();
            });
            item.appendChild(link);
            tabList.appendChild(item);
            links[mode] = link;

            const panel = buildElement('div');
            panel.id = `helperFarmPanel-${mode}`;
            panel.appendChild(buildElement('div', 'mb-2', FARM_GOAL_HINTS[mode]));
            panelHolder.appendChild(panel);
            panels[mode] = panel;
        });

        body.appendChild(tabList);
        body.appendChild(panelHolder);
        return { links, panels };
    };

    const buildFarmTabBody = () => {
        const body = buildElement('div', 'p-2');
        const { links, panels } = buildFarmGoalTabs(body);

        const singleBerry = buildFarmSelect(panels.single, 'helperFarmSingleBerry', 'Berry', (value) => {
            farmSingleBerry = Number(value);
        });

        const layoutSetup = buildFarmSelect(panels.layout, 'helperFarmSetup', 'Setup', (value) => {
            farmPreset = value;
            // The formations belong to the setup, so the old one is gone.
            farmLayoutFormation = null;
        });
        const layoutFormation = buildFarmSelect(panels.layout, 'helperFarmLayoutFormation', 'Formation', (value) => {
            farmLayoutFormation = value;
        });
        const layoutBerry = buildFarmSelect(panels.layout, 'helperFarmLayoutBerry', 'Berry', (value) => {
            farmTargetBerry = Number(value);
        });

        const sweet = buildFarmSelect(panels.alcremie, 'helperFarmSweet', 'Sweet', (value) => {
            alcremieSweet = Number(value);
        });
        const spinsInput = buildNumberInput(alcremieSpinsWanted, 1);
        spinsInput.id = 'helperFarmSpins';
        spinsInput.addEventListener('change', () => {
            const parsed = parseInt(spinsInput.value, 10);
            alcremieSpinsWanted = Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_ALCREMIE_SPINS;
            spinsInput.value = String(alcremieSpinsWanted);
            refreshPanel();
        });
        buildFarmField(panels.alcremie, 'Spins per sweet', spinsInput);

        const mutationBerry = buildFarmSelect(panels.mutation, 'helperFarmMutationBerry', 'Berry', (value) => {
            farmMutationBerry = Number(value);
            // The formations belong to the berry, so the old one is gone.
            farmFormationLabel = null;
        });
        const mutationFormation = buildFarmSelect(panels.mutation, 'helperFarmMutationFormation', 'Formation', (value) => {
            farmFormationLabel = value;
        });
        const strayButton = buildFarmButton('helperFarmRemoveStray', 'btn', () => {
            isRemovingStrayBerries = !isRemovingStrayBerries;
            refreshPanel();
        });
        strayButton.title = 'Shovels a berry the formation does not put there; a ripe one is harvested instead';
        buildFarmField(panels.mutation, 'Other mutations', strayButton);
        const mulchButton = buildFarmButton('helperFarmMulch', 'btn', () => {
            isMulchingMutations = !isMulchingMutations;
            refreshPanel();
        });
        mulchButton.title = 'Surprise Mulch, or Amaze once that runs out, on each site while the formation is ripe';
        buildFarmField(panels.mutation, 'Mulch', mulchButton);

        const { table, cells } = buildFarmPreview();
        body.appendChild(table);

        const legend = buildElement('div', 'text-center');
        legend.id = 'helperFarmLegend';
        body.appendChild(legend);

        const buttonRow = buildRow();
        buttonRow.className += ' mt-2 flex-wrap justify-content-end';
        const replantButton = buildFarmButton('helperFarmReplant', 'btn', () => {
            isFarmReplanting = !isFarmReplanting;
            refreshPanel();
        });
        replantButton.title = 'Off: each plot is planted once, picked before it withers, and left empty';
        const catchButton = buildFarmButton('helperFarmCatch', 'btn', () => {
            isWandererCatching = !isWandererCatching;
            refreshPanel();
        });
        catchButton.title = 'Catches wandering Pokemon with your own Poke Ball filters, running or not';
        const plantButton = buildFarmButton('helperFarmPlant', 'btn btn-primary', plantFarmLayoutNow);
        plantButton.textContent = 'Plant now';
        plantButton.title = 'Applies the layout at once, shovelling berries it does not want';
        const toggleButton = buildFarmButton('helperFarmToggle', 'btn', toggleFarm);
        [replantButton, catchButton, plantButton, toggleButton].forEach((button) => buttonRow.appendChild(button));
        body.appendChild(buttonRow);

        const status = buildElement('div', 'text-right');
        status.id = 'helperFarmStatus';
        body.appendChild(status);

        farmControlElements = {
            links, panels, singleBerry, layoutSetup, layoutFormation, layoutBerry, sweet, spinsInput, mutationBerry, mutationFormation, strayButton, mulchButton,
            previewCells: cells, legend, toggleButton, plantButton, replantButton, catchButton, status,
        };
        return body;
    };

    // The farm modal's own tab strip, with the Farm Points button pinned last.
    const insertFarmTab = () => {
        if (document.getElementById('helperFarmView')) {
            return true;
        }
        const tabList = document.querySelector('#farmModal .nav-tabs');
        const tabContent = document.querySelector('#farmModal .tab-content');
        if (!tabList || !tabContent) {
            return false;
        }

        const item = buildElement('li', 'nav-item');
        const link = buildElement('a', 'nav-link', 'Auto');
        link.setAttribute('data-toggle', 'tab');
        link.setAttribute('href', '#helperFarmView');
        item.appendChild(link);
        tabList.insertBefore(item, tabList.children[tabList.children.length - 1]);

        const pane = buildElement('div', 'tab-pane fade');
        pane.id = 'helperFarmView';
        pane.appendChild(buildFarmTabBody());
        tabContent.appendChild(pane);

        // The panel refresh ran before this existed; without it, blank for 500ms.
        refreshFarmTab();
        return true;
    };

    // A saved choice the save can no longer offer falls back to the first one.
    const pickAvailable = (options, selected) => (options.some((option) => option.value === selected)
        ? selected
        : options[0]?.value ?? null);

    const fillOrEmpty = (select, options, selected) => fillSelect(select,
        options.length ? options : [{ value: '', label: 'Nothing available' }], selected ?? '');

    const refreshLayoutPanel = () => {
        const { layoutSetup, layoutFormation, layoutBerry } = farmControlElements;
        const setups = availableSetups().map((key) => ({ value: key, label: FARM_SETUPS[key].label }));
        farmPreset = pickAvailable(setups, farmPreset) ?? DEFAULT_FARM_PRESET;
        fillOrEmpty(layoutSetup.control, setups, farmPreset);

        // The berry comes first: for wanderers it decides which formations fit.
        const setup = FARM_SETUPS[farmPreset];
        if (setup?.choice) {
            const describe = farmPreset === 'infinite' ? (berryType) => ` — ${passiveAuraOf(berryType)}` : undefined;
            const berries = berryOptions(layoutChoiceBerries(farmPreset), describe);
            farmTargetBerry = pickAvailable(berries, farmTargetBerry);
            fillOrEmpty(layoutBerry.control, berries, farmTargetBerry);
            layoutBerry.label.textContent = setup.choice;
        }

        const formations = layoutFormations(farmPreset, farmTargetBerry)
            .map((formation) => ({ value: formation[0], label: formation[0] }));
        farmLayoutFormation = pickAvailable(formations, farmLayoutFormation);
        fillOrEmpty(layoutFormation.control, formations, farmLayoutFormation);

        const formation = selectedLayoutFormation(selectedFarmChoice());
        setShown(layoutBerry.row, !!(setup?.choice && formation && formationNeedsTarget(formation)));
    };

    // Each goal's panel holds only its own controls; only the active one shows.
    const refreshFarmControls = () => {
        const { links, panels, singleBerry, sweet, spinsInput, mutationBerry, mutationFormation } = farmControlElements;
        Object.keys(panels).forEach((mode) => {
            setShown(panels[mode], mode === farmMode);
            links[mode].classList.toggle('active', mode === farmMode);
        });

        if (farmMode === FarmMode.single) {
            const berries = berryOptions(unlockedBerries());
            farmSingleBerry = pickAvailable(berries, farmSingleBerry);
            fillOrEmpty(singleBerry.control, berries, farmSingleBerry);
        } else if (farmMode === FarmMode.layout) {
            refreshLayoutPanel();
        } else if (farmMode === FarmMode.alcremie) {
            const sweets = [{ value: ALL_SWEETS, label: 'Every sweet' }]
                .concat(alcremieSweets().map((sweetType) => ({ value: sweetType, label: sweetName(sweetType) })));
            alcremieSweet = pickAvailable(sweets, alcremieSweet) ?? ALL_SWEETS;
            fillOrEmpty(sweet.control, sweets, alcremieSweet);
            spinsInput.value = String(alcremieSpinsWanted);
        } else if (farmMode === FarmMode.mutation) {
            const options = mutationOptions();
            const chosen = selectedMutationOption(selectedFarmChoice(), options);
            farmMutationBerry = chosen?.berryType ?? null;
            farmFormationLabel = chosen?.formationLabel ?? null;
            const berries = berryOptions([...new Set(options.map((option) => option.berryType))]);
            fillOrEmpty(mutationBerry.control, berries, farmMutationBerry);
            const formations = options
                .filter((option) => option.berryType === farmMutationBerry)
                .map((option) => ({ value: option.formationLabel, label: option.label }));
            fillOrEmpty(mutationFormation.control, formations, farmFormationLabel);
        }
    };

    function refreshFarmTab() {
        if (!farmControlElements || !App.game?.farming) {
            return;
        }
        const { legend, toggleButton, plantButton, replantButton, catchButton, strayButton, mulchButton, status } = farmControlElements;
        refreshFarmControls();

        // While running the grid shows the run, whichever tab is open: the tabs
        // only choose what the next Start plants.
        const choice = farmRun ?? selectedFarmChoice();
        const built = isFarmRunning ? { layout: farmLayout, sites: farmLayoutSites } : buildFarmLayout(choice);
        refreshFarmPreview(built.layout, built.sites);

        const shortfall = built.layout ? farmCoreShortfall(built.layout) : [];
        const enigma = choice.mode === FarmMode.mutation ? selectedMutationOption(choice)?.enigma : null;
        legend.textContent = !built.layout
            ? 'No layout for this choice yet'
            : enigma
                ? `Each shaded plot needs ${enigma.map((berry, side) => `${berryName(berry)} to its ${ENIGMA_SIDES[side].name}`).join(', ')}`
                : `${built.layout.filter(Boolean).length} of 25 plots planted`
                    + (built.sites ? ', shaded plots are where the berry can appear' : '');

        setButtonState(toggleButton, isFarmRunning, isFarmRunning ? 'Stop' : 'Start');
        setButtonState(replantButton, isFarmReplanting, `Replant: ${isFarmReplanting ? 'ON' : 'OFF'}`);
        setButtonState(catchButton, isWandererCatching, `Catch wanderers: ${isWandererCatching ? 'ON' : 'OFF'}`);
        setButtonState(strayButton, isRemovingStrayBerries, `Remove: ${isRemovingStrayBerries ? 'ON' : 'OFF'}`);
        setButtonState(mulchButton, isMulchingMutations, `Surprise Mulch: ${isMulchingMutations ? 'ON' : 'OFF'}`);
        // Nothing to start, so the buttons say why rather than refusing on press.
        const isBlocked = !isFarmRunning && (!built.layout || shortfall.length > 0);
        [toggleButton, plantButton].forEach((button) => {
            button.disabled = isBlocked;
            button.classList.toggle('disabled', isBlocked);
        });

        if (isFarmRunning) {
            const selected = buildFarmLayout(resolveFarmChoice(selectedFarmChoice())).layout;
            const isOther = JSON.stringify(selected) !== JSON.stringify(farmLayout);
            status.textContent = farmStatusText + (isOther ? ' — Stop, then Start, to plant the setup picked here' : '');
        } else if (!built.layout) {
            status.textContent = 'Nothing to plant';
        } else if (shortfall.length) {
            status.textContent = `Short of the setup's own berries: ${farmShortfallText(shortfall)}`;
        } else {
            status.textContent = farmModeStatus(choice);
        }
    }
