// Runs the real userscript against a minimal DOM shim and reports the UI it
// actually builds: the helper panel, and the hatchery button in the breeding
// modal. Catches blank/unlabelled controls, which a syntax check cannot.

const fs = require('fs');
const vm = require('vm');

const SCRIPT_PATH = process.argv[2];

// --- minimal DOM ---------------------------------------------------------
class ShimElement {
    constructor(tagName) {
        this.tagName = tagName.toUpperCase();
        this.id = '';
        this._classes = [];
        // setProperty keeps the priority, which is what beats a d-flex class.
        this.style = {
            priorities: {},
            setProperty(name, value, priority) { this[name] = value; this.priorities[name] = priority || ''; },
            removeProperty(name) { this[name] = ''; delete this.priorities[name]; },
        };
        this._text = '';
        this.children = [];
        this.parentNode = null;
        this.attributes = {};
        this.listeners = {};
        this.disabled = false;
        this.checked = false;
    }
    get className() { return this._classes.join(' '); }
    set className(value) { this._classes = String(value).split(/\s+/).filter(Boolean); }
    get classList() {
        const self = this;
        return {
            add: (...names) => names.forEach((name) => { if (!self._classes.includes(name)) self._classes.push(name); }),
            remove: (...names) => { self._classes = self._classes.filter((name) => !names.includes(name)); },
            contains: (name) => self._classes.includes(name),
            toggle: (name, wanted) => {
                const shouldHave = wanted ?? !self._classes.includes(name);
                self._classes = self._classes.filter((existing) => existing !== name);
                if (shouldHave) self._classes.push(name);
                return shouldHave;
            },
        };
    }
    get textContent() {
        if (this.children.length) return this.children.map((child) => child.textContent).join('');
        return this._text;
    }
    set textContent(value) { this._text = String(value); this.children = []; }
    // Both of these move an already-placed node, like the real DOM does. Without
    // the detach, re-inserting a node leaves a duplicate behind.
    detach(child) {
        if (child.parentNode) {
            child.parentNode.children = child.parentNode.children.filter((existing) => existing !== child);
        }
    }
    appendChild(child) { this.detach(child); child.parentNode = this; this.children.push(child); return child; }
    insertBefore(child, reference) {
        // The DOM spec special-cases inserting a node before itself: the
        // reference becomes its nextSibling, leaving the node where it is.
        if (child === reference) return child;
        this.detach(child);
        child.parentNode = this;
        const index = reference ? this.children.indexOf(reference) : -1;
        if (index === -1) this.children.push(child); else this.children.splice(index, 0, child);
        return child;
    }
    get nextSibling() {
        if (!this.parentNode) return null;
        return this.parentNode.children[this.parentNode.children.indexOf(this) + 1] ?? null;
    }
    get firstChild() { return this.children[0] ?? null; }
    remove() { this.detach(this); this.parentNode = null; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    removeAttribute(name) { delete this.attributes[name]; if (name === 'src') this.src = undefined; }
    addEventListener(type, handler) { (this.listeners[type] ??= []).push(handler); }
    matches(selector) { return selector.includes('input') && this.tagName === 'INPUT'; }
    // Leaving a field fires its change listeners, as a browser does.
    blur() { (this.listeners.change || []).forEach((handler) => handler()); }
}

const allElements = [];
const keydownHandlers = [];
const makeElement = (tagName) => { const element = new ShimElement(tagName); allElements.push(element); return element; };

// Selectors that pick one specific fixture; filled in once it is built.
const selectorTargets = {};

const document = {
    createElement: makeElement,
    getElementById: (id) => allElements.find((element) => element.id === id) ?? null,
    querySelector: (selector) => {
        if (selectorTargets[selector]) return selectorTargets[selector];
        const byClass = {
            '#breedingModal .hatchery-warnings': 'hatchery-warnings',
            '#dungeonGuidesModal .nav-tabs': 'nav-tabs',
            '#dungeonGuidesModal .tab-content': 'tab-content',
            '#safariModal .modalClose': 'modalClose',
        }[selector];
        if (byClass) return allElements.find((element) => element.classList.contains(byClass)) ?? null;
        if (selector === '#treasures button[data-bind*="quickSellEnabled"]') {
            return allElements.find((element) => element.tagName === 'BUTTON'
                && (element.getAttribute('data-bind') || '').includes('quickSellEnabled')) ?? null;
        }
        return null;
    },
    addEventListener: (type, handler) => { if (type === 'keydown') keydownHandlers.push(handler); },
    documentElement: makeElement('html'),
};

// --- game shim -----------------------------------------------------------
const makeObservable = (initial) => {
    let value = initial;
    const subscribers = [];
    const observable = (...args) => {
        if (!args.length) return value;
        value = args[0];
        subscribers.forEach((subscriber) => subscriber(value));
        return value;
    };
    observable.subscribe = (subscriber) => { subscribers.push(subscriber); return { dispose() {} }; };
    return observable;
};

const GameConstants = {
    AlcremieSweet: ['Strawberry Sweet', 'Love Sweet', 'Berry Sweet', 'Clover Sweet', 'Flower Sweet', 'Star Sweet', 'Ribbon Sweet'],
    // Mirrors GameConstants.formatTimeShortWords, which takes milliseconds.
    formatTimeShortWords: (input) => {
        if (!input) return 'now';
        const time = Math.abs(input);
        if (time > 86400000) return Math.ceil(time / 86400000) + ' days';
        if (time > 3600000) return Math.ceil(time / 3600000) + ' hours';
        return Math.ceil(time / 60000) + ' mins';
    },
    DungeonTileType: { empty: 0, entrance: 1, enemy: 2, chest: 3, boss: 4, ladder: 5 },
    GameState: { loading: -1, idle: 0, paused: 1, fighting: 2, gym: 3, dungeon: 4, safari: 5, town: 6, shop: 7, battleFrontier: 8, temporaryBattle: 9 },
    DungeonInteractionSource: { Click: 0, Keybind: 1, HeldKeybind: 2, DungeonGuide: 3 },
    SafariTile: { ground: 0, waterC: 5, grass: 10, treeTopC: 30 },
    SAFARI_LEGAL_WALK_BLOCKS: [0, 5, 10],
    SAFARI_WATER_BLOCKS: [5],
    Pokerus: { Uninfected: 0, Infected: 1, Contagious: 2, Resistant: 3 },
};
const SafariEnvironments = { Grass: 0, Water: 1 };

const breeding = {
    eggList: [],
    eggSlots: 4,
    hatcheryHelpers: { hired: () => [] },
    usableQueueSlots: () => 40,
    queueList: () => [],
    addPokemonToHatchery: () => true,
    progressEggs: () => {},
    hatchPokemonEgg: () => {},
};

// Optional third argument seeds the saved column order, so the restore path can
// be exercised: node panel-render.test.js <script> "a|helperPanel|b"
const savedModuleOrder = {
    'modules.middle-top-sort-column': process.argv[3] || '',
    'modules.middle-bottom-sort-column': process.argv[5] || '',
};

// Faithful copy of the reorder loop in Sortable.ts, which is what strands the
// panel at the end of the column when it runs after insertion.
const gameSortModules = () => {
    const column = document.getElementById('middle-top-sort-column');
    const order = String(savedModuleOrder['modules.middle-top-sort-column'] || '').split('|').filter(Boolean);
    let previousId;
    order.forEach((id) => {
        const child = document.getElementById(id);
        if (!child) return;
        if (!previousId) {
            column.insertBefore(child, column.firstChild);
        } else {
            const previousChild = document.getElementById(previousId);
            previousChild.parentNode.insertBefore(child, previousChild.nextSibling);
        }
        previousId = id;
    });
};
// underground stock: two diamond items (one locked), one gem item, one unsellable
const undergroundStock = {
    'Old Amber': () => 12,
    'Helix Fossil': () => 5,
    'Blue Shard': () => 40,
    'Rare Bone': () => 7,
};
const undergroundSales = [];
const notifications = [];
const DIAMOND_BONUS = 1.5;   // Wallet.addAmount applies a multiplier to diamonds
const wallet = { currencies: [] };
const gems = { gemWallet: [] };
const undergroundItems = [
    { itemName: 'Old Amber', valueType: 0, value: 5, sellLocked: () => false },
    { itemName: 'Helix Fossil', valueType: 0, value: 3, sellLocked: () => true },
    { itemName: 'Blue Shard', valueType: 1, value: 1, sellLocked: () => false },
    { itemName: 'Rare Bone', valueType: 3, value: 1, sellLocked: () => false },
];

// safari fixture: 5x5, a grass band across the middle, grass bottom-left
const safariGrid = [
    [0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0],
    [0, 10, 10, 10, 0],
    [0, 0, 0, 0, 0],
    [10, 0, 0, 0, 0],
];
const safariActions = [];
// move/stop follow Safari.move, setNextDirection and stop closely enough to
// show whether a held direction and its turns come out right.
const Safari = {
    grid: safariGrid,
    accessibleTiles: safariGrid.map((row) => row.map(() => true)),
    pokemonGrid: makeObservable([]),
    itemGrid: makeObservable([]),
    playerXY: { x: 2, y: 4 },
    isMoving: false,
    walking: false,
    queue: [],
    inProgress: makeObservable(true),
    inBattle: makeObservable(false),
    balls: makeObservable(30),
    safariLevel: makeObservable(20),
    activeRegion: makeObservable(0),
    move(direction) {
        if (!this.walking && !this.isMoving) {
            this.queue = [direction];
            this.walking = true;
        } else if (this.queue[0] !== direction) {
            if (this.queue.length === 1) this.queue.unshift(direction); else this.queue[0] = direction;
            this.walking = true;
        }
    },
    stop(direction) {
        this.queue = this.queue.filter((queued) => queued !== direction);
        if (!this.queue.length) this.walking = false;
    },
    canPay: () => safariCanPay,
    payEntranceFee() { safariFeesPaid++; this.inProgress(true); },
    openModal: () => { safariModalOpens++; },
};
let safariFeesPaid = 0;
let safariModalOpens = 0;
let safariCanPay = true;
let doneSoundsPlayed = 0;
// modalState tracks show/hide/hidden; _isTransitioning is Bootstrap's own flag.
let safariModalState = 'show';
let safariModalTransitioning = false;
const DisplayObservables = { modalState: { get safariModal() { return safariModalState; } } };
// Bootstrap tooltips land here, keyed by element, so tests can read them.
const tooltips = new Map();
const jQueryShim = (target) => ({
    on: () => {},
    tooltip: (config) => { tooltips.set(target, config); },
    data: () => ({ _isShown: safariModalState === 'show', _isTransitioning: safariModalTransitioning }),
});
const berryStock = { Razz: 5, Nanab: 5 };
const BaitList = {
    Bait: { name: 'Bait', amount: () => 'inf' },
    Razz: { name: 'Razz', amount: () => berryStock.Razz },
    Nanab: { name: 'Nanab', amount: () => berryStock.Nanab },
};
const SafariBattle = {
    busy: makeObservable(false),
    enemy: null,
    selectedBait: makeObservable(BaitList.Bait),
    throwBall: () => safariActions.push('ball'),
    throwRock: () => safariActions.push('rock'),
    throwBait: () => safariActions.push('bait:' + SafariBattle.selectedBait().name),
    run: () => safariActions.push('run'),
};
// Safari list and party for Contagious focus: Region 0 only, filled by the tests.
const safariEncounterList = makeObservable([]);
const SafariPokemonList = { list: { 0: safariEncounterList } };
const partyByName = new Map();
const party = {
    caughtPokemon: [],
    getPokemonByName: (name) => partyByName.get(name),
    alreadyCaughtPokemon: (id) => [...partyByName.values()].some((pokemon) => pokemon.id === id),
};
let magicBallBonus = 0;

// Saved preferences from an earlier session, two of them invalid on purpose.
const PREFERENCES_KEY = 'pokeclicker-helper.preferences';
const storage = new Map([[PREFERENCES_KEY, JSON.stringify({
    isFrontierRestartRunning: true,
    dungeonRunsRequested: 3,
    chestSettings: { mythic: { isEnabled: false, priority: 2 }, epic: { isEnabled: true, priority: -4 } },
    crawlerMode: 'nonsense',
    safariRunsRequested: -2,
})]]);

// mine fixture: 5x3 of one-layer tiles, a two-tile reward at (1,1)-(2,1)
const makeMineTile = (layerDepth, reward) => ({
    layerDepth,
    reward,
    survey: -1,
    surveyRewardID: -1,
});
const makeReward = (rewardID) => ({ rewardID, undergroundItemID: 0, rewarded: false });
const miningActions = [];
let mineDischarges = 0;
let mineCanDischarge = false;
const toolDurability = { 0: 1, 1: 1, 2: 1, 3: 1 };
const mine = {
    width: 5,
    height: 3,
    grid: [],
    completed: false,
    timeUntilDiscovery: 0,
    itemsBuried: 1,
    itemsFound: 0,
};
const resetMine = () => {
    const reward = makeReward(0);
    mine.grid = Array.from({ length: 15 }, () => makeMineTile(1, undefined));
    mine.grid[6] = makeMineTile(1, reward);
    mine.grid[7] = makeMineTile(1, reward);
};
resetMine();
const undergroundTools = {
    selectedToolType: 0,
    getTool: (toolType) => ({ canUseTool: () => toolDurability[toolType] > 0 }),
    useTool: (toolType, x, y) => miningActions.push(['chisel', 'hammer', 'bomb', 'survey'][toolType] + ' ' + x + ',' + y),
};
const underground = {
    canAccess: () => true,
    mine,
    tools: undergroundTools,
    battery: { canDischarge: () => mineCanDischarge, discharge: () => { mineDischarges++; } },
};

// --- farming shim ---------------------------------------------------------
// The game's BerryType enum in full, in order: the wiki setups are keyed by
// these ids, so a trimmed list would plant the wrong berries.
const BERRY_NAMES = [
    'Cheri', 'Chesto', 'Pecha', 'Rawst', 'Aspear', 'Leppa', 'Oran', 'Sitrus',
    'Persim', 'Razz', 'Bluk', 'Nanab', 'Wepear', 'Pinap', 'Figy', 'Wiki', 'Mago', 'Aguav', 'Iapapa', 'Lum',
    'Pomeg', 'Kelpsy', 'Qualot', 'Hondew', 'Grepa', 'Tamato', 'Cornn', 'Magost', 'Rabuta', 'Nomel',
    'Spelon', 'Pamtre', 'Watmel', 'Durin', 'Belue', 'Pinkan',
    'Occa', 'Passho', 'Wacan', 'Rindo', 'Yache', 'Chople', 'Kebia', 'Shuca', 'Coba', 'Payapa', 'Tanga',
    'Charti', 'Kasib', 'Haban', 'Colbur', 'Babiri', 'Chilan', 'Roseli', 'Snover',
    'Micle', 'Custap', 'Jaboca', 'Rowap', 'Kee', 'Maranga', 'Liechi', 'Ganlon', 'Salac', 'Petaya',
    'Apicot', 'Lansat', 'Starf', 'Enigma', 'Hopo',
];
const BerryType = {};
BERRY_NAMES.forEach((name, index) => { BerryType[name] = index; BerryType[index] = name; });

// [seconds to ripe, berries per harvest, farm points per harvest] for all 70, as
// BerryList has them, so the helper's rankings and its planting schedule come
// out the way they would in the game.
const BERRY_STATS = {
    Cheri: [30, 2, 5], Chesto: [40, 3, 6], Pecha: [60, 4, 7], Rawst: [80, 5, 8],
    Aspear: [120, 6, 9], Leppa: [240, 7, 10], Oran: [300, 8, 20], Sitrus: [600, 9, 30],
    Persim: [90, 5, 10], Razz: [250, 7, 15], Bluk: [330, 9, 20], Nanab: [250, 11, 25],
    Wepear: [400, 12, 30], Pinap: [240, 13, 35], Figy: [350, 14, 40], Wiki: [360, 15, 45],
    Mago: [370, 16, 50], Aguav: [350, 17, 55], Iapapa: [380, 18, 60], Lum: [3600, 1, 540],
    Pomeg: [5400, 20, 500], Kelpsy: [6000, 21, 525], Qualot: [4800, 22, 550],
    Hondew: [10800, 23, 2000], Grepa: [7200, 24, 600], Tamato: [8640, 25, 625],
    Cornn: [9000, 26, 700], Magost: [14400, 27, 750], Rabuta: [12240, 28, 800],
    Nomel: [15120, 29, 850], Spelon: [15480, 30, 900], Pamtre: [18000, 31, 950],
    Watmel: [16560, 32, 1000], Durin: [21600, 33, 1050], Belue: [19800, 20, 1100],
    Pinkan: [14400, 3, 2500], Occa: [21960, 21, 1200], Passho: [21600, 22, 1300],
    Wacan: [1800, 2, 250], Rindo: [28800, 24, 1400], Yache: [43200, 25, 1500],
    Chople: [36000, 26, 1600], Kebia: [600, 1, 50], Shuca: [39600, 28, 1700],
    Coba: [19800, 29, 1800], Payapa: [34200, 30, 1900], Tanga: [3600, 3, 500],
    Charti: [37800, 32, 2000], Kasib: [300, 1, 25], Haban: [86400, 34, 4000],
    Colbur: [27000, 35, 2300], Babiri: [64800, 36, 2400], Chilan: [7200, 10, 500],
    Roseli: [25200, 38, 2500], Snover: [14400, 5, 1250], Micle: [31680, 1, 2600],
    Custap: [27360, 1, 2700], Jaboca: [15000, 1, 2800], Rowap: [21240, 1, 2900],
    Kee: [36360, 1, 3000], Maranga: [40320, 1, 8000], Liechi: [172800, 0.5, 10000],
    Ganlon: [172800, 0.5, 10000], Salac: [172800, 0.5, 10000], Petaya: [86400, 0.5, 15000],
    Apicot: [86400, 0.5, 15000], Lansat: [86400, 0.5, 15000], Starf: [86400, 0.5, 15000],
    Enigma: [86400, 0.5, 15000], Hopo: [86400, 1, 15000],
};
const AuraType = {};
['Growth', 'Replant', 'Mutation', 'Harvest', 'Egg', 'Attract', 'Shiny', 'Death', 'Boost', 'Roaming', 'Ev', 'Decay', 'Xp', 'Pickup']
    .forEach((name, index) => { AuraType[name] = index; AuraType[index] = name; });

// The auras BerryList gives these berries, by stage from Taller to Berry.
const BERRY_AURAS = {
    Lum: ['Boost', [1.01, 1.02, 1.03]], Passho: ['Harvest', [1.1, 1.2, 1.3]], Wacan: ['Growth', [1.1, 1.2, 1.3]],
    Rindo: ['Pickup', [1.005, 1.01, 1.015]], Chople: ['Egg', [1.01, 1.02, 1.03]], Roseli: ['Attract', [1.02, 1.04, 1.07]],
    Chilan: ['Egg', [0.99, 0.98, 0.97]], Micle: ['Attract', [0.99, 0.97, 0.95]], Custap: ['Xp', [1.005, 1.01, 1.015]],
    Jaboca: ['Roaming', [1.01, 1.02, 1.03]], Rowap: ['Ev', [1.005, 1.01, 1.015]], Starf: ['Shiny', [1.005, 1.01, 1.015]],
    Haban: ['Decay', [0.8, 0.6, 0.5]],
};
const BerryList = BERRY_NAMES.map((name) => {
    const [ripe, harvestAmount, farmValue] = BERRY_STATS[name];
    const aura = BERRY_AURAS[name]
        ? { auraType: AuraType[BERRY_AURAS[name][0]], getAuraValue: (stage) => (stage < 2 ? 1 : BERRY_AURAS[name][1][stage - 2]) }
        : undefined;
    return { growthTime: [ripe / 4, ripe / 2, (ripe * 3) / 4, ripe, ripe * 2], harvestAmount, farmValue, aura };
});

const PlotStage = { Seed: 0, Sprout: 1, Taller: 2, Bloom: 3, Berry: 4 };
const MulchType = { None: -1, Boost_Mulch: 0, Rich_Mulch: 1, Surprise_Mulch: 2, Amaze_Mulch: 3, Freeze_Mulch: 4, Gooey_Mulch: 5 };
const MULCH_NAMES = ['Boost', 'Rich', 'Surprise', 'Amaze', 'Freeze', 'Gooey'];
const FARM_WIDTH = 5;
const Plot = {};

const farmActions = [];
const makeFarmPlot = () => ({
    isUnlocked: true,
    isSafeLocked: false,
    berry: -1,
    mulch: -1,
    wanderer: null,
    _stage: PlotStage.Seed,
    // Seconds until a ripe berry withers, as calcTimeLeft(true) reports it.
    _witherIn: 9999,
    isEmpty() { return this.berry === -1; },
    stage() { return this._stage; },
    getGrowthMultiplier: () => 1,
    calcTimeLeft() { return this._stage === PlotStage.Berry ? this._witherIn : BerryList[this.berry].growthTime[3]; },
    canCatchWanderer() { return !!this.wanderer; },
});
const farming = {
    canAccess: () => true,
    plotList: Array.from({ length: 25 }, makeFarmPlot),
    berryInventory: BERRY_NAMES.map(() => makeObservable(1000)),
    unlockedBerries: BERRY_NAMES.map(() => makeObservable(true)),
    mulchList: MULCH_NAMES.map(() => makeObservable(100)),
    getGrowthMultiplier: () => 1,
    hasBerry: (berry) => farming.berryInventory[berry]() > 0,
    plant: (index, berry) => {
        const plot = farming.plotList[index];
        if (!plot.isEmpty() || !farming.hasBerry(berry)) return;
        plot.berry = berry;
        plot._stage = PlotStage.Seed;
        farmActions.push('plant ' + index + ' ' + BerryType[berry]);
    },
    harvest: (index) => {
        const plot = farming.plotList[index];
        if (plot.isEmpty() || plot.stage() !== PlotStage.Berry) return;
        farmActions.push('harvest ' + index + ' ' + BerryType[plot.berry]);
        plot.berry = -1;
        plot._stage = PlotStage.Seed;
        plot._witherIn = 9999;
    },
    // As Farming.shovel has it: a ripe berry is harvested, anything else costs a shovel.
    shovelAmt: makeObservable(10),
    shovel: (index) => {
        const plot = farming.plotList[index];
        if (plot.isEmpty()) return;
        if (plot.stage() === PlotStage.Berry) {
            farming.harvest(index);
            return;
        }
        if (farming.shovelAmt() <= 0) return;
        farming.shovelAmt(farming.shovelAmt() - 1);
        farmActions.push('shovel ' + index + ' ' + BerryType[plot.berry]);
        plot.berry = -1;
        plot._stage = PlotStage.Seed;
    },
    // As canMulch has it: a plot takes more of the mulch it has, never another.
    addMulch: (index, mulch, amount) => {
        const plot = farming.plotList[index];
        if (plot.mulch !== MulchType.None && plot.mulch !== mulch) return;
        if (farming.mulchList[mulch]() <= 0) return;
        farming.mulchList[mulch](farming.mulchList[mulch]() - amount);
        plot.mulch = mulch;
        farmActions.push('mulch ' + index + ' ' + MULCH_NAMES[mulch] + ' x' + amount);
    },
    handleWanderer: (plot) => {
        farmActions.push('catch ' + farming.plotList.indexOf(plot) + ' ' + plot.wanderer);
        plot.wanderer = null;
    },
    // What the Mutation goal reads: which berry, and whether the game allows it now.
    mutations: [
        { mutatedBerry: BerryType.Chople, unlocked: true },
        { mutatedBerry: BerryType.Kee, unlocked: true },
        { mutatedBerry: BerryType.Coba, unlocked: true },
        { mutatedBerry: BerryType.Enigma, unlocked: true },
    ],
};
const resetFarm = () => {
    farmActions.length = 0;
    farming.plotList.forEach((plot) => {
        Object.assign(plot, { berry: -1, _stage: PlotStage.Seed, isSafeLocked: false, mulch: -1, wanderer: null, _witherIn: 9999 });
    });
};

// What getReqs answers, north, west, east, south; per player in the game.
let enigmaReqs = [BerryType.Pomeg, BerryType.Kelpsy, BerryType.Qualot, BerryType.Hondew];
const EnigmaMutation = { getReqs: () => enigmaReqs.slice() };

// Every sweet the Battle Cafe sells, in AlcremieSweet order, priced as getPrice prices them.
const SWEET_PRICES = [
    [['Cheri', 500], ['Leppa', 500], ['Razz', 50]],
    [['Haban', 200], ['Roseli', 700], ['Lansat', 5]],
    [['Passho', 1000], ['Yache', 75], ['Coba', 150]],
    [['Wepear', 1000], ['Aguav', 2000], ['Lum', 10]],
    [['Figy', 15000], ['Iapapa', 20000], ['Liechi', 3]],
    [['Pinap', 2000], ['Grepa', 100], ['Nomel', 50]],
    [['Bluk', 3000], ['Pamtre', 50], ['Payapa', 100]],
];
const ALCREMIE_SWEETS = ['Strawberry Sweet', 'Love Sweet', 'Berry Sweet', 'Clover Sweet', 'Flower Sweet', 'Star Sweet', 'Ribbon Sweet'];
const BattleCafeController = {
    evolutions: Object.fromEntries(SWEET_PRICES.map((_, sweet) => [sweet, {}])),
    getPrice: (sweet) => SWEET_PRICES[sweet].map(([name, amount]) => ({ berry: BerryType[name], amount })),
};

const timers = [];
const refreshHandlers = [];
const safariHandlers = [];
const miningHandlers = [];
const farmHandlers = [];
const autoFillHandlers = [];
const context = {
    document,
    console,
    localStorage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)) },
    setInterval: (fn, ms) => { timers.push(ms); if (ms === 500) refreshHandlers.push(fn); if (ms === 2000) autoFillHandlers.push(fn); if (ms === 60) safariHandlers.push(fn); if (ms === 50) miningHandlers.push(fn); if (ms === 1000) farmHandlers.push(fn); return timers.length; },
    setTimeout: (fn, ms) => { timers.push('timeout:' + ms); return timers.length; },
    GameConstants: Object.assign({ Currency: { money: 0, questPoint: 1, dungeonToken: 2, diamond: 3 } }, GameConstants),
    DungeonRunner: {
        dungeonFinished: makeObservable(false),
        defeatedBoss: makeObservable(null),
        fighting: makeObservable(false),
        dungeonLeave: () => {},
        canStartDungeon: () => true,
        initializeDungeon: () => {},
        handleInteraction: () => {},
        map: null,
    },
    DungeonBattle: { catching: makeObservable(false), clickAttack: () => {} },
    Battle: { clickAttack: () => {} },
    GymBattle: { clickAttack: () => {} },
    TemporaryBattleBattle: { clickAttack: () => {} },
    BattleFrontierRunner: { battleLost: () => {}, start: () => {}, started: makeObservable(false) },
    PartyController: { compareBy: () => () => 0 },
    Notifier: { notify: (options) => { notifications.push(options.message); console.log('  [notify] ' + options.message); } },
    NotificationConstants: {
        NotificationOption: { info: 0 },
        NotificationSound: { General: { dungeon_guide_complete: { play: () => { doneSoundsPlayed++; } } } },
    },
    Settings: { getSetting: (name) => ({ observableValue: () => savedModuleOrder[name] ?? '' }) },
    App: {
        game: {
            gameState: GameConstants.GameState.town,
            breeding,
            party,
            wallet,
            gems,
            underground,
            farming,
            challenges: { list: { regionalAttackDebuff: { active: () => false } } },
        },
    },
    Point: function Point(x, y, floor) { this.x = x; this.y = y; this.floor = floor; },
    player: {
        region: 0,
        town: { dungeon: { name: 'Viridian Forest' } },
        itemList: undergroundStock,
    },
    UndergroundItemValueType: { Diamond: 0, Gem: 1, Shard: 2, Fossil: 3 },
    UndergroundItems: { getUnlockedItems: () => undergroundItems },
    UndergroundController: {
        // mirrors gainProfit: diamonds get the wallet bonus, gems are flat
        sellMineItem: (item, amount) => {
            if (item.sellLocked()) { undergroundSales.push('REFUSED ' + item.itemName); return; }
            undergroundSales.push(item.itemName + ' x' + amount);
            undergroundStock[item.itemName] = () => 0;
            if (item.valueType === 0) {
                const base = Math.floor(item.value * amount);
                const banked = Math.floor(base * DIAMOND_BONUS);
                wallet.currencies[3](wallet.currencies[3]() + banked);
            } else if (item.valueType === 1) {
                gems.gemWallet[0](gems.gemWallet[0]() + Math.floor(100 * amount));
            }
        },
    },
    SortModules: gameSortModules,
    Safari,
    SafariBattle,
    SafariPokemonList,
    SafariEnvironments,
    BaitList,
    OakItemType: { Magic_Ball: 0 },
    BerryType,
    BerryList,
    PlotStage,
    Plot,
    BattleCafeController,
    AuraType,
    MulchType,
    EnigmaMutation,
    FarmController: { getBerryImage: (index) => 'assets/images/items/berry/' + BerryType[index] + '.png' },
    UndergroundToolType: { Chisel: 0, Hammer: 1, Bomb: 2, Survey: 3 },
    DisplayObservables,
    $: jQueryShim,
    window: {},
};

// breeding modal warning row the hatchery button attaches to
const warningsRow = makeElement('div');
warningsRow.className = 'float-left';
const eggSlotWarning = makeElement('button');
eggSlotWarning.className = 'btn btn-warning hatchery-warnings';
eggSlotWarning.textContent = "You don't have any free egg slots.";
warningsRow.appendChild(eggSlotWarning);

// dungeon guides modal: existing tab strip and pane container
const guidesTabList = makeElement('ul');
guidesTabList.className = 'nav nav-tabs nav-fill';
['Hire', 'Help'].forEach((name) => {
    const item = makeElement('li');
    item.className = 'nav-item';
    const link = makeElement('a');
    link.className = 'nav-link';
    link.textContent = name;
    item.appendChild(link);
    guidesTabList.appendChild(item);
});
const guidesTabContent = makeElement('div');
guidesTabContent.className = 'tab-content p-0';
['dungeonGuidesModalHireTab', 'dungeonGuidesModalHelpTab'].forEach((id) => {
    const pane = makeElement('div');
    pane.id = id;
    pane.className = 'tab-pane fade';
    guidesTabContent.appendChild(pane);
});

// safari modal header: the game's Leave button is the helper button's anchor
const safariHeader = makeElement('div');
safariHeader.className = 'modal-header';
const safariLeaveButton = makeElement('button');
safariLeaveButton.className = 'btn btn-danger modalClose';
safariLeaveButton.textContent = 'Leave';
safariHeader.appendChild(safariLeaveButton);
const safariModalContent = makeElement('div');
safariModalContent.className = 'modal-content';
safariModalContent.appendChild(safariHeader);
const safariModalBody = makeElement('div');
safariModalBody.className = 'modal-body p-0';
safariModalContent.appendChild(safariModalBody);

// underground treasures tab: the Quick-Sell Mode button and its form-group
const quickSellGroup = makeElement('div');
quickSellGroup.className = 'form-group col-12';
const quickSellButton = makeElement('button');
quickSellButton.className = 'btn btn-primary btn-block';
quickSellButton.setAttribute('data-bind', 'click: () => UndergroundTrading.quickSellEnabled(!UndergroundTrading.quickSellEnabled())');
quickSellButton.textContent = 'Enable Quick-Sell Mode';
quickSellGroup.appendChild(quickSellButton);
const treasuresTab = makeElement('div');
treasuresTab.id = 'treasures';
treasuresTab.appendChild(quickSellGroup);

// farm modal: the tab strip, with the Farm Points button the game pins last
const farmTabList = makeElement('ul');
farmTabList.className = 'nav nav-tabs nav-fill';
['Farm', 'Farm Hands', 'Berrydex', 'Help'].forEach((name) => {
    const item = makeElement('li');
    item.className = 'nav-item';
    const link = makeElement('a');
    link.className = 'nav-link';
    link.textContent = name;
    item.appendChild(link);
    farmTabList.appendChild(item);
});
const farmPointsButton = makeElement('btn');
farmPointsButton.className = 'btn btn-primary';
farmTabList.appendChild(farmPointsButton);
const farmTabContent = makeElement('div');
farmTabContent.className = 'modal-body tab-content p-0';
selectorTargets['#farmModal .nav-tabs'] = farmTabList;
selectorTargets['#farmModal .tab-content'] = farmTabContent;

// middle-top column the panel attaches to, in the game's own order
const topColumn = makeElement('div');
topColumn.id = 'middle-top-sort-column';
// the game misspells this id ("achivement"); keep it wrong so the shim matches
const achievementTracker = makeElement('div');
achievementTracker.id = 'achivementTrackerContainer';
achievementTracker.className = 'card sortable border-secondary mb-3';
const currencyContainer = makeElement('div');
currencyContainer.id = 'currencyContainer';
currencyContainer.className = 'card sortable border-secondary mb-3';
topColumn.appendChild(achievementTracker);
topColumn.appendChild(currencyContainer);

// middle-bottom column, present so a stale town-map anchor would be noticed
const bottomColumn = makeElement('div');
bottomColumn.id = 'middle-bottom-sort-column';
const townMap = makeElement('div');
townMap.id = 'townMap';
townMap.className = 'card sortable border-secondary mb-3';
bottomColumn.appendChild(townMap);

for (let index = 0; index < 7; index++) wallet.currencies.push(makeObservable(0));
for (let index = 0; index < 18; index++) gems.gemWallet.push(makeObservable(0));

vm.createContext(context);
vm.runInContext(fs.readFileSync(SCRIPT_PATH, 'utf8'), context);

const CHEST_RARITY_COUNT = 5;
let failures = 0;
const fail = (message) => { console.log('FAIL: ' + message); failures++; };
const rightClick = (element) => {
    let prevented = false;
    (element.listeners.contextmenu || []).forEach((handler) => handler({ preventDefault: () => { prevented = true; } }));
    return prevented;
};
const toggleState = (cell) => (cell.style.backgroundColor === 'gray' ? 'Off' : 'On');

// --- saved preferences: load ---------------------------------------------
{
    console.log('--- saved preferences (load) ---');
    const frontierRow = document.getElementById('helperFrontierToggle');
    const crawlerNumbers = [];
    const collect = (element) => { if (element.tagName === 'INPUT') crawlerNumbers.push(element); element.children.forEach(collect); };
    collect(document.getElementById('helperCrawlerPanel'));
    const checkboxes = crawlerNumbers.filter((input) => input.type === 'checkbox');
    const numbers = crawlerNumbers.filter((input) => input.type === 'number');
    const attempts = numbers[numbers.length - 1];
    const epicPriority = numbers[2];
    console.log('  frontier ' + toggleState(frontierRow) + ', attempts ' + attempts.value + ', mythic ' + checkboxes[4].checked
        + ', epic priority ' + epicPriority.value + ', safari runs ' + document.getElementById('helperSafariRuns').value);
    if (toggleState(frontierRow) !== 'On') fail('saved frontier restart not restored');
    if (attempts.value !== '3') fail('saved attempts not restored: ' + attempts.value);
    if (checkboxes[4].checked) fail('saved mythic switch-off not restored');
    if (epicPriority.value !== '1.5') fail('invalid saved priority was used: ' + epicPriority.value);
    if (document.getElementById('helperSafariRuns').value !== '1') fail('invalid saved safari runs was used');
    // Put the defaults back, so the checks below see a fresh install.
    rightClick(frontierRow);
    attempts.value = '1';
    (attempts.listeners.change || []).forEach((handler) => handler());
    checkboxes[4].checked = true;
    (checkboxes[4].listeners.change || []).forEach((handler) => handler());
    console.log('');
}

// --- panel ---------------------------------------------------------------
const panel = document.getElementById('helperPanel');
if (!panel) {
    fail('no #helperPanel inserted');
} else {
    const topOrder = topColumn.children.map((child) => child.id);
    console.log('top column    : ' + topOrder.join(' -> '));
    console.log('bottom column : ' + bottomColumn.children.map((child) => child.id).join(' -> '));

    // 4th argument states the expected steady-state order outright; deriving it
    // from the saved order cannot express where unsaved cards end up.
    const expectedOrder = process.argv[4] || 'achivementTrackerContainer,currencyContainer,helperPanel,helperCloudPanel';

    // Before SortModules only the helper cards can have moved - the game's own
    // cards are still in markup order - so the full order is only required once
    // that pass has run. With no saved order, the default must hold immediately.
    if (!savedModuleOrder['modules.middle-top-sort-column'] && topOrder.join(',') !== expectedOrder) {
        fail('default column order should be ' + expectedOrder + ' but got ' + topOrder.join(','));
    }

    // Save.load calls SortModules well after document-idle. Run it and require
    // the panel to survive where it belongs.
    if (typeof context.window.SortModules !== 'function') {
        fail('SortModules was not wrapped');
    } else {
        if (!savedModuleOrder['modules.middle-top-sort-column']) {
            savedModuleOrder['modules.middle-top-sort-column'] = 'achivementTrackerContainer|currencyContainer';
        }
        context.window.SortModules();
        const afterSort = topColumn.children.map((child) => child.id);
        console.log('after SortModules : ' + afterSort.join(' -> '));
        if (afterSort.join(',') !== expectedOrder) {
            fail('SortModules stranded the panel: expected ' + expectedOrder + ' but got ' + afterSort.join(','));
        }
    }
    if (bottomColumn.children.some((child) => child.id === 'helperPanel')) {
        fail('panel is still anchored to the town map');
    }
    console.log('');
    console.log('--- panel contents ---');
    const walk = (element, depth) => {
        const pad = '  '.repeat(depth);
        if (element.tagName === 'BUTTON') {
            console.log(pad + 'BUTTON "' + element.textContent + '"  [' + element.className + ']' + (element.disabled ? ' DISABLED' : ''));
        } else if (element.tagName === 'INPUT') {
            console.log(pad + 'INPUT type=' + element.type + ' value=' + element.value + (element.disabled ? ' DISABLED' : ''));
        } else if (element.id) {
            console.log(pad + '<' + element.tagName + ' #' + element.id + ' .' + element.className + '>');
        }
        element.children.forEach((child) => walk(child, depth + 1));
    };
    walk(panel, 0);

    const panelButtons = [];
    const collect = (element) => { if (element.tagName === 'BUTTON') panelButtons.push(element); element.children.forEach(collect); };
    collect(panel);
    const blank = panelButtons.filter((button) => !button.textContent.trim());
    if (blank.length) fail(blank.length + ' blank-labelled button(s) in the panel');
    if (panelButtons.some((button) => /crawler|Stop \(/i.test(button.textContent))) fail('crawler button still in the panel');
    if (panelButtons.some((button) => /Queue \d+ Pokemon/.test(button.textContent))) fail('hatchery button still in the panel');

    if (!panel.classList.contains('sortable')) fail('panel is not draggable (missing .sortable)');

    console.log('');
    console.log('--- panel toggles ---');
    // Poke Balls filter behaviour, laid out side by side with a line between.
    const cells = ['helperClickerToggle', 'helperFrontierToggle', 'helperMiningToggle'].map((id) => document.getElementById(id));
    if (cells.some((cell) => !cell)) {
        fail('toggle cells missing from the panel');
    } else {
        const description = (cell) => tooltips.get(cell.children[0])?.title ?? '';
        console.log('  ' + cells.map((cell) => cell.textContent + ' (' + toggleState(cell) + ') [' + cell.className + ']').join('  |  '));
        cells.forEach((cell) => console.log('    ' + cell.textContent + ' tooltip: "' + description(cell) + '"'));
        if (cells.some((cell) => cell.parentNode !== cells[0].parentNode) || cells[0].parentNode.tagName !== 'TR') fail('toggles are not side by side in one row');
        cells.slice(0, -1).forEach((cell) => {
            if (!cell.classList.contains('border-right')) fail('no dividing line after ' + cell.id);
        });
        if (cells[cells.length - 1].classList.contains('border-right')) fail('dividing line after the last toggle');
        cells.forEach((cell) => {
            if (!description(cell)) fail(cell.id + ' has no description tooltip');
            if (cell.children[0].title) fail(cell.id + ' title attribute would override the Bootstrap tooltip');
        });

        const clickerCell = cells[0];
        if (toggleState(clickerCell) !== 'Off' || clickerCell.style.color !== 'lightgray') fail('off cell is not greyed out');
        if (!rightClick(clickerCell)) fail('right click did not suppress the browser menu');
        console.log('  after right click on auto clicker -> ' + toggleState(clickerCell));
        if (toggleState(clickerCell) !== 'On' || clickerCell.style.color) fail('right click did not turn auto clicker on');

        // a hotkey flips the flag; the refresh must mirror it back onto the cell
        refreshHandlers.forEach((handler) => handler());
        if (toggleState(clickerCell) !== 'On') fail('auto clicker cell did not stay on');
        rightClick(clickerCell);
        if (toggleState(clickerCell) !== 'Off') fail('second right click did not turn auto clicker off');
    }

    // Help button: the Poke Balls "?" with one hotkey per line in its tooltip.
    const helpButton = document.getElementById('helperHelpButton');
    const helpLines = (tooltips.get(helpButton)?.title ?? '').split('<br>');
    if (!helpButton) {
        fail('no help button on the Helper card');
    } else {
        console.log('  help button "' + helpButton.textContent + '" [' + helpButton.className + '] tooltip:');
        helpLines.forEach((line) => console.log('    ' + line));
        if (helpButton.parentNode !== panel) fail('help button is not on the card itself');
        if (helpButton.className !== 'btn btn-info') fail('help button styling differs from the Poke Balls card');
        if (helpButton.title) fail('help button title attribute would override the Bootstrap tooltip');
        if (tooltips.get(helpButton)?.html !== true) fail('help tooltip is not html, so the lines would run together');
        const keys = helpLines.map((line) => line.split(' - ')[0]);
        if (keys.join(',') !== 'J,V,N,X,G') fail('expected one hotkey per line, got ' + JSON.stringify(helpLines));
        if (helpLines.some((line) => /right click/i.test(line))) fail('toggle hint still in the help tooltip');
    }
}

// --- crawler panel --------------------------------------------------------
console.log('');
console.log('--- dungeon guides modal tabs (must be untouched) ---');
console.log('  ' + guidesTabList.children.map((item) => item.textContent).join(' | '));
if (guidesTabList.children.length !== 2) fail('a tab was added to the guides modal');
if (document.getElementById('helperCrawlerTab')) fail('crawler pane still in the guides modal');

const crawlerPanel = document.getElementById('helperCrawlerPanel');
if (!crawlerPanel) {
    fail('crawler panel not created');
} else {
    // between the battle view and the town map means: bottom column, above the map
    const bottomOrder = bottomColumn.children.map((child) => child.id);
    console.log('  bottom column: ' + bottomOrder.join(' -> '));
    if (crawlerPanel.parentNode !== bottomColumn) fail('crawler panel is not in the middle-bottom column');
    if (!process.argv[5] && bottomOrder.join(',') !== 'helperCrawlerPanel,townMap') {
        fail('crawler panel should sit above the town map, got ' + bottomOrder.join(','));
    }
    if (!crawlerPanel.classList.contains('sortable')) fail('crawler panel is not draggable (missing .sortable)');

    console.log('');
    console.log('--- crawler panel contents ---');
    const walkPanel = (element, depth) => {
        const pad = '  '.repeat(depth);
        if (element.tagName === 'BUTTON') console.log(pad + 'BUTTON "' + element.textContent + '"');
        else if (element.tagName === 'INPUT') console.log(pad + 'INPUT type=' + element.type + ' value=' + element.value);
        else if (element.id) console.log(pad + '<' + element.tagName + ' #' + element.id + '>');
        element.children.forEach((child) => walkPanel(child, depth + 1));
    };
    walkPanel(crawlerPanel, 1);

    const paneButtons = [];
    const collectPane = (element) => { if (element.tagName === 'BUTTON') paneButtons.push(element); element.children.forEach(collectPane); };
    collectPane(crawlerPanel);
    if (paneButtons.some((button) => !button.textContent.trim())) fail('blank button in the crawler panel');
    if (!paneButtons.some((button) => /crawler|Stop \(/i.test(button.textContent))) fail('no start/stop button');
    const modeLabels = ['All chests', 'All enemies'];
    modeLabels.forEach((label) => {
        if (!paneButtons.some((button) => button.textContent === label)) fail('missing goal toggle: ' + label);
    });
    if (paneButtons.some((button) => button.textContent === 'Boss rush')) fail('boss rush is no longer a mode');
    const modeButtonsFound = paneButtons.filter((button) => modeLabels.includes(button.textContent));
    if (new Set(modeButtonsFound.map((button) => button.parentNode)).size !== 1) fail('goal toggles are not in one group');

    // only the chest toggle shows the priority table
    // located independently: headerCells is declared further down
    const chestBlockOf = () => {
        let block = null;
        const walk = (element) => { if (element.tagName === 'TABLE') block = element.parentNode; element.children.forEach(walk); };
        walk(crawlerPanel);
        return block;
    };
    const clickMode = (label) => (paneButtons.find((button) => button.textContent === label).listeners.click || [])
        .forEach((handler) => handler());
    console.log('  toggles -> chest table');
    const tableShown = () => chestBlockOf().style.display !== 'none';
    if (!tableShown()) fail('chest table hidden with chests on by default');
    clickMode('All enemies');
    if (!tableShown()) fail('enemies toggle hid the chest table');
    clickMode('All chests');
    if (tableShown()) fail('chest table shown with chests off');
    clickMode('All enemies');
    clickMode('All chests');
    if (!tableShown()) fail('chest table hidden after chests back on');

    // rarity headers across the top of the chest table
    const headerCells = [];
    const collectHeaders = (element) => { if (element.tagName === 'TH') headerCells.push(element); element.children.forEach(collectHeaders); };
    collectHeaders(crawlerPanel);
    console.log('  table headers: ' + headerCells.map((cell) => cell.textContent).join(' | '));
    if (headerCells.map((cell) => cell.textContent).join(',') !== 'common,rare,epic,legendary,mythic') {
        fail('chest table headers are not the rarities: ' + headerCells.map((cell) => cell.textContent).join(','));
    }

    // attempts label, and the start button sharing its row
    const runsInput = document.getElementById('helperCrawlerPanel');
    const attemptsLabel = [];
    const collectSpans = (element) => { if (element.tagName === 'SPAN') attemptsLabel.push(element.textContent); element.children.forEach(collectSpans); };
    collectSpans(crawlerPanel);
    if (!attemptsLabel.includes('Attempts')) fail('attempts label reads: ' + JSON.stringify(attemptsLabel));
    if (attemptsLabel.includes('Dungeons')) fail('attempts label still says Dungeons');

    const startButton = paneButtons.find((button) => /crawler|Stop \(/i.test(button.textContent));
    const numberInputs = [];
    const collectNumbers = (element) => { if (element.tagName === 'INPUT' && element.type === 'number') numberInputs.push(element); element.children.forEach(collectNumbers); };
    collectNumbers(crawlerPanel);
    const attemptsInput = numberInputs[numberInputs.length - 1];
    if (startButton.parentNode !== attemptsInput.parentNode) fail('start button is not beside the attempts input');
    if (startButton.classList.contains('btn-block')) fail('btn-block would force the start button onto its own line');
    void runsInput;

    // table styling: no borders, everything centred
    const tableElements = [];
    const collectTables = (element) => { if (element.tagName === 'TABLE') tableElements.push(element); element.children.forEach(collectTables); };
    collectTables(crawlerPanel);
    const table = tableElements[0];
    if (!table) {
        fail('no chest table');
    } else {
        console.log('  table classes: ' + table.className);
        if (table.classList.contains('table-bordered')) fail('table still bordered');
        if (!table.classList.contains('table-borderless')) fail('table is not borderless');
        if (!table.classList.contains('text-center')) fail('table cells are not centred');
    }
    numberInputs.slice(0, CHEST_RARITY_COUNT).forEach((input) => {
        // form-control is display:block with a set width, so text-center alone
        // leaves it hugging the left edge of its cell
        if (!input.classList.contains('mx-auto')) fail('priority input is not centred in its cell');
    });

    // start button green when it can start, grey only when it cannot
    console.log('  start button: "' + startButton.textContent + '" [' + startButton.className + ']');
    if (!startButton.classList.contains('btn-success')) {
        fail('start button is not green: ' + startButton.className);
    }


    // visibility follows location, but never hides a running crawler
    console.log('');
    console.log('--- crawler panel visibility ---');
    const visible = () => crawlerPanel.style.display !== 'none';
    const show = (label, gameState, hasDungeon) => {
        context.App.game.gameState = gameState;
        context.player.town = hasDungeon ? { dungeon: {} } : {};
        refreshHandlers.forEach((handler) => handler());
        console.log('  ' + label.padEnd(34) + (visible() ? 'visible' : 'hidden'));
        return visible();
    };
    const states = GameConstants.GameState;
    if (!show('town with a dungeon', states.town, true)) fail('hidden at a dungeon town');
    if (!show('inside a dungeon', states.dungeon, true)) fail('hidden inside a dungeon');
    if (show('town without a dungeon', states.town, false)) fail('shown in a plain town');
    if (show('on a route', states.fighting, true)) fail('shown on a route');

    // start a run, then walk away: it must stay reachable
    const startStop = document.getElementById('helperCrawlerPanel');
    context.App.game.gameState = states.dungeon;
    context.player.town = { dungeon: {} };
    refreshHandlers.forEach((handler) => handler());
    const crawlerButton = paneButtons.find((button) => /crawler|Stop \(/i.test(button.textContent));
    (crawlerButton.listeners.click || []).forEach((handler) => handler());
    if (!show('running, wandered onto a route', states.fighting, false)) {
        fail('panel hid while attempts were running - no way to stop');
    }
    (crawlerButton.listeners.click || []).forEach((handler) => handler());
    if (show('stopped, still on a route', states.fighting, false)) fail('stayed visible after stopping');
    void startStop;
}

// --- hatchery button ------------------------------------------------------
console.log('');
console.log('--- breeding modal warning row ---');
warningsRow.children.forEach((child) => {
    console.log('  ' + child.tagName + '#' + (child.id || '-') + ' "' + child.textContent + '" [' + child.className + ']' + (child.disabled ? ' DISABLED' : ''));
});

const hatcheryButton = document.getElementById('helperQueueHatchery');
if (!hatcheryButton) {
    fail('hatchery button not inserted into the breeding modal');
} else {
    console.log('');
    console.log('--- capacity -> button state ---');
    const cases = [
        ['4 free eggs, 40 queue', 4, 40, 0, 44, true],
        ['eggs full, queue open', 0, 40, 0, 40, true],
        ['eggs full, queue half', 0, 40, 20, 20, true],
        ['everything full', 0, 40, 40, 0, false],
        ['queue disabled, eggs free', 4, 0, 0, 4, true],
        ['queue disabled, eggs full', 0, 0, 0, 0, false],
    ];
    cases.forEach((testCase) => {
        const label = testCase[0];
        const freeEggs = testCase[1];
        const queueSlots = testCase[2];
        const queued = testCase[3];
        const expectedCapacity = testCase[4];
        const expectEnabled = testCase[5];

        const eggs = [];
        for (let slot = 0; slot < 4; slot++) {
            const isFilled = slot >= freeEggs;
            eggs.push(() => ({ isNone: () => !isFilled }));
        }
        breeding.eggList = eggs;
        breeding.eggSlots = 4;
        breeding.usableQueueSlots = () => queueSlots;
        breeding.queueList = () => new Array(queued);
        refreshHandlers.forEach((handler) => handler());

        const visible = hatcheryButton.style.display !== 'none';
        const text = hatcheryButton.textContent;
        console.log('  ' + label.padEnd(26) + ' -> "' + text + '"' + (visible ? '  visible' : '  HIDDEN'));
        if (visible !== expectEnabled) fail(label + ': expected ' + (expectEnabled ? 'visible' : 'hidden'));
        if (hatcheryButton.disabled) fail(label + ': should hide, not disable');
        if (expectEnabled && !text.includes(String(expectedCapacity))) fail(label + ': expected capacity ' + expectedCapacity + ' in label');
    });

    // --- auto-fill toggle -------------------------------------------------
    const autoFillButton = document.getElementById('helperAutoFillHatchery');
    if (!autoFillButton) {
        fail('auto-fill toggle not inserted');
    } else {
        console.log('');
        console.log('--- auto-fill toggle ---');
        // full hatchery: the queue button hides, the toggle must not
        breeding.usableQueueSlots = () => 0;
        breeding.queueList = () => [];
        breeding.eggList = [0, 1, 2, 3].map(() => () => ({ isNone: () => false, canHatch: () => false }));
        refreshHandlers.forEach((handler) => handler());
        console.log('  hatchery full -> queue "' + (hatcheryButton.style.display === 'none' ? '(hidden)' : hatcheryButton.textContent)
            + '", toggle "' + autoFillButton.textContent + '"');
        if (autoFillButton.tagName !== 'BUTTON') fail('auto-fill control should be a button, not a switch');
        if (autoFillButton.style.display === 'none') fail('auto-fill toggle hid along with the queue button');
        if (!autoFillButton.textContent.includes('OFF')) fail('auto-fill toggle should start OFF');

        const autoFillClick = (autoFillButton.listeners.click || [])[0];
        autoFillClick();
        console.log('  after click   -> toggle "' + autoFillButton.textContent + '"');
        if (!autoFillButton.textContent.includes('ON')) fail('auto-fill toggle did not switch on');

        // invisible queue: the tick fills egg slots only, never the open real queue
        const queued = [];
        breeding.addPokemonToHatchery = (pokemon) => { queued.push(pokemon); return true; };
        context.App.game.party.caughtPokemon = ['A', 'B', 'C', 'D'].map((name) => ({ name, isHatchableFiltered: () => true }));
        breeding.usableQueueSlots = () => 2;
        breeding.queueList = () => [];
        breeding.eggList = [0, 1, 2, 3].map((slot) => () => ({ isNone: () => slot >= 1, canHatch: () => false }));
        autoFillHandlers.forEach((handler) => handler());
        console.log('  auto-fill tick filled ' + queued.length + ' (3 free eggs, 2 free queue, 4 candidates)');
        if (queued.length !== 3) fail('auto-fill tick filled ' + queued.length + ', expected 3 (egg slots only)');

        // ready eggs hatch (the game leaves them with an empty queue), highest slot
        // first, and progressEggs refills at once; helper slots are left alone
        const hatched = [];
        breeding.hatchPokemonEgg = (slot) => hatched.push(slot);
        // real hired() is the list of hired helpers, which hold the first slots
        breeding.hatcheryHelpers = { hired: () => [{}, {}] };
        breeding.eggList = [0, 1, 2, 3].map((slot) => () => ({ isNone: () => false, canHatch: () => slot !== 2 }));
        queued.length = 0;
        breeding.progressEggs(1);
        console.log('  2 helpers, progressEggs hatched slots ' + hatched.join(','));
        if (hatched.join(',') !== '3') fail('progressEggs hatched ' + hatched.join(',') + ', expected 3 (slots 0-1 are helpers, 2 not ready)');
        refreshHandlers.forEach((handler) => handler());
        console.log('  2 helpers -> toggle "' + autoFillButton.textContent + '"');
        if (!autoFillButton.textContent.includes('2 slots')) fail('toggle should own 2 slots with 2 helpers');
        breeding.hatcheryHelpers = { hired: () => [] };
        breeding.hatchPokemonEgg = () => {};

        // switched off, the tick must do nothing
        autoFillClick();
        if (!autoFillButton.textContent.includes('OFF')) fail('auto-fill toggle did not switch back off');
        queued.length = 0;
        context.App.game.party.caughtPokemon = [{ name: 'D', isHatchableFiltered: () => true }];
        autoFillHandlers.forEach((handler) => handler());
        console.log('  toggle off -> queued ' + queued.length);
        if (queued.length !== 0) fail('auto-fill queued while switched off');
    }
}

console.log('');
console.log('timers registered : ' + timers.filter((entry) => typeof entry === 'number').join(', '));
console.log(failures ? failures + ' FAILURE(S)' : 'all checks passed');
if (failures) process.exitCode = 1;

// --- underground sell buttons ---------------------------------------------
console.log('');
console.log('--- treasures tab ---');
treasuresTab.children.forEach((group) => {
    group.children.forEach((child) => {
        console.log('  ' + child.tagName + '#' + (child.id || '-') + ' "' + child.textContent + '" [' + child.className + ']');
    });
});

const diamondButton = document.getElementById('helperSellAllDiamond');
const gemButton = document.getElementById('helperSellAllGem');
if (!diamondButton || !gemButton) {
    fail('underground sell buttons not inserted');
} else {
    if (diamondButton.parentNode !== quickSellGroup) fail('diamond button is not in the quick-sell form-group');
    if (gemButton.parentNode !== quickSellGroup) fail('gem button is not in the quick-sell form-group');
    if (treasuresTab.children.length !== 1) fail('a second form-group was added to the treasures tab');

    // directly below the anchor, in order
    const groupOrder = quickSellGroup.children.map((child) => child.id || 'quickSell');
    console.log('  group order: ' + groupOrder.join(' -> '));
    if (groupOrder.join(',') !== 'quickSell,helperSellAllDiamond,helperSellAllGem') {
        fail('unexpected order inside the form-group: ' + groupOrder.join(','));
    }

    // same styling as the anchor
    [diamondButton, gemButton].forEach((button) => {
        if (button.className !== quickSellButton.className) {
            fail('button styling differs from Quick-Sell: "' + button.className + '" vs "' + quickSellButton.className + '"');
        }
    });

    console.log('');
    console.log('--- selling ---');
    (diamondButton.listeners.click || []).forEach((handler) => handler());
    console.log('  diamonds -> ' + JSON.stringify(undergroundSales) + '  wallet=' + wallet.currencies[3]());
    const diamondMessage = notifications[notifications.length - 1];
    const diamondWallet = wallet.currencies[3]();
    // 12 items at value 5 = 60 base; the 1.5x wallet bonus makes it 90, so a
    // predicted value*amount would read 60 and disagree with the wallet
    if (diamondWallet !== 90) fail('fixture wallet should hold 90 diamonds, has ' + diamondWallet);
    if (!diamondMessage.includes('90 Diamonds')) fail('reported gain does not match the wallet delta: ' + diamondMessage);
    if (diamondMessage.includes('60 Diamonds')) fail('gain was predicted from item.value, not measured');
    if (undergroundSales.length !== 1 || undergroundSales[0] !== 'Old Amber x12') {
        fail('diamond sell should have sold only the unlocked diamond item, got ' + JSON.stringify(undergroundSales));
    }

    undergroundSales.length = 0;
    (gemButton.listeners.click || []).forEach((handler) => handler());
    console.log('  gems     -> ' + JSON.stringify(undergroundSales) + '  gems=' + gems.gemWallet[0]());
    const gemMessage = notifications[notifications.length - 1];
    if (gems.gemWallet[0]() !== 4000) fail('fixture should hold 4000 gems');
    // gems report the count sold only, never a currency figure
    if (!gemMessage.includes('for Gems')) fail('gem message should end at the currency name: ' + gemMessage);
    if (/[\d,]+ Gems/.test(gemMessage)) fail('gem message still reports a gem value: ' + gemMessage);
    if (!gemMessage.includes('Sold 40 items')) fail('gem message should still report the count: ' + gemMessage);
    if (undergroundSales.length !== 1 || undergroundSales[0] !== 'Blue Shard x40') {
        fail('gem sell should have sold only the gem item, got ' + JSON.stringify(undergroundSales));
    }

    // nothing left: must not call sellMineItem at all
    undergroundSales.length = 0;
    (diamondButton.listeners.click || []).forEach((handler) => handler());
    console.log('  again    -> ' + JSON.stringify(undergroundSales));
    if (undergroundSales.length !== 0) fail('sold something that was already gone');
}

console.log(failures ? failures + ' FAILURE(S) (underground)' : 'underground checks passed');
if (failures) process.exitCode = 1;

// --- safari crawler -------------------------------------------------------
console.log('');
console.log('--- safari modal header ---');
console.log('  ' + safariModalContent.children.map((child) => child.tagName + '#' + (child.id || '-')
    + ' "' + child.textContent + '"').join(' -> '));

const safariButton = document.getElementById('helperSafariToggle');
const safariControls = document.getElementById('helperSafariControls');
const safariRunsInput = document.getElementById('helperSafariRuns');
if (!safariButton || !safariControls || !safariRunsInput) {
    fail('safari controls not inserted into the modal header');
} else {
    const refreshAll = () => refreshHandlers.forEach((handler) => handler());
    const safariTick = () => safariHandlers.forEach((handler) => handler());
    const isShown = (element) => element.style.display !== 'none';

    // A row of its own under the game's header, which keeps only its own items.
    const rowOrder = safariModalContent.children.map((child) => child.id || child.className);
    if (rowOrder.join(',') !== 'modal-header,helperSafariControls,modal-body p-0') {
        fail('unexpected safari modal rows: ' + rowOrder.join(','));
    }
    if (safariHeader.children.length !== 1) fail('the game header row was changed: ' + safariHeader.children.length + ' children');
    if (!safariControls.className.split(" ").includes("modal-header")) fail("helper row does not reuse the header class: " + safariControls.className);

    // A run entered by hand can be taken over partway: no fee, and it counts
    // as the first run.
    context.App.game.gameState = GameConstants.GameState.safari;
    context.App.game.oakItems = { calculateBonus: () => magicBallBonus };
    Safari.inProgress(true);
    refreshAll();
    console.log('  manual run     -> BUTTON "' + safariButton.textContent + '"');
    if (!isShown(safariControls) || !isShown(safariRunsInput)) fail('auto safari not offered in the middle of a manual run');
    (safariButton.listeners.click || []).forEach((handler) => handler());
    console.log('  taken over     -> fees paid ' + safariFeesPaid + ', holding ' + (Safari.queue.join(',') || 'nothing')
        + ', BUTTON "' + safariButton.textContent + '"');
    if (safariFeesPaid !== 0) fail('paid a fee to take over a run already under way');
    if (!Safari.walking) fail('did not start walking the run it took over');
    if (safariButton.textContent !== 'Stop auto safari (run 1 of 1)') fail('taken-over run label is "' + safariButton.textContent + '"');
    Safari.queue.slice().forEach((direction) => Safari.stop(direction));
    Safari.inProgress(false);
    safariTick();
    console.log('  its run ends   -> BUTTON "' + safariButton.textContent + '", sounds ' + doneSoundsPlayed);
    if (safariButton.textContent !== 'Auto safari 1 run') fail('taken-over run was not counted as run 1 of 1');
    if (doneSoundsPlayed !== 1 || safariFeesPaid !== 0) fail('taken-over run did not finish cleanly');
    doneSoundsPlayed = 0;

    Safari.inProgress(false);
    refreshAll();
    console.log('  entrance screen -> INPUT value=' + safariRunsInput.value + ', BUTTON "' + safariButton.textContent + '"');
    if (!isShown(safariControls) || !isShown(safariRunsInput)) fail('auto safari not offered on the entrance screen');

    safariRunsInput.value = '2';
    (safariRunsInput.listeners.change || []).forEach((handler) => handler());
    if (safariButton.textContent !== 'Auto safari 2 runs') fail('runs input not reflected: ' + safariButton.textContent);

    console.log('');
    console.log('--- safari runs ---');
    (safariButton.listeners.click || []).forEach((handler) => handler());
    console.log('  after start -> fees paid ' + safariFeesPaid + ', BUTTON "' + safariButton.textContent + '"');
    if (safariFeesPaid !== 1 || !Safari.inProgress()) fail('starting did not pay for the first run');
    if (safariButton.textContent !== 'Stop auto safari (run 1 of 2)') fail('running label is "' + safariButton.textContent + '"');
    if (isShown(safariRunsInput)) fail('runs input still editable mid-run');

    console.log('');
    console.log('--- safari walking ---');
    const releaseAll = () => Safari.queue.slice().forEach((direction) => Safari.stop(direction));
    // Plays the held direction out one tile, the way the step animation would.
    const advanceSafariPlayer = () => {
        const offset = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[Safari.queue[0]];
        if (!offset) return false;
        Safari.playerXY = { x: Safari.playerXY.x + offset[0], y: Safari.playerXY.y + offset[1] };
        return true;
    };

    // An item outranks a Pokemon, even a nearer one.
    Safari.itemGrid([{ x: 4, y: 4 }]);
    Safari.pokemonGrid([{ x: 2, y: 3 }]);
    safariTick();
    console.log('  item (4,4) vs pokemon (2,3) -> holding ' + Safari.queue.join(','));
    if (Safari.queue[0] !== 'right') fail('expected to head right for the item, holding ' + Safari.queue.join(','));
    if (!Safari.walking) fail('direction is not being held');

    // Held, not tapped: another tick on the same tile changes nothing.
    Safari.isMoving = true;
    safariTick();
    if (Safari.queue.join(',') !== 'right') fail('re-steered a tile already steered: ' + Safari.queue.join(','));
    Safari.isMoving = false;

    // Pokemon beyond the grass band: the route goes round it, turning on the
    // move without ever letting go.
    releaseAll();
    Safari.playerXY = { x: 2, y: 4 };
    Safari.itemGrid([]);
    Safari.pokemonGrid([{ x: 2, y: 0 }]);
    const route = [];
    let wasReleased = false;
    for (let tile = 0; tile < 12; tile++) {
        safariTick();
        if (route.length && !Safari.walking) wasReleased = true;
        Safari.isMoving = true;
        if (!advanceSafariPlayer()) break;
        route.push(Safari.playerXY.x + ',' + Safari.playerXY.y);
        if (Safari.playerXY.x === 2 && Safari.playerXY.y === 0) break;
    }
    Safari.isMoving = false;
    console.log('  route to (2,0) -> ' + route.join(' '));
    if (route[route.length - 1] !== '2,0') fail('never reached the Pokemon');
    if (route.some((tile) => { const [x, y] = tile.split(',').map(Number); return safariGrid[y][x] === 10; })) {
        fail('walked through grass on the way');
    }
    if (wasReleased) fail('let go of the direction mid-route');
    if (route.length !== 8) fail('route is not the shortest way round: ' + route.length + ' tiles');

    // Nothing spawned: grass is the target, and it keeps walking inside it.
    releaseAll();
    Safari.pokemonGrid([]);
    Safari.playerXY = { x: 2, y: 3 };
    safariTick();
    console.log('  no spawns at (2,3)        -> holding ' + Safari.queue.join(','));
    if (Safari.queue[0] !== 'up') fail('expected to step up into the grass band, holding ' + Safari.queue.join(','));
    Safari.isMoving = true;
    advanceSafariPlayer();
    safariTick();
    console.log('  inside the band at (2,2)  -> holding ' + Safari.queue.join(','));
    if (!['left', 'right'].includes(Safari.queue[0])) fail('left the grass instead of wandering it: ' + Safari.queue.join(','));
    Safari.isMoving = false;
    releaseAll();

    console.log('');
    console.log('--- safari battle ---');
    const runBattle = (enemy, turns) => {
        safariActions.length = 0;
        SafariBattle.enemy = enemy;
        Safari.inBattle(true);
        for (let turn = 0; turn < turns; turn++) safariTick();
        Safari.inBattle(false);
        return safariActions.join(',');
    };
    const tough = () => ({ baseCatchFactor: 170 / 6, catchFactor: 32 });

    // Catch rate 170, level 20, no Magic Ball: the wiki says Nanab then Rock.
    let actions = runBattle(tough(), 4);
    console.log('  rate 170, lvl 20, no MB -> ' + actions);
    if (actions !== 'bait:Nanab,rock,ball,ball') fail('wrong opener for rate 170 lvl 20: ' + actions);
    if (SafariBattle.selectedBait() !== BaitList.Bait) fail('player bait selection was not restored');

    // The same Pokemon at level 10 is on the Razz side of the table.
    Safari.safariLevel(10);
    actions = runBattle(tough(), 3);
    console.log('  rate 170, lvl 10, no MB -> ' + actions);
    if (actions !== 'bait:Razz,rock,ball') fail('wrong opener for rate 170 lvl 10: ' + actions);

    // Level 5 Magic Ball, rate 180, level 40: Razz alone.
    Safari.safariLevel(40);
    magicBallBonus = 10;
    actions = runBattle({ baseCatchFactor: 30, catchFactor: 60 }, 2);
    console.log('  rate 180, lvl 40, MB 5  -> ' + actions);
    if (actions !== 'bait:Razz,ball') fail('wrong opener for rate 180 lvl 40 with Magic Ball: ' + actions);
    magicBallBonus = 0;
    Safari.safariLevel(20);

    // No Nanab left: skip the opener rather than Rock without its bait.
    berryStock.Nanab = 0;
    actions = runBattle(tough(), 2);
    console.log('  no Nanab berries        -> ' + actions);
    if (actions !== 'ball,ball') fail('threw an opener without its berry: ' + actions);
    berryStock.Nanab = 5;

    // Already certain: an opener would only waste turns.
    actions = runBattle({ baseCatchFactor: 45, catchFactor: 100 }, 1);
    if (actions !== 'ball') fail('opened on a guaranteed catch: ' + actions);

    // busy() is the game's gate on every animation chain.
    safariActions.length = 0;
    SafariBattle.enemy = tough();
    Safari.inBattle(true);
    SafariBattle.busy(true);
    safariTick();
    if (safariActions.length) fail('acted over a busy animation');
    SafariBattle.busy(false);

    // A run while the battle modal opens leaves its hide dropped and the battle stuck.
    safariModalTransitioning = true;
    safariTick();
    safariModalTransitioning = false;
    if (safariActions.length) fail('acted while the battle modal was still opening');
    Safari.inBattle(false);

    console.log('');
    console.log('--- safari run end ---');
    // gameOver: inProgress cleared, then the modal closes. The next run waits
    // for it to close, reopens it, and pays once it has opened.
    Safari.inProgress(false);
    safariModalState = 'hide';
    safariTick();
    if (safariModalOpens !== 0 || safariFeesPaid !== 1) fail('acted while the modal was still closing');
    safariModalState = 'hidden';
    safariTick();
    if (safariModalOpens !== 1) fail('did not reopen the modal for run 2');
    safariModalState = 'show';
    safariModalTransitioning = true;
    safariTick();
    if (safariFeesPaid !== 1) fail('paid before the modal finished opening');
    safariModalTransitioning = false;
    safariTick();
    refreshAll();
    console.log('  run 1 over -> fees paid ' + safariFeesPaid + ', BUTTON "' + safariButton.textContent + '"');
    if (safariFeesPaid !== 2) fail('did not pay for run 2');
    if (safariButton.textContent !== 'Stop auto safari (run 2 of 2)') fail('run 2 label is "' + safariButton.textContent + '"');

    // The last run ends: stop, let go of the keys, and play the done sound.
    Safari.queue = ['up'];
    Safari.walking = true;
    Safari.inProgress(false);
    refreshAll();
    safariTick();
    console.log('  run 2 over -> BUTTON "' + safariButton.textContent + '", sounds ' + doneSoundsPlayed
        + ', holding ' + (Safari.queue.join(',') || 'nothing'));
    if (safariButton.textContent !== 'Auto safari 2 runs') fail('kept running after the last run');
    if (safariFeesPaid !== 2) fail('paid for a run beyond the count');
    if (doneSoundsPlayed !== 1) fail('no sound when the runs finished');
    if (Safari.queue.length) fail('finishing left a direction held');

    // Out of Quest Points: stop, and still say so with the sound.
    safariCanPay = false;
    safariModalState = 'show';
    (safariButton.listeners.click || []).forEach((handler) => handler());
    console.log('  cannot pay -> fees paid ' + safariFeesPaid + ', sounds ' + doneSoundsPlayed);
    if (safariFeesPaid !== 2 || safariButton.textContent !== 'Auto safari 2 runs') fail('ran without Quest Points');
    if (doneSoundsPlayed !== 2) fail('no sound when stopping for Quest Points');
    safariCanPay = true;

    // Leaving mid-run pauses: keys let go, nothing is paid, and going back in
    // carries on with the same run.
    (safariButton.listeners.click || []).forEach((handler) => handler());
    const feesBeforeLeaving = safariFeesPaid;
    Safari.queue = ['left'];
    Safari.walking = true;
    context.App.game.gameState = GameConstants.GameState.town;
    safariTick();
    safariTick();
    refreshAll();
    console.log('  left mid-run -> BUTTON "' + safariButton.textContent + '", holding ' + (Safari.queue.join(',') || 'nothing'));
    if (!/^Stop auto safari/.test(safariButton.textContent)) fail('leaving mid-run stopped auto safari instead of pausing it');
    if (Safari.queue.length) fail('leaving mid-run left a direction held');
    if (safariFeesPaid !== feesBeforeLeaving || safariModalOpens !== 1) fail('tried to open or pay while the run was only paused');
    context.App.game.gameState = GameConstants.GameState.safari;
    Safari.playerXY = { x: 2, y: 4 };
    safariTick();
    console.log('  went back    -> holding ' + (Safari.queue.join(',') || 'nothing'));
    if (!Safari.walking) fail('did not carry on walking after going back in');
    (safariButton.listeners.click || []).forEach((handler) => handler());
    if (safariButton.textContent !== 'Auto safari 2 runs') fail('Stop did not stop a resumed run');
}

// --- safari contagious focus ----------------------------------------------
console.log('');
console.log('--- safari contagious focus ---');
{
    const refreshAll = () => refreshHandlers.forEach((handler) => handler());
    const safariTick = () => safariHandlers.forEach((handler) => handler());
    const focusButton = document.getElementById('helperSafariContagious');
    const safariButton = document.getElementById('helperSafariToggle');
    const encounter = (name, weight, environments = [SafariEnvironments.Grass]) => ({ name, weight, environments, isAvailable: () => true });
    const member = (id, pokerus, evs) => ({ id, pokerus, evs: () => evs });
    // Targets: Paras (grass, 5 of 19) and Dratini (water, 10 of 30), so water has the larger share.
    safariEncounterList([
        encounter('Paras', 5), encounter('Tauros', 10), encounter('Chansey', 4),
        encounter('Dratini', 10, [SafariEnvironments.Water]), encounter('Magikarp', 20, [SafariEnvironments.Water]),
    ]);
    partyByName.clear();
    partyByName.set('Paras', member(46, 2, 37.4));
    partyByName.set('Tauros', member(128, 3, 50));
    partyByName.set('Dratini', member(147, 2, 12));
    partyByName.set('Magikarp', member(129, 1, 0));

    // Grass band rows 1-2, a water corner bottom-right.
    const focusGrid = [
        [0, 0, 0, 0, 0, 0, 0],
        [0, 10, 10, 10, 10, 10, 0],
        [0, 10, 10, 10, 10, 10, 0],
        [0, 0, 0, 0, 0, 5, 5],
        [0, 0, 0, 0, 0, 5, 5],
    ];
    const plainGrid = Safari.grid;
    const plainAccess = Safari.accessibleTiles;
    Safari.grid = focusGrid;
    Safari.accessibleTiles = focusGrid.map((row) => row.map(() => true));

    if (!focusButton) {
        fail('contagious toggle not inserted');
    } else {
        // The save-select screen: no player and no App.game yet, and boot already runs.
        const loadedPlayer = context.player;
        const loadedGame = context.App.game;
        const errors = [];
        const consoleError = console.error;
        console.error = (...args) => errors.push(args.join(' '));
        context.player = undefined;
        context.App.game = undefined;
        focusButton.textContent = '';
        safariButton.textContent = '';
        refreshAll();
        console.error = consoleError;
        context.player = loadedPlayer;
        context.App.game = loadedGame;
        console.log('  before a save -> BUTTON "' + focusButton.textContent + '", ' + errors.length + ' refresh error(s)');
        if (errors.length) fail('panel refresh threw before a save loaded: ' + errors[0]);
        if (focusButton.textContent !== 'Contagious: 0') fail('target count broke before a save loaded: ' + (errors[0] || focusButton.textContent));
        if (!/^Auto safari/.test(safariButton.textContent)) fail('auto button blank before a save loaded: ' + (errors[0] || safariButton.textContent));

        const headerOrder = document.getElementById('helperSafariControls').children.map((child) => child.id);
        if (headerOrder[0] !== 'helperSafariContagious') fail('contagious toggle is not first in the header: ' + headerOrder.join(','));
        refreshAll();
        const tooltip = tooltips.get(focusButton)?.title;
        const tooltipText = typeof tooltip === 'function' ? tooltip() : String(tooltip);
        console.log('  off          -> BUTTON "' + focusButton.textContent + '", ' + focusButton.className);
        console.log('  tooltip      -> ' + tooltipText.split('<br>').join(' | '));
        if (focusButton.textContent !== 'Contagious: 2') fail('target count is "' + focusButton.textContent + '"');
        if (!/Paras 37\/50/.test(tooltipText) || !/Dratini 12\/50/.test(tooltipText)) fail('tooltip does not list the targets with EVs');
        if (/Tauros|Magikarp|Chansey/.test(tooltipText)) fail('tooltip lists a non-target');
        if (!/btn-secondary/.test(focusButton.className)) fail('focus is not off by default');

        (focusButton.listeners.click || []).forEach((handler) => handler());
        refreshAll();
        if (!/btn-success/.test(focusButton.className)) fail('click did not turn focus on');

        context.App.game.gameState = GameConstants.GameState.safari;
        Safari.inProgress(true);
        Safari.inBattle(false);
        (safariButton.listeners.click || []).forEach((handler) => handler());
        refreshAll();
        if (!focusButton.disabled) fail('focus toggle still usable mid-run');
        (focusButton.listeners.click || []).forEach((handler) => handler());
        refreshAll();
        if (!/btn-success/.test(focusButton.className)) fail('focus changed mid-run');

        const releaseAll = () => { Safari.queue.slice().forEach((direction) => Safari.stop(direction)); Safari.isMoving = false; };
        const steerFrom = (x, y) => { releaseAll(); Safari.playerXY = { x, y }; safariTick(); return Safari.queue[0]; };
        const paras = (steps, x = 3, y = 0) => ({ name: 'Paras', id: 46, shiny: false, x, y, steps });

        // Through the grass: three steps up, where plain mode would go round.
        Safari.itemGrid([]);
        Safari.pokemonGrid([paras(30)]);
        let held = steerFrom(3, 3);
        console.log('  target 3 up, 30 left     -> holding ' + held);
        if (held !== 'up') fail('did not cut through the grass to the target: ' + held);

        // A ground lane as short as the grass route: the lane wins.
        focusGrid[1][4] = 0;
        focusGrid[2][4] = 0;
        Safari.pokemonGrid([paras(30, 4, 0)]);
        held = steerFrom(3, 3);
        console.log('  target via equal lane    -> holding ' + held);
        if (held !== 'right') fail('took the grass over an equally short ground lane: ' + held);
        focusGrid[1][4] = 10;
        focusGrid[2][4] = 10;

        // Three steps away with three left: it despawns as the last step starts.
        Safari.pokemonGrid([paras(3)]);
        held = steerFrom(3, 3);
        console.log('  target 3 up, 3 left      -> holding ' + held);
        if (held !== 'right') fail('chased a target it cannot reach, or did not wander to water: ' + held);
        Safari.pokemonGrid([paras(4)]);
        if (steerFrom(3, 3) !== 'up') fail('skipped a target reachable on its last step but one');

        // A Pokemon not worth a ball in the way: around it when the detour is short.
        Safari.pokemonGrid([paras(30), { name: 'Tauros', id: 128, shiny: false, x: 3, y: 2, steps: 30 }]);
        const route = [];
        releaseAll();
        Safari.playerXY = { x: 3, y: 3 };
        for (let tile = 0; tile < 10; tile++) {
            safariTick();
            const offset = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[Safari.queue[0]];
            if (!offset) break;
            Safari.isMoving = true;
            Safari.playerXY = { x: Safari.playerXY.x + offset[0], y: Safari.playerXY.y + offset[1] };
            route.push(Safari.playerXY.x + ',' + Safari.playerXY.y);
            if (Safari.playerXY.x === 3 && Safari.playerXY.y === 0) break;
        }
        console.log('  bystander at (3,2)       -> ' + route.join(' '));
        if (route.includes('3,2')) fail('walked into a Pokemon it would only run from');
        if (route[route.length - 1] !== '3,0') fail('never reached the target past the bystander');

        // A shiny bystander is worth a ball, so it is a target too.
        Safari.pokemonGrid([{ name: 'Tauros', id: 128, shiny: true, x: 3, y: 1, steps: 30 }]);
        if (steerFrom(3, 3) !== 'up') fail('ignored a visible shiny');

        // Target 3 up scores 3 / 1.25 = 2.4: an item 2 away beats it, one 3 away does not.
        Safari.pokemonGrid([paras(30)]);
        Safari.itemGrid([{ x: 1, y: 3 }]);
        held = steerFrom(3, 3);
        console.log('  item 2 vs target 3       -> holding ' + held);
        if (held !== 'left') fail('passed up an item clearly nearer than the target: ' + held);
        Safari.itemGrid([{ x: 0, y: 3 }]);
        held = steerFrom(3, 3);
        console.log('  item 3 vs target 3       -> holding ' + held);
        if (held !== 'up') fail('an equally near item outranked the target: ' + held);
        // A target that will despawn first does not count against the item.
        Safari.pokemonGrid([paras(3)]);
        if (steerFrom(3, 3) !== 'left') fail('let an unreachable target block an item');
        Safari.pokemonGrid([]);
        if (steerFrom(3, 3) !== 'left') fail('wandered instead of fetching an item with no target in sight');
        Safari.itemGrid([]);
        releaseAll();

        // Battles: a ball for targets, shinies and new species; run from the rest.
        const fight = (enemy, turns = 1) => {
            safariActions.length = 0;
            SafariBattle.enemy = enemy;
            Safari.inBattle(true);
            for (let turn = 0; turn < turns; turn++) safariTick();
            Safari.inBattle(false);
            return safariActions.join(',');
        };
        const sure = (name, id, shiny = false) => ({ name, id, shiny, baseCatchFactor: 45, catchFactor: 100 });
        const fights = [
            ['Paras', fight(sure('Paras', 46)), 'ball'],
            ['Tauros', fight(sure('Tauros', 128), 2), 'run,run'],
            ['shiny Tauros', fight(sure('Tauros', 128, true)), 'ball'],
            ['new Chansey', fight(sure('Chansey', 113)), 'ball'],
            ['Infected Magikarp', fight(sure('Magikarp', 129)), 'run'],
        ];
        fights.forEach(([label, actions, expected]) => {
            console.log('  ' + label.padEnd(18) + ' -> ' + actions);
            if (actions !== expected) fail(label + ' got "' + actions + '", expected "' + expected + '"');
        });

        // Every target Resistant: the rest of the run catches everything, and says so once.
        partyByName.get('Paras').pokerus = 3;
        partyByName.get('Dratini').pokerus = 3;
        notifications.length = 0;
        const afterResistant = fight(sure('Tauros', 128));
        safariTick();
        console.log('  all Resistant, Tauros    -> ' + afterResistant);
        if (afterResistant !== 'ball') fail('kept running away with nothing left to hunt');
        if (notifications.filter((message) => /every target is Resistant/.test(message)).length !== 1) {
            fail('did not say once that focus fell back: ' + notifications.join(' | '));
        }
        Safari.pokemonGrid([{ x: 3, y: 0 }]);
        if (steerFrom(3, 3) === 'up') fail('still cut through grass with focus spent');
        refreshAll();
        if (focusButton.textContent !== 'Contagious: 0') fail('count did not drop to 0: ' + focusButton.textContent);
        Safari.pokemonGrid([]);
        releaseAll();

        (safariButton.listeners.click || []).forEach((handler) => handler());
        refreshAll();
        if (focusButton.disabled) fail('focus toggle still locked after stopping');
    }
    Safari.grid = plainGrid;
    Safari.accessibleTiles = plainAccess;
}

console.log(failures ? failures + ' FAILURE(S) (safari)' : 'safari checks passed');
if (failures) process.exitCode = 1;

// --- saved preferences: save ---------------------------------------------
console.log('');
console.log('--- saved preferences (save) ---');
{
    const saved = JSON.parse(storage.get(PREFERENCES_KEY) || '{}');
    console.log('  ' + JSON.stringify(saved));
    if (saved.isOpeningChests !== true || saved.isClearingEnemies !== false) fail('invalid saved crawler mode did not fall back to the defaults');
    if ('crawlerMode' in saved) fail('the old crawler mode key was saved');
    if (saved.safariRunsRequested !== 2) fail('safari runs not saved');
    if (saved.isSafariContagiousFocus !== true) fail('contagious focus not saved');
    if (saved.chestSettings?.epic?.priority !== 1.5) fail('invalid saved priority survived a save');
    if (saved.isFrontierRestartRunning !== false) fail('frontier switch-off not saved');
    if (typeof saved.isClickerRunning !== 'boolean' || typeof saved.isHatcheryAutoFillRunning !== 'boolean') {
        fail('toggles missing from the saved preferences');
    }
    if ('isCrawlerRunning' in saved || 'isSafariRunning' in saved) fail('a run in progress was saved');

    // The hotkey path saves too, not only the switches.
    context.App.game.gameState = GameConstants.GameState.town;
    rightClick(document.getElementById('helperClickerToggle'));
    if (JSON.parse(storage.get(PREFERENCES_KEY)).isClickerRunning !== true) fail('auto clicker switch-on not saved');
}

console.log(failures ? failures + ' FAILURE(S) (preferences)' : 'preference checks passed');
if (failures) process.exitCode = 1;

// --- crawler finish sound -------------------------------------------------
console.log('');
console.log('--- crawler finish sound ---');
{
    const crawlerButtons = [];
    const collect = (element) => { if (element.tagName === 'BUTTON') crawlerButtons.push(element); element.children.forEach(collect); };
    collect(document.getElementById('helperCrawlerPanel'));
    const crawlerButton = crawlerButtons.find((button) => /crawler|Stop \(/i.test(button.textContent));
    const press = () => (crawlerButton.listeners.click || []).forEach((handler) => handler());
    context.App.game.gameState = GameConstants.GameState.town;
    context.player.town = { dungeon: {} };

    // The last attempt ending on its own plays the sound.
    const soundsBefore = doneSoundsPlayed;
    press();
    context.DungeonRunner.dungeonFinished(true);
    context.DungeonRunner.dungeonFinished(false);
    console.log('  all attempts done -> BUTTON "' + crawlerButton.textContent + '", sounds ' + (doneSoundsPlayed - soundsBefore));
    if (doneSoundsPlayed - soundsBefore !== 1) fail('no sound when the crawler finished its attempts');

    // Stopping it by hand is not worth a sound.
    press();
    press();
    console.log('  stopped by hand   -> BUTTON "' + crawlerButton.textContent + '", sounds ' + (doneSoundsPlayed - soundsBefore));
    if (doneSoundsPlayed - soundsBefore !== 1) fail('played the sound for a stop the player asked for');
}

console.log(failures ? failures + ' FAILURE(S) (crawler sound)' : 'crawler sound checks passed');
if (failures) process.exitCode = 1;

// --- safari hotkey --------------------------------------------------------
console.log('');
console.log('--- safari hotkey ---');
{
    const pressKey = (key, target) => keydownHandlers.forEach((handler) => handler({
        key, target: target ?? document.documentElement, preventDefault: () => {},
    }));
    const button = document.getElementById('helperSafariToggle');
    const runsBox = document.getElementById('helperSafariRuns');
    const notifiedBefore = notifications.length;
    const feesBefore = safariFeesPaid;
    Safari.queue.slice().forEach((direction) => Safari.stop(direction));

    // Anywhere but the safari screen, V does nothing at all.
    context.App.game.gameState = GameConstants.GameState.town;
    Safari.inProgress(false);
    pressKey('v');
    console.log('  V in a town -> BUTTON "' + button.textContent + '", notifications ' + (notifications.length - notifiedBefore));
    if (/^Stop/.test(button.textContent)) fail('V started auto safari outside the safari screen');
    if (notifications.length !== notifiedBefore) fail('V outside the safari screen still showed a notification');

    // On the entrance screen, V starts and pays, even with the runs box focused
    // and a new count typed but not yet committed.
    context.App.game.gameState = GameConstants.GameState.safari;
    safariModalState = 'show';
    runsBox.value = '3';
    pressKey('v', runsBox);
    console.log('  V on the entrance, runs box says 3 -> fees paid ' + (safariFeesPaid - feesBefore) + ', BUTTON "' + button.textContent + '"');
    if (safariFeesPaid - feesBefore !== 1) fail('V on the entrance screen did not start a run');
    if (button.textContent !== 'Stop auto safari (run 1 of 3)') fail('V ignored the typed run count: ' + button.textContent);

    // And V again stops it.
    pressKey('v');
    if (/^Stop/.test(button.textContent)) fail('V did not stop auto safari');
}

console.log(failures ? failures + ' FAILURE(S) (safari hotkey)' : 'safari hotkey checks passed');
if (failures) process.exitCode = 1;

// --- auto mining ----------------------------------------------------------
console.log('');
console.log('--- auto mining ---');
{
    // The clicker shares the 50ms tick; both run, only mining acts here.
    const miningTick = () => miningHandlers.forEach((handler) => handler());
    const miningCell = document.getElementById('helperMiningToggle');
    context.App.game.gameState = GameConstants.GameState.town;

    if (!miningCell) {
        fail('no auto mining toggle in the Helper card');
    } else {
        console.log('  toggle "' + miningCell.textContent + '" (' + toggleState(miningCell) + ')');

        // Off by default: nothing happens.
        miningTick();
        if (miningActions.length) fail('mined while switched off');

        rightClick(miningCell);
        if (toggleState(miningCell) !== 'On') fail('right click did not turn auto mining on');

        // Nothing revealed yet, so it surveys first.
        miningTick();
        console.log('  nothing seen      -> ' + miningActions.join(', '));
        if (miningActions[0] !== 'survey 0,0') fail('did not survey an untouched mine: ' + miningActions.join(','));

        // With a survey box up, the hammer works inside it.
        miningActions.length = 0;
        mine.grid[7].survey = 3;
        mine.grid[7].surveyRewardID = 0;
        miningTick();
        console.log('  survey box at 2,1 -> ' + miningActions.join(', '));
        if (!/^hammer [123],1$/.test(miningActions[0])) fail('hammer went outside the survey box: ' + miningActions.join(','));

        // An exposed item is dug out before anything else, and with the tool
        // that takes the most layers off the item itself.
        miningActions.length = 0;
        mine.grid[7].survey = -1;
        mine.grid.forEach((tile) => { tile.layerDepth = 2; });
        mine.grid[7].layerDepth = 0;
        miningTick();
        console.log('  one tile left     -> ' + miningActions.join(', '));
        if (miningActions[0] !== 'chisel 1,1') fail('did not chisel the item tile still covered: ' + miningActions.join(','));

        // Two of its tiles under one hammer beat the chisel's two layers on one.
        miningActions.length = 0;
        mine.grid[11] = makeMineTile(2, mine.grid[6].reward);
        mine.grid[12] = makeMineTile(2, mine.grid[6].reward);
        mine.grid[6].layerDepth = 2;
        miningTick();
        console.log('  two tiles left    -> ' + miningActions.join(', '));
        if (!miningActions[0]?.startsWith('hammer')) fail('chiselled where one hammer covered both tiles: ' + miningActions.join(','));

        // Surveying waits until nothing is exposed.
        miningActions.length = 0;
        mine.grid[3].survey = -1;
        miningTick();
        if (miningActions[0]?.startsWith('survey')) fail('surveyed while an item was still exposed');
        mine.grid[11] = makeMineTile(2, undefined);
        mine.grid[12] = makeMineTile(2, undefined);

        // Chisel out of durability: the hammer digs instead.
        miningActions.length = 0;
        toolDurability[0] = 0;
        miningTick();
        console.log('  chisel worn out   -> ' + miningActions.join(', '));
        if (!miningActions[0]?.startsWith('hammer')) fail('idled while the hammer was still usable: ' + miningActions.join(','));
        toolDurability[0] = 1;

        // Deep rock with nothing within the bomb's two layers: bomb away.
        miningActions.length = 0;
        mine.grid.forEach((tile) => { tile.layerDepth = 4; });
        // Survey tool worn out, so the survey step cannot take this tick.
        toolDurability[3] = 0;
        miningTick();
        console.log('  all rock deep     -> ' + miningActions.join(', '));
        if (miningActions[0] !== 'bomb 0,0') fail('did not bomb deep rock: ' + miningActions.join(','));

        // One bomb hit could finish the item now, so the bomb is off the table.
        miningActions.length = 0;
        mine.grid[6].layerDepth = 2;
        mine.grid[7].layerDepth = 1;
        miningTick();
        console.log('  item within reach -> ' + miningActions.join(', '));
        if (miningActions[0]?.startsWith('bomb')) fail('bombed an item it could finish: ' + miningActions.join(','));

        // Its last covered tile is dug by hand, then the bomb is safe again.
        miningActions.length = 0;
        mine.grid[6].layerDepth = 0;
        mine.grid[7].layerDepth = 0;
        mine.grid[6].reward.rewarded = true;
        miningTick();
        console.log('  item collected    -> ' + miningActions.join(', '));
        if (miningActions[0] !== 'bomb 0,0') fail('did not go back to bombing: ' + miningActions.join(','));
        toolDurability[3] = 1;
        resetMine();
        mine.grid.forEach((tile) => { tile.layerDepth = 2; });

        // A full battery is spent before digging.
        miningActions.length = 0;
        mineCanDischarge = true;
        miningTick();
        console.log('  battery full      -> discharges ' + mineDischarges + ', tools ' + miningActions.length);
        if (mineDischarges !== 1) fail('did not discharge a full battery');
        if (miningActions.length) fail('dug on the same tick as the discharge');
        mineCanDischarge = false;

        // Undiscovered, completed or emptied mines are left alone.
        miningActions.length = 0;
        mine.timeUntilDiscovery = 10;
        miningTick();
        mine.timeUntilDiscovery = 0;
        mine.completed = true;
        miningTick();
        mine.completed = false;
        mine.itemsFound = 1;
        miningTick();
        mine.itemsFound = 0;
        console.log('  not diggable      -> tools ' + miningActions.length);
        if (miningActions.length) fail('mined a mine that cannot be dug: ' + miningActions.join(','));

        // The saved preferences carry the toggle.
        refreshHandlers.forEach((handler) => handler());
        if (JSON.parse(storage.get(PREFERENCES_KEY)).isMiningRunning !== true) fail('auto mining was not saved');
        rightClick(miningCell);
    }
}

console.log(failures ? failures + ' FAILURE(S) (auto mining)' : 'auto mining checks passed');
if (failures) process.exitCode = 1;

// --- auto farm ------------------------------------------------------------
console.log('');
console.log('--- auto farm ---');

const farmTick = () => farmHandlers.forEach((handler) => handler());
const refresh = () => refreshHandlers.forEach((handler) => handler());
const pick = (select, value) => {
    select.value = String(value);
    (select.listeners.change || []).forEach((handler) => handler());
};
const press = (button) => (button.listeners.click || []).forEach((handler) => handler());
const planted = () => farming.plotList
    .map((plot, index) => (plot.isEmpty() ? null : index))
    .filter((index) => index !== null);
const ripenAll = () => farming.plotList.forEach((plot) => {
    if (!plot.isEmpty()) plot._stage = PlotStage.Berry;
});
const optionLabels = (select) => select.children.map((option) => option.textContent);
const goal = (mode) => press(document.getElementById('helperFarmGoal-' + mode));
// Shown unless it or something holding it is hidden. Only display:none with
// !important counts: the rows are d-flex, which beats anything weaker.
const isShown = (id) => {
    let element = document.getElementById(id);
    while (element) {
        if (element.style.display === 'none' && element.style.priorities.display === 'important') return false;
        element = element.parentNode;
    }
    return true;
};
const FARM_ROW_IDS = ['helperFarmSingleBerry', 'helperFarmSetup', 'helperFarmLayoutFormation', 'helperFarmLayoutBerry',
    'helperFarmSweet', 'helperFarmSpins', 'helperFarmMutationBerry', 'helperFarmMutationFormation'];
const shownRows = () => FARM_ROW_IDS.filter(isShown).map((id) => id.replace('helperFarm', '')).join(',') || 'none';
const farmPreviewCells = () => {
    const cells = [];
    const walk = (element) => {
        if (element.tagName === 'TD') cells.push(element);
        element.children.forEach(walk);
    };
    walk(document.getElementById('helperFarmView'));
    return cells;
};
const drawnBerries = () => farmPreviewCells().map((cell) => {
    const image = cell.children.find((child) => child.tagName === 'IMG');
    return image && image.style.display !== 'none' ? image.alt : '.';
});
const farmPlotNoteFor = (index) => farmPreviewCells()[index].children.find((child) => child.tagName === 'DIV')?.textContent;
const counted = (names) => names.reduce((totals, name) => {
    if (name !== '.') totals[name] = (totals[name] ?? 0) + 1;
    return totals;
}, {});
const stopIfRunning = () => {
    if (document.getElementById('helperFarmToggle')?.textContent === 'Stop') press(document.getElementById('helperFarmToggle'));
};

{
    const singleSelect = document.getElementById('helperFarmSingleBerry');
    const presetSelect = document.getElementById('helperFarmSetup');
    const formationSelect = document.getElementById('helperFarmLayoutFormation');
    const targetSelect = document.getElementById('helperFarmLayoutBerry');
    const mutationBerrySelect = document.getElementById('helperFarmMutationBerry');
    const mutationSelect = document.getElementById('helperFarmMutationFormation');
    const sweetSelect = document.getElementById('helperFarmSweet');
    const spinsInput = document.getElementById('helperFarmSpins');
    const toggleButton = document.getElementById('helperFarmToggle');
    const plantButton = document.getElementById('helperFarmPlant');
    const replantButton = document.getElementById('helperFarmReplant');
    const catchButton = document.getElementById('helperFarmCatch');
    const status = document.getElementById('helperFarmStatus');

    if (!singleSelect || !toggleButton) {
        fail('no Auto tab in the farm modal');
    } else {
        const tabLinks = farmTabList.children.map((child) => child.textContent);
        console.log('  farm tabs         -> ' + tabLinks.filter(Boolean).join(', '));
        if (tabLinks[tabLinks.length - 2] !== 'Auto') fail('the Auto tab is not the last tab: ' + tabLinks.join(','));

        // Square plots of one fixed size, whatever they hold, centred; buttons to the right.
        const cells = farmPreviewCells();
        const previewTable = cells[0]?.parentNode?.parentNode?.parentNode;
        if (!previewTable?.classList.contains('mx-auto')) fail('the preview grid is not centred');
        if (!toggleButton.parentNode.classList.contains('justify-content-end')) fail('the buttons are not kept to the right');
        const sizes = [...new Set(cells.map((cell) => cell.style.width + 'x' + cell.style.height))];
        console.log('  preview cells     -> ' + cells.length + ' at ' + sizes.join(', '));
        if (cells.length !== 25) fail('the preview is not a 5x5 grid: ' + cells.length);
        if (sizes.length !== 1 || !/^(\d+px)x\1$/.test(sizes[0])) fail('preview plots are not one fixed square size: ' + sizes.join(','));

        // Goals are tabs, each opening a panel with only its own choices.
        const goalTabs = ['single', 'layout', 'alcremie', 'mutation', 'farmPoints']
            .map((mode) => document.getElementById('helperFarmGoal-' + mode))
            .filter(Boolean);
        const activeGoal = () => goalTabs.find((link) => link.classList.contains('active'))?.textContent;
        console.log('  goal tabs         -> ' + goalTabs.map((link) => link.textContent).join(', ') + ' (active ' + activeGoal() + ')');
        if (goalTabs.length !== 4) fail('wants four goal tabs, Farm Points gone: ' + goalTabs.map((link) => link.textContent).join(','));
        if (activeGoal() !== 'Farm a berry') fail('"Farm a berry" is not the goal a first visit gets');
        const expectedRows = {
            single: 'SingleBerry', layout: 'Setup,LayoutFormation,LayoutBerry', alcremie: 'Sweet,Spins', mutation: 'MutationBerry,MutationFormation',
        };
        Object.keys(expectedRows).forEach((mode) => {
            goal(mode);
            if (mode === 'layout') pick(presetSelect, 'harvest');
            refresh();
            console.log('  ' + (mode + ' panel').padEnd(18) + '-> ' + shownRows());
            if (shownRows() !== expectedRows[mode]) fail(mode + ' shows ' + shownRows() + ', wants ' + expectedRows[mode]);
        });
        // A setup with no room for the player's berry shows no berry row at all.
        goal('layout');
        pick(presetSelect, 'evGains');
        refresh();
        console.log('  EV Gains panel    -> ' + shownRows());
        if (isShown('helperFarmLayoutBerry')) fail('EV Gains shows a berry row it has no use for');

        // Farm a berry: every plot, picked when ripe and planted again.
        resetFarm();
        goal('single');
        pick(singleSelect, BerryType.Cheri);
        press(toggleButton);
        farmTick();
        console.log('  farm Cheri        -> ' + planted().length + ' plots, "' + status.textContent + '"');
        if (planted().length !== 25) fail('did not fill every plot: ' + farmActions.join(','));
        farmActions.length = 0;
        farming.plotList[7]._stage = PlotStage.Berry;
        farmTick();
        farmTick();
        console.log('  one ripe          -> ' + farmActions.join(', '));
        if (farmActions.join(',') !== 'harvest 7 Cheri,plant 7 Cheri') fail('did not harvest and replant: ' + farmActions.join(','));

        // Browsing other goals while it runs changes nothing until Stop and Start.
        goal('layout');
        pick(presetSelect, 'harvest');
        pick(formationSelect, 'Passho + Petaya');
        pick(targetSelect, BerryType.Aguav);
        goal('single');
        pick(singleSelect, BerryType.Chesto);
        goal('layout');
        refresh();
        farmActions.length = 0;
        farming.plotList[8]._stage = PlotStage.Berry;
        farmTick();
        farmTick();
        const running = JSON.parse(storage.get(PREFERENCES_KEY)).farmRun;
        console.log('  tabs changed      -> ' + farmActions.join(', ') + ', grid ' + JSON.stringify(counted(drawnBerries())));
        console.log('                       "' + status.textContent + '"');
        if (farmActions.join(',') !== 'harvest 8 Cheri,plant 8 Cheri') fail('a tab change reached the running farm: ' + farmActions.join(','));
        if (counted(drawnBerries()).Cheri !== 25) fail('the grid stopped showing the run: ' + JSON.stringify(counted(drawnBerries())));
        if (!status.textContent.includes('Stop, then Start')) fail('did not say how to switch: ' + status.textContent);
        if (running?.mode !== 'single' || running?.singleBerry !== BerryType.Cheri) fail('the run was not saved as started: ' + JSON.stringify(running));

        // Stop and Start, and the setup picked in the tab takes over.
        press(toggleButton);
        resetFarm();
        press(toggleButton);
        farmTick();
        console.log('  stop, start       -> ' + farmActions.join(', '));
        if (!farmActions.includes('plant 0 Petaya') || farmActions.some((action) => action.endsWith('Cheri'))) {
            fail('Start did not plant the setup picked in the tab: ' + farmActions.join(','));
        }
        press(toggleButton);
        goal('single');
        pick(singleSelect, BerryType.Cheri);

        // Layout: the setups the brief names, offered while their berries are unlocked.
        goal('layout');
        refresh();
        console.log('  setups            -> ' + optionLabels(presetSelect).join(', '));
        ['Growth', 'Harvest', 'Wacan-Passho Handoff', 'Wandering Pokémon', 'Roaming Pokémon', 'Egg Step Gain', 'EV Gains', 'Colbur Nonsense', 'Infinite Farm']
            .forEach((label) => { if (!optionLabels(presetSelect).includes(label)) fail('setup missing: ' + label); });
        farming.unlockedBerries[BerryType.Roseli](false);
        refresh();
        if (optionLabels(presetSelect).includes('Wandering Pokémon')) fail('offered Wandering Pokémon without Roseli');
        farming.unlockedBerries[BerryType.Roseli](true);

        // Growth: Wacan around the berry and Lum at the middle of each edge, centred
        // unless the berry is already growing somewhere, then built around that.
        resetFarm();
        pick(presetSelect, 'growth');
        pick(targetSelect, BerryType.Aguav);
        pick(formationSelect, 'Wacan + Lum around the berry');
        refresh();
        const growthCentred = drawnBerries();
        console.log('  growth, centred   -> ' + JSON.stringify(counted(growthCentred)) + ', Aguav at ' + growthCentred.indexOf('Aguav'));
        if (growthCentred.indexOf('Aguav') !== 12 || counted(growthCentred).Wacan !== 8 || counted(growthCentred).Lum !== 4) fail('Growth is not centred');
        Object.assign(farming.plotList[0], { berry: BerryType.Aguav, _stage: PlotStage.Sprout });
        refresh();
        const growthCorner = drawnBerries();
        console.log('  growth, corner    -> ' + JSON.stringify(counted(growthCorner)) + ', Aguav at ' + growthCorner.indexOf('Aguav'));
        if (growthCorner[0] !== 'Aguav' || counted(growthCorner).Wacan !== 3 || counted(growthCorner).Lum !== 2) fail('Growth is not built around plot 0');
        resetFarm();

        // Harvest: the slowest berry in the formation goes in first.
        resetFarm();
        pick(presetSelect, 'harvest');
        pick(formationSelect, 'Passho + Petaya');
        pick(targetSelect, BerryType.Aguav);
        refresh();
        console.log('  harvest preview   -> ' + JSON.stringify(counted(drawnBerries())));
        press(toggleButton);
        farmTick();
        console.log('  harvest, 1st tick -> ' + JSON.stringify(counted(farmActions.map((action) => action.split(' ')[2]))));
        // The ring is staggered, slowest first; the berry it is all for goes in at once.
        const firstPlanted = counted(farmActions.map((action) => action.split(' ')[2]));
        if (firstPlanted.Petaya !== 1 || firstPlanted.Aguav !== 10 || firstPlanted.Passho) fail('wrong first planting: ' + farmActions.join(','));
        press(toggleButton);

        // Setups are only started with enough of their own berries.
        resetFarm();
        farming.berryInventory[BerryType.Passho](3);
        refresh();
        console.log('  3 Passho          -> button ' + (toggleButton.disabled ? 'off' : 'on') + ', "' + status.textContent + '"');
        if (!toggleButton.disabled || !status.textContent.includes('Passho 3/14')) fail('started short of Passho: ' + status.textContent);
        farming.berryInventory[BerryType.Passho](1000);

        // Wanderers: a parasite attractor gets the Babiri formations, others do not.
        pick(presetSelect, 'wandering');
        pick(targetSelect, BerryType.Passho);
        refresh();
        const plainFormations = optionLabels(formationSelect);
        pick(targetSelect, BerryType.Kebia);
        refresh();
        const parasiteFormations = optionLabels(formationSelect);
        console.log('  wanderers, Passho -> ' + plainFormations.join(' / '));
        console.log('  wanderers, Kebia  -> ' + parasiteFormations.join(' / '));
        if (plainFormations.some((label) => label.includes('Babiri'))) fail('offered Babiri formations for Passho');
        if (!parasiteFormations.length || parasiteFormations.some((label) => !label.includes('Babiri'))) fail('Kebia was not kept to the Babiri formations');

        // Infinite Farm: the aura to keep, from the berries whose aura reaches past the farm.
        pick(presetSelect, 'infinite');
        refresh();
        const auraChoices = optionLabels(targetSelect);
        console.log('  infinite auras    -> ' + auraChoices.join(', '));
        if (!auraChoices.includes('Chople — egg steps')) fail('Chople is not offered as an aura: ' + auraChoices.join(','));
        if (auraChoices.some((label) => /^(Chilan|Micle|Lum|Passho)/.test(label))) fail('offered a berry whose aura is not worth keeping');

        // Held berries are picked just before they wither, not while they are only ripe.
        resetFarm();
        pick(presetSelect, 'evGains');
        pick(formationSelect, 'Rowap + Lum');
        press(toggleButton);
        farmTick();
        ripenAll();
        farmActions.length = 0;
        farmTick();
        if (farmActions.some((action) => action.startsWith('harvest'))) fail('harvested a held plot that is only ripe: ' + farmActions.join(','));
        // Rowap goes in first; Lum waits its turn, being the quicker grower.
        farming.plotList[0]._witherIn = 5;
        farmTick();
        farmTick();
        console.log('  about to wither   -> ' + farmActions.join(', '));
        if (farmActions[0] !== 'harvest 0 Rowap' || farmActions[1] !== 'plant 0 Rowap') fail('did not pick and replant a plot about to wither: ' + farmActions.join(','));
        stopIfRunning();

        // Replant off: each plot planted once, picked, left empty, and the run ends.
        resetFarm();
        goal('single');
        pick(singleSelect, BerryType.Cheri);
        press(replantButton);
        press(toggleButton);
        farmTick();
        ripenAll();
        farmActions.length = 0;
        const soundsBefore = doneSoundsPlayed;
        farmTick();
        farmTick();
        console.log('  replant off       -> ' + planted().length + ' left planted, BUTTON "' + toggleButton.textContent + '"');
        if (planted().length) fail('replanted with replanting off');
        if (toggleButton.textContent !== 'Start' || doneSoundsPlayed === soundsBefore) fail('did not finish when every plot was picked');
        press(replantButton);

        // Wanderers are caught whether or not a layout is running, until turned off.
        stopIfRunning();
        resetFarm();
        farming.plotList[3].wanderer = 'Scyther';
        farmTick();
        console.log('  wanderer          -> ' + farmActions.join(', ') + ' (' + catchButton.textContent + ')');
        if (farmActions[0] !== 'catch 3 Scyther') fail('did not catch a wanderer');
        press(catchButton);
        farmActions.length = 0;
        farming.plotList[3].wanderer = 'Pineco';
        farmTick();
        if (farmActions.length) fail('caught a wanderer with catching off');
        press(catchButton);
        farming.plotList[3].wanderer = null;

        // Mutation: one list of formations, across every locked berry the game allows.
        stopIfRunning();
        resetFarm();
        farming.unlockedBerries[BerryType.Kee](false);
        farming.unlockedBerries[BerryType.Coba](false);
        farming.unlockedBerries[BerryType.Enigma](false);
        goal('mutation');
        refresh();
        const mutationBerries = optionLabels(mutationBerrySelect);
        console.log('  mutation berries  -> ' + mutationBerries.join(', '));
        if (mutationBerries.join(',') !== 'Kee,Enigma') fail('wants the locked berries with a formation, Kee and Enigma: ' + mutationBerries.join(','));
        pick(mutationBerrySelect, BerryType.Kee);
        refresh();
        const keeFormations = optionLabels(mutationSelect);
        console.log('  Kee formations    -> ' + keeFormations.join(' / '));
        if (keeFormations.join(',') !== 'Kee Mutation,Kee Mutation w/ Kebia') fail('Kee\'s wiki formations are not its list: ' + keeFormations.join(','));

        // Enigma: the four berries the game asks of this player, on all four sides.
        pick(mutationBerrySelect, BerryType.Enigma);
        refresh();
        const enigmaLabel = optionLabels(mutationSelect)[0];
        console.log('  Enigma formation  -> ' + enigmaLabel);
        if (enigmaLabel !== 'Pomeg north, Kelpsy west, Qualot east, Hondew south') fail('Enigma\'s berries were not shown: ' + enigmaLabel);
        const enigmaDrawn = drawnBerries();
        const enigmaSites = farmPreviewCells().map((cell, index) => (cell.style.backgroundColor ? index : null)).filter((index) => index !== null);
        const sidesOk = enigmaSites.length > 0 && enigmaSites.every((site) => enigmaDrawn[site - 5] === 'Pomeg'
            && enigmaDrawn[site - 1] === 'Kelpsy' && enigmaDrawn[site + 1] === 'Qualot' && enigmaDrawn[site + 5] === 'Hondew');
        console.log('  enigma sites      -> plots ' + enigmaSites.join(', '));
        if (!sidesOk) fail('an Enigma site lacks one of its four sides');

        // Mulch: off, nothing goes down even on a ripe formation.
        if (!isShown('helperFarmMulch')) fail('the mulch toggle is not in the Mutation panel');
        pick(mutationBerrySelect, BerryType.Kee);
        pick(mutationSelect, 'Kee Mutation');
        resetFarm();
        press(document.getElementById('helperFarmMulch'));
        press(toggleButton);
        farmTick();
        ripenAll();
        farmTick();
        if (farmActions.some((action) => action.startsWith('mulch'))) fail('mulched with mulching turned off: ' + farmActions.join(','));
        press(toggleButton);
        press(document.getElementById('helperFarmMulch'));

        // Mulch: one at a time on the formation's sites, once the whole formation is ripe.
        pick(mutationBerrySelect, BerryType.Kee);
        pick(mutationSelect, 'Kee Mutation');
        resetFarm();
        press(toggleButton);
        farmTick();
        if (farmActions.some((action) => action.startsWith('mulch'))) fail('mulched before the formation was ripe');
        ripenAll();
        farmActions.length = 0;
        farmTick();
        const mulched = farmActions.filter((action) => action.startsWith('mulch'));
        console.log('  kee ripe          -> ' + mulched.length + ' plots mulched, ' + (mulched[0] || 'none'));
        if (mulched.length !== 17 || mulched.some((action) => !/Surprise x1$/.test(action))) fail('did not put one Surprise Mulch on each of the 17 sites');
        farmActions.length = 0;
        farmTick();
        if (farmActions.some((action) => action.startsWith('mulch'))) fail('mulched over mulch that has not run out');
        farming.plotList.forEach((plot) => { plot.mulch = -1; });
        farming.mulchList[MulchType.Surprise_Mulch](0);
        farmTick();
        if (!farmActions.some((action) => /Amaze x1$/.test(action))) fail('did not fall back to Amaze Mulch: ' + farmActions.join(','));
        farming.mulchList[MulchType.Surprise_Mulch](100);

        // Any other mutation pauses the mulch, and the run waits for it to go.
        farming.plotList.forEach((plot) => { plot.mulch = -1; });
        Object.assign(farming.plotList[1], { berry: BerryType.Kasib, _stage: PlotStage.Sprout });
        farmActions.length = 0;
        farmTick();
        if (farmActions.length) fail('touched the farm with a stray berry and removal off: ' + farmActions.join(','));
        // The toggle shovels it; once ripe, it is harvested rather than shovelled.
        const strayToggle = document.getElementById('helperFarmRemoveStray');
        if (!isShown('helperFarmRemoveStray')) fail('the stray toggle is not in the Mutation panel');
        press(strayToggle);
        farming.shovelAmt(0);
        farmTick();
        if (farmActions.length) fail('acted on an unripe stray with no shovels: ' + farmActions.join(','));
        farming.plotList[1]._stage = PlotStage.Berry;
        farmTick();
        console.log('  stray, no shovel  -> ' + farmActions.join(', '));
        if (farmActions[0] !== 'harvest 1 Kasib') fail('did not harvest the stray once it was ripe: ' + farmActions.join(','));
        farming.shovelAmt(10);
        farmTick();
        if (!farmActions.some((action) => action.startsWith('mulch'))) fail('did not mulch again once the stray was gone');
        press(strayToggle);

        // The berry appearing ends the run, even with another berry picked in the tab.
        pick(mutationBerrySelect, BerryType.Enigma);
        farming.unlockedBerries[BerryType.Kee](true);
        const soundsAtUnlock = doneSoundsPlayed;
        farmTick();
        console.log('  Kee unlocked      -> BUTTON "' + toggleButton.textContent + '", sounds ' + (doneSoundsPlayed - soundsAtUnlock));
        if (toggleButton.textContent !== 'Start' || doneSoundsPlayed === soundsAtUnlock) fail('kept going after Kee unlocked');
        farming.unlockedBerries[BerryType.Coba](true);
        farming.unlockedBerries[BerryType.Enigma](true);

        // Alcremie: one sweet, or every sweet.
        resetFarm();
        goal('alcremie');
        refresh();
        console.log('  sweets            -> ' + optionLabels(sweetSelect).join(', '));
        if (optionLabels(sweetSelect).join(',') !== 'Every sweet,' + ALCREMIE_SWEETS.join(',')) fail('the sweets on offer are wrong');
        [BerryType.Haban, BerryType.Roseli, BerryType.Lansat, BerryType.Figy].forEach((berry) => farming.berryInventory[berry](10));
        pick(sweetSelect, 1);
        pick(spinsInput, 20);
        refresh();
        console.log('  Love Sweet        -> "' + status.textContent + '"');
        if (!/^(Haban|Roseli|Lansat)/.test(status.textContent)) fail('worked on a berry Love Sweet does not need: ' + status.textContent);
        pick(sweetSelect, 4);
        refresh();
        console.log('  Flower Sweet      -> "' + status.textContent + '"');
        if (!/^(Figy|Iapapa|Liechi)/.test(status.textContent)) fail('worked on a berry Flower Sweet does not need: ' + status.textContent);
        [BerryType.Haban, BerryType.Roseli, BerryType.Lansat, BerryType.Figy].forEach((berry) => farming.berryInventory[berry](1000));
        pick(sweetSelect, -1);

        // Safe-locked plots are the player's own call.
        resetFarm();
        goal('single');
        pick(singleSelect, BerryType.Cheri);
        farming.plotList[4].isSafeLocked = true;
        press(toggleButton);
        farmTick();
        console.log('  safe-locked plot  -> ' + planted().length + ' plots');
        if (!farming.plotList[4].isEmpty()) fail('planted in a safe-locked plot');
        press(toggleButton);

        // The choices survive a reload.
        refresh();
        const saved = JSON.parse(storage.get(PREFERENCES_KEY));
        const wanted = { farmMode: 'single', farmSingleBerry: BerryType.Cheri, isFarmReplanting: true, isWandererCatching: true, alcremieSweet: -1 };
        Object.keys(wanted).forEach((key) => {
            if (saved[key] !== wanted[key]) fail(key + ' was saved as ' + JSON.stringify(saved[key]));
        });
    }
}

console.log(failures ? failures + ' FAILURE(S) (auto farm)' : 'auto farm checks passed');
if (failures) process.exitCode = 1;

// --- real save ------------------------------------------------------------
// The newest export in test/, so dropping in a fresh one is all it takes. It is
// gitignored, so this section is skipped, not failed, where there is none.
console.log('');
console.log('--- real save ---');
{
    const path = require('path');
    const saveDirectory = path.join(__dirname, 'test');
    const saveName = fs.existsSync(saveDirectory)
        ? fs.readdirSync(saveDirectory)
            .filter((name) => name.endsWith('.txt'))
            .sort((left, right) => fs.statSync(path.join(saveDirectory, right)).mtimeMs
                - fs.statSync(path.join(saveDirectory, left)).mtimeMs)[0]
        : null;

    if (!saveName) {
        console.log('  no save in test/ — skipped');
    } else {
        const exported = JSON.parse(Buffer.from(fs.readFileSync(path.join(saveDirectory, saveName), 'utf8').trim(), 'base64').toString('utf8'));
        const saved = exported.save;
        console.log('  ' + saveName);

        const berrySelect = document.getElementById('helperFarmMutationBerry');
        const formationSelect = document.getElementById('helperFarmMutationFormation');
        const sweetSelect = document.getElementById('helperFarmSweet');
        const spinsInput = document.getElementById('helperFarmSpins');
        const toggleButton = document.getElementById('helperFarmToggle');
        const status = document.getElementById('helperFarmStatus');

        // The farm as the save has it.
        stopIfRunning();
        resetFarm();
        saved.farming.berryInventory.forEach((amount, berry) => farming.berryInventory[berry](amount));
        saved.farming.unlockedBerries.forEach((isUnlocked, berry) => farming.unlockedBerries[berry](!!isUnlocked));
        saved.farming.mulchList.forEach((amount, mulch) => farming.mulchList[mulch]?.(amount));
        farming.shovelAmt(saved.farming.shovelAmt);
        saved.farming.plotList.forEach((plot, index) => {
            Object.assign(farming.plotList[index], { isUnlocked: plot.isUnlocked, isSafeLocked: plot.isSafeLocked, berry: plot.berry });
        });
        const locked = BERRY_NAMES.filter((name) => !farming.unlockedBerries[BerryType[name]]());
        console.log('  locked berries    -> ' + locked.join(', '));

        // getReqs, as SeededRand and Farming.getGeneration have it: seeded from the
        // trainer id, drawing from gen 3 and 4 less the parasites and Babiri.
        let seededState = Math.abs(+exported.player.trainerId);
        const seededNext = () => {
            seededState ^= seededState << 13;
            seededState ^= seededState >> 17;
            seededState ^= seededState << 5;
            seededState = Math.abs(seededState * 987654321) % (2 ** 32 - 1);
            return seededState / (2 ** 32 - 1);
        };
        const enigmaPool = [];
        for (let berry = 20; berry < 54; berry++) {
            if (!['Occa', 'Kebia', 'Colbur', 'Babiri'].includes(BerryType[berry])) enigmaPool.push(berry);
        }
        enigmaReqs = [0, 1, 2, 3].map(() => enigmaPool[Math.floor(enigmaPool.length * seededNext())]);

        // The mutations that make this save's locked berries, gated the way
        // their unlocked getters gate them.
        const questEnded = (name) => saved.quests.questLines.some((line) => line.name === name && line.state === 2);
        const allUnlocked = (berries) => berries.every((berry) => farming.unlockedBerries[berry]());
        farming.mutations = [
            { mutatedBerry: BerryType.Kee, unlocked: allUnlocked([BerryType.Liechi, BerryType.Ganlon]) },
            { mutatedBerry: BerryType.Maranga, unlocked: allUnlocked([BerryType.Salac, BerryType.Petaya]) },
            { mutatedBerry: BerryType.Apicot, unlocked: allUnlocked([BerryType.Chilan]) && questEnded('A New World') },
            { mutatedBerry: BerryType.Lansat, unlocked: allUnlocked([BerryType.Roseli]) && questEnded('A New World') },
            { mutatedBerry: BerryType.Enigma, unlocked: allUnlocked(enigmaReqs) },
            { mutatedBerry: BerryType.Hopo, unlocked: allUnlocked([BerryType.Lansat, BerryType.Apicot, BerryType.Micle,
                BerryType.Custap, BerryType.Jaboca, BerryType.Rowap]) },
        ];

        goal('mutation');
        refresh();
        const offered = optionLabels(berrySelect);
        console.log('  mutation berries  -> ' + offered.join(', '));
        ['Kee', 'Maranga', 'Apicot', 'Lansat'].forEach((name) => {
            if (!offered.includes(name)) fail('the save can mutate ' + name + ', but it was not offered');
        });
        if (offered.includes('Hopo')) fail('offered Hopo, whose field needs berries this save has not got');

        // Each berry's formations, and whether the save can start them.
        offered.forEach((name) => {
            pick(berrySelect, BerryType[name]);
            refresh();
            optionLabels(formationSelect).forEach((label) => {
                pick(formationSelect, label);
                refresh();
                console.log('  ' + (name + ': ' + label).slice(0, 60).padEnd(60) + ' -> ' + (toggleButton.disabled ? 'off' : 'on')
                    + (toggleButton.disabled ? ', ' + status.textContent : ''));
            });
        });

        // Kee: the wiki's formation fits the Liechi this save has.
        pick(berrySelect, BerryType.Kee);
        pick(formationSelect, 'Kee Mutation');
        refresh();
        if (toggleButton.disabled) fail('the wiki Kee formation was blocked: ' + status.textContent);

        // Run it on this save's mulch and shovels. Mulch goes down only while the
        // formation is whole, so any other mutation pauses it, and the toggle
        // shovels the stray berry away so it can carry on.
        const strayButton = document.getElementById('helperFarmRemoveStray');
        const surpriseBefore = farming.mulchList[MulchType.Surprise_Mulch]();
        const shovelsBefore = farming.shovelAmt();
        resetFarm();
        press(toggleButton);
        farmTick();
        ripenAll();
        farmTick();
        const firstMulch = farmActions.filter((action) => action.startsWith('mulch')).length;
        console.log('  Kee run, ripe     -> ' + firstMulch + ' mulched, Surprise ' + surpriseBefore + ' -> ' + farming.mulchList[MulchType.Surprise_Mulch]());

        farming.plotList.forEach((plot) => { plot.mulch = -1; });
        Object.assign(farming.plotList[1], { berry: BerryType.Kasib, _stage: PlotStage.Sprout });
        farmActions.length = 0;
        farmTick();
        refresh();
        console.log('  stray Kasib       -> ' + (farmActions.join(', ') || 'nothing') + ', "' + status.textContent + '"');
        if (farmActions.some((action) => action.startsWith('mulch'))) fail('kept mulching with a stray berry in the formation');
        if (!status.textContent.includes('Kasib')) fail('did not say what paused the mulch: ' + status.textContent);

        if (strayButton.textContent.endsWith('ON')) press(strayButton);
        press(strayButton);
        farmActions.length = 0;
        farmTick();
        farmTick();
        console.log('  remove: ON        -> ' + farmActions.filter((action) => !action.startsWith('mulch')).join(', ')
            + ', shovels ' + shovelsBefore + ' -> ' + farming.shovelAmt()
            + ', ' + farmActions.filter((action) => action.startsWith('mulch')).length + ' mulched again');
        if (!farmActions.includes('shovel 1 Kasib')) fail('the toggle did not shovel the stray Kasib: ' + farmActions.join(','));
        if (farming.shovelAmt() !== shovelsBefore - 1) fail('removing one stray used ' + (shovelsBefore - farming.shovelAmt()) + ' shovels');
        press(strayButton);

        // With mulching off, the ripe formation is left as it is.
        const mulchButton = document.getElementById('helperFarmMulch');
        press(mulchButton);
        farming.plotList.forEach((plot) => { plot.mulch = -1; });
        const surpriseNow = farming.mulchList[MulchType.Surprise_Mulch]();
        farmActions.length = 0;
        farmTick();
        console.log('  mulch: OFF        -> ' + (farmActions.join(', ') || 'nothing') + ', Surprise ' + surpriseNow + ' -> '
            + farming.mulchList[MulchType.Surprise_Mulch]());
        if (farmActions.some((action) => action.startsWith('mulch'))) fail('mulched with mulching turned off');
        press(mulchButton);
        stopIfRunning();
        resetFarm();

        // Growth around a berry that has only just mutated in: none in the bag, one
        // on the field. The setup is built where it stands, and it is left there.
        goal('layout');
        const setupSelect = document.getElementById('helperFarmSetup');
        const layoutFormationSelect = document.getElementById('helperFarmLayoutFormation');
        const layoutBerrySelect = document.getElementById('helperFarmLayoutBerry');
        stopIfRunning();
        resetFarm();
        const lansatWasUnlocked = farming.unlockedBerries[BerryType.Lansat]();
        const lansatBefore = farming.berryInventory[BerryType.Lansat]();
        farming.unlockedBerries[BerryType.Lansat](true);
        farming.berryInventory[BerryType.Lansat](0);
        Object.assign(farming.plotList[7], { berry: BerryType.Lansat, _stage: PlotStage.Sprout });
        pick(setupSelect, 'growth');
        pick(layoutBerrySelect, BerryType.Lansat);
        pick(layoutFormationSelect, 'Wacan + Lum around the berry');
        refresh();
        const grown = drawnBerries();
        console.log('  growth            -> ' + optionLabels(layoutFormationSelect).join(' / '));
        console.log('  Lansat at plot 7  -> button ' + (toggleButton.disabled ? 'off' : 'on') + ', ' + JSON.stringify(counted(grown))
            + ', "' + status.textContent + '"');
        if (toggleButton.disabled) fail('Growth was blocked around the Lansat on the field: ' + status.textContent);
        if (grown[7] !== 'Lansat' || counted(grown).Wacan !== 8 || counted(grown).Lum !== 3) fail('Growth was not built around plot 7: ' + grown.join(','));
        press(toggleButton);
        farmTick();
        console.log('  first tick        -> ' + farmActions.join(', '));
        if (farmActions.some((action) => / 7 /.test(action))) fail('touched the Lansat it was meant to grow: ' + farmActions.join(','));
        if (farmPlotNoteFor(7) === 'none left' || status.textContent.includes('Waiting for Lansat')) fail('waited on a Lansat that is already planted');
        stopIfRunning();

        // Then harvest it under Passho, still where it stands.
        pick(setupSelect, 'harvest');
        pick(layoutBerrySelect, BerryType.Lansat);
        pick(layoutFormationSelect, 'Passho around the berry');
        refresh();
        const harvestRing = drawnBerries();
        console.log('  Passho around     -> ' + JSON.stringify(counted(harvestRing)) + ', plot 7 ' + harvestRing[7]);
        if (harvestRing[7] !== 'Lansat' || counted(harvestRing).Passho !== 8) fail('Passho is not around the Lansat: ' + harvestRing.join(','));
        resetFarm();
        farming.unlockedBerries[BerryType.Lansat](lansatWasUnlocked);
        farming.berryInventory[BerryType.Lansat](lansatBefore);

        goal('alcremie');
        pick(spinsInput, 9);
        [-1, 1, 4].forEach((sweet) => {
            pick(sweetSelect, sweet);
            refresh();
            const name = sweet === -1 ? 'every sweet' : ALCREMIE_SWEETS[sweet].toLowerCase();
            console.log('  ' + name.padEnd(17) + '-> button ' + (toggleButton.disabled ? 'off' : 'on') + ', "' + status.textContent + '"');
            if (status.textContent.startsWith('Lansat')) fail('targeted Lansat, which this save has none of: ' + status.textContent);
        });
        pick(sweetSelect, -1);

        // Contagious focus on Kanto's list, whose rotation does not change by date.
        // Counts only: the save's party is the player's, so no names are printed.
        {
            const kanto = [
                ['Nidoran(F)', 29, 15], ['Nidorina', 30, 10], ['Nidoran(M)', 32, 25], ['Nidorino', 33, 10],
                ['Exeggcute', 102, 20], ['Paras', 46, 5], ['Parasect', 47, 15], ['Rhyhorn', 111, 10],
                ['Chansey', 113, 4], ['Scyther', 123, 4], ['Pinsir', 127, 4], ['Kangaskhan', 115, 15],
                ['Tauros', 128, 10], ['Cubone', 104, 10], ['Marowak', 105, 5], ['Tangela', 114, 4],
                ['Magikarp', 129, 20, 1], ['Psyduck', 54, 20, 1], ['Slowpoke', 79, 20, 1], ['Poliwag', 60, 15, 1],
                ['Goldeen', 118, 15, 1], ['Seaking', 119, 5, 1], ['Dratini', 147, 10, 1, true], ['Dragonair', 148, 4, 1, true],
            ];
            const savedParty = new Map(saved.party.caughtPokemon.map((pokemon) => [pokemon.id, pokemon]));
            partyByName.clear();
            kanto.forEach(([name, id]) => {
                const pokemon = savedParty.get(id);
                if (pokemon) partyByName.set(name, { id, pokerus: pokemon[8] ?? 0, evs: () => (pokemon[9] ?? 0) / 1000 });
            });
            // Dratini and Dragonair unlock once caught, as ObtainedPokemonRequirement has it.
            safariEncounterList(kanto.map(([name, id, weight, environment = 0, needsCatch = false]) => ({
                name, weight, environments: [environment], isAvailable: () => !needsCatch || savedParty.has(id),
            })));
            const expected = kanto.filter(([name, id, , , needsCatch]) => (!needsCatch || savedParty.has(id))
                && savedParty.get(id)?.[8] === GameConstants.Pokerus.Contagious);

            const focusButton = document.getElementById('helperSafariContagious');
            Safari.inProgress(false);
            refreshHandlers.forEach((handler) => handler());
            const tooltip = tooltips.get(focusButton)?.title;
            const lines = (typeof tooltip === 'function' ? tooltip() : '').split('<br>').slice(1);
            const listed = lines.filter((line) => / \d+\/50$/.test(line));
            console.log('  kanto contagious  -> ' + focusButton.textContent + ', ' + listed.length + ' listed, expected ' + expected.length);
            if (focusButton.textContent !== 'Contagious: ' + expected.length) fail('target count disagrees with the save: ' + focusButton.textContent);
            if (listed.length !== expected.length) fail('tooltip lists ' + listed.length + ' targets, the save has ' + expected.length);
            if (listed.some((line) => !expected.some(([name]) => line.startsWith(name + ' ')))) fail('tooltip lists a species the save has not got Contagious');
            if (listed.some((line) => Number(line.split(' ').pop().split('/')[0]) >= 50)) fail('a listed target already has 50 EVs');
            partyByName.clear();
            safariEncounterList([]);
        }
    }
}

console.log(failures ? failures + ' FAILURE(S) (real save)' : 'real save checks passed');
if (failures) process.exitCode = 1;

// --- boot before a save loads ---------------------------------------------
// The save-select screen: App exists but App.game does not, and player is unset.
// Boot must still start every timer, and patches needing a save wait for one.
console.log('');
console.log('--- boot before a save loads ---');
{
    const earlyIntervals = [];
    const earlyTimeouts = [];
    const errors = [];
    const earlyContext = Object.assign({}, context, {
        App: {},
        player: undefined,
        console: Object.assign({}, console, { error: (...args) => errors.push(args.join(' ')), log: () => {} }),
        setInterval: (fn, ms) => { earlyIntervals.push(ms); return earlyIntervals.length; },
        setTimeout: (fn, ms) => { earlyTimeouts.push(fn); return earlyTimeouts.length; },
    });
    vm.createContext(earlyContext);
    vm.runInContext(fs.readFileSync(SCRIPT_PATH, 'utf8'), earlyContext);
    // Boot itself retries by timeout until its controls are in; run those first.
    for (let round = 0; round < 5 && !earlyIntervals.length; round++) {
        earlyTimeouts.splice(0).forEach((fn) => fn());
    }
    console.log('  timers started -> ' + earlyIntervals.join(', ') + '; errors ' + errors.length);
    if (!earlyIntervals.includes(50)) fail('auto clicker timer never started before a save loaded');
    if (earlyIntervals.length !== 9) fail('started ' + earlyIntervals.length + ' timers, expected 9');
    if (errors.length) fail('boot threw before a save loaded: ' + errors[0]);

    // The save loads: the hatchery patch, still waiting, now wraps progressEggs.
    const unpatched = () => {};
    earlyContext.App.game = { breeding: Object.assign({}, breeding, { progressEggs: unpatched }) };
    earlyTimeouts.splice(0).forEach((fn) => fn());
    const isPatched = earlyContext.App.game.breeding.progressEggs !== unpatched;
    console.log('  save loaded    -> progressEggs ' + (isPatched ? 'patched' : 'NOT patched'));
    if (!isPatched) fail('progressEggs was never patched once the save loaded');
}

console.log(failures ? failures + ' FAILURE(S) (boot before a save)' : 'boot-before-save checks passed');
if (failures) process.exitCode = 1;

// --- cloud save ------------------------------------------------------------
// The real bundle with its cloud functions exposed, against a fake GitHub. The
// newest export in test/ comes first; a small copy stands in where there is none.
const runCloudChecks = async () => {
    console.log('');
    console.log('--- cloud save ---');
    const path = require('path');
    const { webcrypto } = require('crypto');

    const EXPOSED = ['readCloud', 'updateCloud', 'connectCloud', 'replaceToken', 'readSlotText', 'writeSlot', 'compareCopies',
        'uploadCopy', 'downloadNewest', 'downloadOlder', 'undoDownload', 'fetchPastWeek', 'fetchCloudSha', 'readSafetyCopy',
        'uploadStoredSlot', 'cloudTick', 'cloudStatusText', 'parseUpload', 'uploadRunningSlot'];
    const source = fs.readFileSync(SCRIPT_PATH, 'utf8');
    const ending = source.lastIndexOf('})();');
    const exposedSource = source.slice(0, ending) + 'globalThis.cloud = { ' + EXPOSED.join(', ') + ' };\n' + source.slice(ending);

    const TOKEN = 'github_pat_test';
    const REPOSITORY = 'someone/pokeclicker-save';
    const HOUR = 60 * 60 * 1000;
    const START = Date.UTC(2026, 11, 19, 12, 0, 0);

    const check = (name, isOk, detail = '') => {
        console.log('  ' + (isOk ? 'ok  ' : 'BAD ') + name);
        if (!isOk) fail('cloud: ' + name + (detail ? ' - ' + detail : ''));
    };
    const kindOf = async (task) => { try { await task(); return 'no error'; } catch (error) { return error.kind ?? String(error); } };

    const makeGithub = (clock) => {
        const github = { file: null, commits: [], requests: [], failWith: null, isPrivate: true, hasRepository: true, race: null };
        const reply = (status, data, headers = {}) => ({
            ok: status < 300, status, headers: { get: (name) => headers[name] ?? null }, json: async () => JSON.parse(JSON.stringify(data)),
        });
        github.commit = (content, message, time = clock.now) => {
            const sha = require('crypto').createHash('sha1').update(content).digest('hex');
            github.file = { sha, content };
            github.commits.unshift({ id: 'c' + (github.commits.length + 1), sha, content, message, time });
            return sha;
        };
        github.fetch = async (address, options) => {
            const url = new URL(address);
            github.requests.push({ address, method: options.method, body: options.body ?? '' });
            if (github.failWith === 'network') throw new TypeError('Failed to fetch');
            if (github.failWith) return reply(...github.failWith);
            if (options.headers.Authorization !== 'Bearer ' + TOKEN) return reply(401, {});
            const base = '/repos/' + REPOSITORY;
            if (!github.hasRepository || !url.pathname.startsWith(base)) return reply(404, {});
            const rest = url.pathname.slice(base.length);
            if (rest === '') return reply(200, { private: github.isPrivate });
            if (rest === '/commits') {
                const since = Date.parse(url.searchParams.get('since') ?? '1970-01-01');
                const size = Number(url.searchParams.get('per_page'));
                const page = Number(url.searchParams.get('page') ?? 1);
                return reply(200, github.commits.filter((commit) => commit.time >= since).slice((page - 1) * size, page * size)
                    .map((commit) => ({ sha: commit.id, commit: { message: commit.message, committer: { date: new Date(commit.time).toISOString() } } })));
            }
            if (options.method === 'PUT') {
                if (github.race) { const race = github.race; github.race = null; race(); }
                const body = JSON.parse(options.body);
                if (github.file && !body.sha) return reply(422, {});
                if (body.sha && body.sha !== github.file?.sha) return reply(409, {});
                return reply(200, { content: { sha: github.commit(body.content, body.message) } });
            }
            const ref = url.searchParams.get('ref');
            const found = ref ? github.commits.find((commit) => commit.id === ref) : github.file;
            // GitHub breaks its base64 into lines.
            return found ? reply(200, { sha: found.sha, content: found.content.replace(/.{60}/g, '$&\n') }) : reply(404, {});
        };
        return github;
    };

    // One browser: its own storage, sharing the clock and GitHub with the others.
    const makeComputer = (github, clock) => {
        const items = new Map();
        const computer = { items, notices: [], failSetting: null, running: null, loadState: -1 };
        class FakeDate extends Date {
            constructor(...parts) { if (parts.length) super(...parts); else super(clock.now); }
            static now() { return clock.now; }
        }
        const computerContext = Object.assign({}, context, {
            localStorage: {
                getItem: (key) => items.get(key) ?? null,
                setItem: (key, value) => {
                    if (computer.failSetting?.(key)) throw new Error('QuotaExceededError');
                    items.set(key, String(value));
                },
                removeItem: (key) => items.delete(key),
            },
            GameConstants: Object.assign({ formatDate: (date) => date.toISOString().replace(/T/, ' ').replace(/.\d+Z/, '') }, context.GameConstants),
            GameLoadState: { states: { none: -1, running: 2 }, getLoadState: () => computer.loadState },
            Save: { key: '', getSaveObject: () => computer.running.save },
            Settings: Object.assign({}, context.Settings, { toJSON: () => computer.running.settings }),
            Rand: { string: () => 'cloud' + (Math.floor(Math.random() * 1e6)) },
            Notifier: { notify: ({ message }) => computer.notices.push(message) },
            console: Object.assign({}, console, { log: () => {} }),
            setInterval: () => 0,
            setTimeout: () => 0,
            clearTimeout: () => {},
            fetch: github.fetch,
            Date: FakeDate,
            crypto: webcrypto,
            AbortController, Response, Blob, CompressionStream, DecompressionStream, TextDecoder, btoa, atob,
        });
        vm.createContext(computerContext);
        vm.runInContext(exposedSource, computerContext);
        Object.assign(computer, computerContext.cloud, {
            context: computerContext,
            putSlot: (copy) => computer.writeSlot(computer.readCloud().slotKey, copy),
            seconds: () => {
                const text = computer.readSlotText(computer.readCloud().slotKey);
                return text ? JSON.parse(text).save.statistics.secondsPlayed : null;
            },
            play: (copy) => {
                computer.running = copy;
                computerContext.player = copy.player;
                computerContext.Save.key = computer.readCloud().slotKey;
                computer.loadState = 2;
            },
        });
        computer.state = async () => computer.compareCopies(computer.readCloud(), computer.seconds(), await computer.fetchCloudSha());
        return computer;
    };

    const makePair = async () => {
        const clock = { now: START };
        const github = makeGithub(clock);
        const work = makeComputer(github, clock);
        const home = makeComputer(github, clock);
        await work.connectCloud('Work', REPOSITORY, TOKEN);
        await home.connectCloud('Home', REPOSITORY, TOKEN);
        return { clock, github, work, home };
    };

    const saveDirectory = path.join(__dirname, 'test');
    const newestSave = fs.existsSync(saveDirectory)
        ? fs.readdirSync(saveDirectory).filter((name) => name.endsWith('.txt'))
            .map((name) => path.join(saveDirectory, name))
            .sort((left, right) => fs.statSync(right).mtimeMs - fs.statSync(left).mtimeMs)[0]
        : null;
    const smallCopy = {
        player: { trainerId: 123456, name: 'Pokémon ✓' },
        save: { update: { version: '0.10.26' }, statistics: { secondsPlayed: 1000 }, badgeCase: [true, false, true], party: { caughtPokemon: [{}, {}] } },
        settings: { theme: 'yeti' },
    };
    const original = newestSave
        ? JSON.parse(Buffer.from(fs.readFileSync(newestSave, 'utf8').trim(), 'base64').toString('utf8'))
        : smallCopy;
    console.log(newestSave ? '  using the newest real save' : '  no save in test/ - using a small copy');
    const after = (copy, seconds) => {
        const played = JSON.parse(JSON.stringify(copy));
        played.save.statistics.secondsPlayed += seconds;
        return played;
    };

    // 1. The real save there and back.
    {
        const { github, work, home } = await makePair();
        work.putSlot(original);
        check('a slot with nothing in the cloud is newer here', await work.state() === 'local');
        check('an empty slot sees nothing to download', await home.state() === 'empty');
        await work.uploadStoredSlot();
        check('uploading makes it the same', await work.state() === 'same');
        check('the other computer sees it ready', await home.state() === 'ready');
        await home.downloadNewest();
        const { slotKey } = home.readCloud();
        const isUnchanged = ['player', 'save', 'settings']
            .every((part) => home.items.get(part + slotKey) === JSON.stringify(original[part]));
        check('the downloaded save is unchanged', isUnchanged);
        check('downloading makes it the same', await home.state() === 'same');
        check('an empty slot leaves nothing to undo', !home.readSafetyCopy());
        const upload = home.parseUpload({ sha: 'x', commit: { message: github.commits[0].message } });
        const { save } = original;
        check('the label carries computer, time and progress', upload.computer === 'Work' && upload.time === '2026-12-19 12:00:00'
            && upload.seconds === save.statistics.secondsPlayed && upload.pokedex === save.party.caughtPokemon.length
            && upload.badges === save.badgeCase.filter(Boolean).length);
        console.log('  uploaded ' + Math.round(github.file.content.length / 1000) + ' KB');
        const sent = github.requests.map((request) => request.address + request.body).join('')
            + github.commits.map((commit) => commit.message).join('') + work.notices.join('');
        check('the token is in no address, body, label or notice', !sent.includes(TOKEN));
        check('only GitHub\'s API is called', github.requests.every((request) => request.address.startsWith('https://api.github.com/')));
        check('no helper key looks like a save slot', [...home.items.keys()].filter((key) => key.startsWith('save')).length === 1);
    }

    // 2. Which copy is newer.
    {
        const { github, work, home } = await makePair();
        work.putSlot(original);
        await work.uploadStoredSlot();
        await home.downloadNewest();
        home.putSlot(after(original, 600));
        check('playing makes this computer newer', await home.state() === 'local');
        await home.uploadStoredSlot();
        check('the other computer then sees the cloud newer', await work.state() === 'cloud');
        work.putSlot(after(original, 60));
        check('playing both is both changed', await work.state() === 'both');
        work.updateCloud({ syncedSha: null });
        check('a save with no sync record is both changed', await work.state() === 'both');
        home.putSlot(original);
        check('behind its own upload counts as cloud newer', await home.state() === 'cloud');
        github.file = null;
        check('a cloud file that is gone leaves this computer newer', await home.state() === 'local');
        await home.uploadStoredSlot();
        check('and it can be uploaded again', await home.state() === 'same');
    }

    // 3. Stale uploads.
    {
        const { github, work, home } = await makePair();
        work.putSlot(original);
        await work.uploadStoredSlot();
        await home.downloadNewest();
        home.putSlot(after(original, 600));
        await home.uploadStoredSlot();
        const homeSha = github.file.sha;
        work.putSlot(after(original, 60));
        check('a stale upload is refused', await kindOf(() => work.uploadStoredSlot()) === 'stale');
        check('and changes nothing in the cloud', github.file.sha === homeSha);
        await work.uploadStoredSlot({ isForced: true });
        check('a forced one replaces it', github.file.sha !== homeSha && await work.state() === 'same');
        github.race = () => github.commit('AAAA', 'someone else');
        home.updateCloud({ syncedSha: github.file.sha });
        check('losing a race is stale too', await kindOf(() => home.uploadStoredSlot()) === 'stale');
        const fresh = await makePair();
        fresh.work.putSlot(original);
        await fresh.work.uploadStoredSlot();
        fresh.home.putSlot(after(original, 5));
        check('a never-synced save cannot replace the cloud unasked', await kindOf(() => fresh.home.uploadStoredSlot()) === 'stale');
    }

    // 4. Automatic uploads.
    {
        const { clock, github, work, home } = await makePair();
        work.putSlot(original);
        await work.cloudTick();
        clock.now += HOUR;
        await work.cloudTick();
        check('nothing uploads by itself on the selector', github.commits.length === 0);
        work.play(original);
        work.context.Save.key = 'local1';
        await work.cloudTick();
        clock.now += HOUR;
        await work.cloudTick();
        check('nothing uploads while a local slot is open', github.commits.length === 0);

        work.play(original);
        await work.cloudTick();
        check('nothing uploads in the first minute', github.commits.length === 0);
        clock.now += 60 * 1000;
        await work.cloudTick();
        check('an overdue upload runs after a minute', github.commits.length === 1);
        check('a successful one says nothing', work.notices.length === 0);
        clock.now += 3 * HOUR - 1000;
        await work.cloudTick();
        check('the next waits three hours', github.commits.length === 1);
        check('the status counts down', work.cloudStatusText() === 'Uploaded 2 h 59 min ago, next in less than 1 min', work.cloudStatusText());
        clock.now += 1000;
        await work.cloudTick();
        check('then runs, changed or not', github.commits.length === 2);
        clock.now += 20 * HOUR;
        await work.cloudTick();
        check('one missed during sleep runs on waking', github.commits.length === 3);
        work.updateCloud({ lastUploadAt: clock.now + 50 * HOUR });
        await work.cloudTick();
        check('a clock set back does not stop it', github.commits.length === 4);

        await home.downloadNewest();
        home.putSlot(after(original, 600));
        await home.uploadStoredSlot();
        const homeSha = github.file.sha;
        for (let round = 0; round < 3; round++) {
            clock.now += 3 * HOUR;
            await work.cloudTick();
        }
        check('a newer cloud copy is never replaced', github.file.sha === homeSha);
        check('and is mentioned once', work.notices.length === 1, work.notices.join(' / '));
        check('the status names who uploaded', /^Skipped: Home uploaded at /.test(work.cloudStatusText()), work.cloudStatusText());
        await work.uploadRunningSlot({ isForced: true });
        check('uploading clears it', /^Uploaded/.test(work.cloudStatusText()), work.cloudStatusText());
    }

    // 5. Failures while playing.
    {
        const { clock, github, work } = await makePair();
        work.play(original);
        await work.cloudTick();
        github.failWith = 'network';
        clock.now += 60 * 1000;
        await work.cloudTick();
        const attempts = github.requests.length;
        clock.now += 4 * 60 * 1000;
        await work.cloudTick();
        check('offline waits five minutes', github.requests.length === attempts);
        clock.now += 60 * 1000;
        await work.cloudTick();
        check('then tries again', github.requests.length > attempts);
        check('and notifies once', work.notices.length === 1, work.notices.join(' / '));
        github.failWith = null;
        clock.now += 5 * 60 * 1000;
        await work.cloudTick();
        check('and recovers', github.commits.length === 1 && /^Uploaded/.test(work.cloudStatusText()));
        github.failWith = [401, {}];
        clock.now += 3 * HOUR;
        await work.cloudTick();
        const refusedAt = github.requests.length;
        clock.now += 3 * HOUR;
        await work.cloudTick();
        check('a refused token is not retried', github.requests.length === refusedAt);
        github.failWith = [403, {}];
        work.putSlot(original);
        check('a token that cannot write says so', await kindOf(() => work.uploadStoredSlot()) === 'readonly');
        github.failWith = [403, {}, { 'x-ratelimit-remaining': '0' }];
        check('a rate limit counts as offline', await kindOf(() => work.uploadStoredSlot()) === 'offline');
        github.failWith = null;
        github.hasRepository = false;
        check('a lost repository is not an empty cloud', await kindOf(() => work.fetchCloudSha()) === 'missing');
    }

    // 6. Replacing, restoring and undoing.
    {
        const { github, work, home } = await makePair();
        work.putSlot(original);
        await work.uploadStoredSlot();
        const firstCommit = github.commits[0].id;
        await home.downloadNewest();
        home.putSlot(after(original, 600));
        await home.uploadStoredSlot();
        const start = original.save.statistics.secondsPlayed;

        work.putSlot(after(original, 60));
        await work.downloadNewest();
        check('a download replaces the save', work.seconds() === start + 600);
        await work.undoDownload();
        check('undo brings it back', work.seconds() === start + 60 && await work.state() === 'both');
        await work.undoDownload();
        check('undoing again swaps back', work.seconds() === start + 600 && await work.state() === 'same');

        await work.downloadOlder(firstCommit);
        check('an older upload reads as newer here', work.seconds() === start && await work.state() === 'local');
        await work.uploadStoredSlot();
        check('and uploads without a stale warning', await work.state() === 'same');
        await home.downloadOlder(github.commits[0].id);
        check('importing the newest reads as the same', await home.state() === 'same');

        const before = JSON.stringify([...work.items]);
        github.commit(Buffer.from('not gzip').toString('base64'), 'damaged');
        check('a damaged copy is refused', await kindOf(() => work.downloadNewest()) === 'invalid');
        check('and changes nothing', JSON.stringify([...work.items]) === before);

        const { slotKey } = home.readCloud();
        const goodCommit = github.commits.find((commit) => commit.id === firstCommit).id;
        home.putSlot(after(original, 900));
        for (const [name, key] of [['the safety copy', 'pokeclicker-helper.cloud.safety'], ['half the save', 'save' + slotKey]]) {
            const slotBefore = home.readSlotText(slotKey);
            const safetyBefore = home.items.get('pokeclicker-helper.cloud.safety');
            let hasFailed = false;
            home.failSetting = (candidate) => candidate === key && !hasFailed && (hasFailed = true);
            const kind = await kindOf(() => home.downloadOlder(goodCommit));
            home.failSetting = null;
            check('no room for ' + name + ' leaves the old save', kind === 'storage' && home.readSlotText(slotKey) === slotBefore
                && home.items.get('pokeclicker-helper.cloud.safety') === safetyBefore, kind);
        }
    }

    // 7. The past week.
    {
        const { clock, github, work } = await makePair();
        for (let index = 0; index < 130; index++) {
            github.commit('AAAA' + index, '[v0.10.26] PokeClicker 2026-12-18 10:00:00 - Home\n\nplayed: ' + index, clock.now - index * HOUR / 2);
        }
        github.commits.sort((left, right) => right.time - left.time);
        check('every page of the week is listed', (await work.fetchPastWeek()).length === 130);
        github.commits.forEach((commit) => { commit.time -= 30 * 24 * HOUR; });
        check('after a long break the newest is still offered', (await work.fetchPastWeek()).length === 1);
        const odd = work.parseUpload({ sha: 'x', commit: { message: 'Edited by hand', committer: { date: '2026-12-01T10:00:00Z' } } });
        check('a commit made by hand still lists', odd.computer === 'Unknown' && odd.time === '2026-12-01 10:00:00');
    }

    // 8. Setup and token.
    {
        const { github, work } = await makePair();
        const { slotKey } = work.readCloud();
        const before = JSON.stringify(work.readCloud());
        check('a bad token is not kept', await kindOf(() => work.replaceToken('wrong')) === 'refused' && JSON.stringify(work.readCloud()) === before);
        check('nor a repository that is not found', await kindOf(() => work.connectCloud('Work', 'someone/else', TOKEN)) === 'missing');
        github.isPrivate = false;
        check('nor a public one', await kindOf(() => work.connectCloud('Work', REPOSITORY, TOKEN)) === 'public');
        github.isPrivate = true;
        check('nor an empty form', await kindOf(() => work.connectCloud('', '', '')) === 'form');
        await work.connectCloud('Work PC', 'https://github.com/' + REPOSITORY + '.git', '');
        const record = work.readCloud();
        check('a pasted address works, and reconnecting keeps the slot and token', record.repository === REPOSITORY
            && record.slotKey === slotKey && record.token === TOKEN && record.computer === 'Work PC');
        work.items.set('pokeclicker-helper.cloud', '{"slotKey":"a\'b","token":5}');
        check('a damaged record counts as not set up', work.readCloud().slotKey === null && work.readCloud().token === null);
    }
};

runCloudChecks()
    .catch((error) => fail('cloud checks threw: ' + (error.stack ?? error)))
    .then(() => {
        console.log(failures ? failures + ' FAILURE(S) (cloud save)' : 'cloud save checks passed');
        if (failures) process.exitCode = 1;
    });
