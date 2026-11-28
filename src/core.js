// Shared constants, state and helpers. Loaded first.

    // Battle.clickAttack drops anything inside 50ms.
    const CLICK_INTERVAL_MS = 50;
    // Movement is not rate-limited; this only keeps a run watchable.
    const CRAWLER_INTERVAL_MS = 100;
    // A runaway guard, not a throttle.
    const MAX_MOVES_PER_TICK = 6;
    const PANEL_REFRESH_INTERVAL_MS = 500;
    // Timed: "reached level 100" has no observable to subscribe to.
    const HATCHERY_AUTO_FILL_INTERVAL_MS = 2000;
    // UndergroundController caps the mine at 20 clicks a second.
    const MINING_INTERVAL_MS = 50;
    // Under the 250ms safari step, so every tile is steered before it ends.
    const SAFARI_INTERVAL_MS = 60;
    // Berries take minutes at best; this only has to beat the eye.
    const FARM_INTERVAL_MS = 1000;

    // Only G J N V X Y Z are unbound by the game; see its HotkeySetting block.
    const CRAWLER_TOGGLE_KEY = 'j';
    const CLICKER_TOGGLE_KEY = 'n';
    const FILL_HATCHERY_KEY = 'g';
    const SAFARI_TOGGLE_KEY = 'v';
    const MINING_TOGGLE_KEY = 'x';

    const DEFAULT_DUNGEON_RUNS = 1;
    // Nine spins uncover the nine Alcremie forms a sweet can produce.
    const DEFAULT_ALCREMIE_SPINS = 9;
    const DEFAULT_SAFARI_RUNS = 1;
    // Costlier, not banned: a long enough detour loses to crossing grass.
    const SAFARI_ENCOUNTER_TILE_COST = 8;
    // A Pokemon not worth a ball still starts a battle: running costs about four steps.
    const SAFARI_BYSTANDER_TILE_COST = 4;
    // Contagious focus: a near-equal path off the grass wins, a real detour does not.
    const SAFARI_FOCUSED_ENCOUNTER_TILE_COST = 1.25;
    // A visible target's distance is divided by this, an item's by 1: the crawler's rare-chest weight.
    const SAFARI_TARGET_PRIORITY = 1.25;

    // What the farm is being driven towards; each picks its own layout.
    const FarmMode = {
        single: 'single',
        layout: 'layout',
        alcremie: 'alcremie',
        mutation: 'mutation',
    };

    const FARM_MODE_LABELS = {
        single: 'Farm a berry',
        layout: 'Layout',
        alcremie: 'Alcremie',
        mutation: 'Mutation',
    };

    const DEFAULT_FARM_PRESET = 'harvest';

    const CRAWLER_ENEMIES_LABEL = 'All enemies';
    const CRAWLER_CHESTS_LABEL = 'All chests';

    // Distance is divided by priority, so higher pulls a rarity forward.
    const DEFAULT_CHEST_PRIORITIES = {
        common: 1,
        rare: 1.25,
        epic: 1.5,
        legendary: 1.75,
        mythic: 2,
    };
    // A zero would divide by zero, a negative would invert the ordering.
    const MINIMUM_CHEST_PRIORITY = 0.1;

    const CHEST_RARITIES = Object.keys(DEFAULT_CHEST_PRIORITIES);

    let isCrawlerRunning = false;
    let isClickerRunning = false;
    let isFrontierRestartRunning = false;
    let isHatcheryAutoFillRunning = false;
    let isMiningRunning = false;
    let isSafariRunning = false;
    let isFarmRunning = false;
    // The choice Start copied; the keeper works from it, not from the tabs.
    let farmRun = null;
    let isFarmReplanting = true;
    // Off by default: removing an unripe stray spends a Berry Shovel.
    let isRemovingStrayBerries = false;
    let isMulchingMutations = true;
    // On by default: catching is what a click on a wanderer would do anyway.
    let isWandererCatching = true;
    let safariRunsRequested = DEFAULT_SAFARI_RUNS;
    // Off by default: catching everything is what a plain run does.
    let isSafariContagiousFocus = false;
    let safariRunsCompleted = 0;
    // Both off is a boss rush; the boss is fought either way.
    let isClearingEnemies = false;
    let isOpeningChests = true;
    // The one that needs no thought, so it is what a first visit gets.
    let farmMode = FarmMode.single;
    let farmPreset = DEFAULT_FARM_PRESET;
    let farmTargetBerry = null;
    let farmSingleBerry = null;
    let farmLayoutFormation = null;
    let farmMutationBerry = null;
    let farmFormationLabel = null;
    let alcremieSpinsWanted = DEFAULT_ALCREMIE_SPINS;
    // -1 for every sweet, else an AlcremieSweet.
    let alcremieSweet = -1;
    let dungeonRunsRequested = DEFAULT_DUNGEON_RUNS;
    // Attempts drive the stop condition; clears are only reported.
    let dungeonRunsAttempted = 0;
    let dungeonRunsCleared = 0;
    // Stop is graceful: the attempt already paid for plays out first.
    let shouldStopAfterCurrentRun = false;

    // Per rarity: whether to collect it, and how hard to prioritise it.
    const chestSettings = {};
    CHEST_RARITIES.forEach((rarity) => {
        chestSettings[rarity] = { isEnabled: true, priority: DEFAULT_CHEST_PRIORITIES[rarity] };
    });
    // An unreported tier is collected rather than silently skipped.
    const UNKNOWN_CHEST_SETTING = { isEnabled: true, priority: 1 };

    // ---------------------------------------------------------------------
    // Saved preferences
    // ---------------------------------------------------------------------

    // Choices only, never a run in progress; Settings would leave keys in the save.
    const PREFERENCES_STORAGE_KEY = 'pokeclicker-helper.preferences';

    const currentPreferences = () => ({
        isClickerRunning,
        isFrontierRestartRunning,
        isHatcheryAutoFillRunning,
        isMiningRunning,
        isFarmRunning,
        farmRun,
        isFarmReplanting,
        isRemovingStrayBerries,
        isMulchingMutations,
        isWandererCatching,
        isClearingEnemies,
        isOpeningChests,
        farmMode,
        farmPreset,
        farmTargetBerry,
        farmSingleBerry,
        farmLayoutFormation,
        farmMutationBerry,
        farmFormationLabel,
        alcremieSpinsWanted,
        alcremieSweet,
        dungeonRunsRequested,
        safariRunsRequested,
        isSafariContagiousFocus,
        chestSettings,
    });

    let lastSavedPreferences = null;

    // Only writes when something changed, so the panel refresh can call it.
    const savePreferences = () => {
        const serialized = JSON.stringify(currentPreferences());
        if (serialized === lastSavedPreferences) {
            return;
        }
        try {
            localStorage.setItem(PREFERENCES_STORAGE_KEY, serialized);
            lastSavedPreferences = serialized;
        } catch (error) {
            // Private windows: preferences just reset next time.
        }
    };

    const isPositiveInteger = (value) => Number.isInteger(value) && value > 0;

    // Each field is checked on its own, so one bad value costs only itself.
    const loadPreferences = () => {
        let stored;
        try {
            stored = JSON.parse(localStorage.getItem(PREFERENCES_STORAGE_KEY));
        } catch (error) {
            return;
        }
        if (!stored || typeof stored !== 'object') {
            return;
        }
        lastSavedPreferences = JSON.stringify(stored);

        if (typeof stored.isClickerRunning === 'boolean') {
            isClickerRunning = stored.isClickerRunning;
        }
        if (typeof stored.isFrontierRestartRunning === 'boolean') {
            isFrontierRestartRunning = stored.isFrontierRestartRunning;
        }
        if (typeof stored.isHatcheryAutoFillRunning === 'boolean') {
            isHatcheryAutoFillRunning = stored.isHatcheryAutoFillRunning;
        }
        if (typeof stored.isMiningRunning === 'boolean') {
            isMiningRunning = stored.isMiningRunning;
        }
        if (typeof stored.isFarmRunning === 'boolean') {
            isFarmRunning = stored.isFarmRunning;
        }
        if (stored.farmRun && typeof stored.farmRun === 'object' && Object.values(FarmMode).includes(stored.farmRun.mode)) {
            farmRun = stored.farmRun;
        }
        if (typeof stored.isFarmReplanting === 'boolean') {
            isFarmReplanting = stored.isFarmReplanting;
        }
        if (typeof stored.isMulchingMutations === 'boolean') {
            isMulchingMutations = stored.isMulchingMutations;
        }
        if (typeof stored.isRemovingStrayBerries === 'boolean') {
            isRemovingStrayBerries = stored.isRemovingStrayBerries;
        }
        if (typeof stored.isWandererCatching === 'boolean') {
            isWandererCatching = stored.isWandererCatching;
        }
        if (typeof stored.isClearingEnemies === 'boolean') {
            isClearingEnemies = stored.isClearingEnemies;
        }
        if (typeof stored.isOpeningChests === 'boolean') {
            isOpeningChests = stored.isOpeningChests;
        }
        // The old three-way mode, from before the two toggles.
        if (typeof stored.isClearingEnemies !== 'boolean' && typeof stored.isOpeningChests !== 'boolean') {
            if (stored.crawlerMode === 'bossRush') {
                isOpeningChests = false;
            } else if (stored.crawlerMode === 'clearEnemies') {
                isClearingEnemies = true;
                isOpeningChests = false;
            }
        }
        if (Object.values(FarmMode).includes(stored.farmMode)) {
            farmMode = stored.farmMode;
        }
        if (typeof stored.farmPreset === 'string') {
            farmPreset = stored.farmPreset;
        }
        // Berry ids, not names: validated against the game only once it is loaded.
        if (Number.isInteger(stored.farmTargetBerry)) {
            farmTargetBerry = stored.farmTargetBerry;
        }
        if (Number.isInteger(stored.farmSingleBerry)) {
            farmSingleBerry = stored.farmSingleBerry;
        }
        if (typeof stored.farmLayoutFormation === 'string') {
            farmLayoutFormation = stored.farmLayoutFormation;
        }
        if (Number.isInteger(stored.alcremieSweet)) {
            alcremieSweet = stored.alcremieSweet;
        }
        if (Number.isInteger(stored.farmMutationBerry)) {
            farmMutationBerry = stored.farmMutationBerry;
        }
        if (typeof stored.farmFormationLabel === 'string') {
            farmFormationLabel = stored.farmFormationLabel;
        }
        if (isPositiveInteger(stored.alcremieSpinsWanted)) {
            alcremieSpinsWanted = stored.alcremieSpinsWanted;
        }
        if (isPositiveInteger(stored.dungeonRunsRequested)) {
            dungeonRunsRequested = stored.dungeonRunsRequested;
        }
        if (isPositiveInteger(stored.safariRunsRequested)) {
            safariRunsRequested = stored.safariRunsRequested;
        }
        if (typeof stored.isSafariContagiousFocus === 'boolean') {
            isSafariContagiousFocus = stored.isSafariContagiousFocus;
        }
        CHEST_RARITIES.forEach((rarity) => {
            const storedChest = stored.chestSettings?.[rarity];
            if (typeof storedChest?.isEnabled === 'boolean') {
                chestSettings[rarity].isEnabled = storedChest.isEnabled;
            }
            if (Number.isFinite(storedChest?.priority) && storedChest.priority >= MINIMUM_CHEST_PRIORITY) {
                chestSettings[rarity].priority = storedChest.priority;
            }
        });
    };

    // Before any card is built, so every control starts from the saved value.
    loadPreferences();


    const tileTypes = () => GameConstants.DungeonTileType;
    const gameStates = () => GameConstants.GameState;

    const notify = (message) => {
        Notifier.notify({
            title: '[HELPER]',
            message,
            type: NotificationConstants.NotificationOption.info,
            timeout: 5000,
        });
    };

    // The Dungeon Guide's sound, so the player's own setting for it applies.
    const playDoneSound = () => {
        try {
            NotificationConstants.NotificationSound.General.dungeon_guide_complete.play();
        } catch (error) {
            // Sounds are optional; the notification still says it is done.
        }
    };

    // ---------------------------------------------------------------------
    // Shared DOM helpers
    // ---------------------------------------------------------------------

    const buildElement = (tagName, className, textContent) => {
        const element = document.createElement(tagName);
        if (className) {
            element.className = className;
        }
        if (textContent !== undefined) {
            element.textContent = textContent;
        }
        return element;
    };

    const buildNumberInput = (value, minimum) => {
        const input = buildElement('input', 'form-control');
        input.type = 'number';
        input.min = String(minimum);
        input.value = String(value);
        input.style.width = '5.5rem';
        return input;
    };

    const buildSelect = (elementId) => {
        const select = buildElement('select', 'form-control');
        select.id = elementId;
        return select;
    };

    // Rebuilt only when the choices themselves change, or a refresh would throw
    // away whatever the player had just picked.
    const fillSelect = (select, options, selectedValue) => {
        const signature = options.map((option) => `${option.value}:${option.label}`).join('|');
        if (select.getAttribute('data-signature') !== signature) {
            select.setAttribute('data-signature', signature);
            select.textContent = '';
            options.forEach((option) => {
                const element = buildElement('option', null, option.label);
                element.value = String(option.value);
                select.appendChild(element);
            });
        }
        select.value = String(selectedValue);
    };

    // Rows are d-flex, whose display is !important, so a plain inline
    // display:none loses to it; this one does not.
    const setShown = (element, isShown) => {
        if (isShown) {
            element.style.removeProperty('display');
        } else {
            element.style.setProperty('display', 'none', 'important');
        }
    };

    const buildRow = () => {
        const row = buildElement('div', 'd-flex align-items-center mb-2');
        row.style.gap = '0.375rem';
        return row;
    };

    const setButtonVariant = (button, variant, label) => {
        button.className = button.className.replace(/\bbtn-(success|secondary|danger|primary|warning)\b/g, '').trim();
        button.classList.add(`btn-${variant}`);
        button.textContent = label;
    };

    const setButtonState = (button, isActive, label) => {
        setButtonVariant(button, isActive ? 'success' : 'secondary', label);
    };

    // Forwards arguments so the same wrapper can guard the keydown listener.
    const guardedTick = (label, tick) => (...tickArguments) => {
        try {
            tick(...tickArguments);
        } catch (error) {
            console.error(`[helper] ${label} failed:`, error);
        }
    };

    // A covered window throttles main-thread timers about tenfold; worker timers
    // are exempt, which is how Game.ts keeps its own tick rate. Falls back to
    // setInterval where Worker is unavailable.
    const startTicks = (ticks) => {
        const handlers = ticks.map((tick) => guardedTick(tick.label, tick.run));

        if (typeof Worker !== 'undefined') {
            try {
                const source = 'onmessage=(e)=>e.data.forEach((ms,i)=>setInterval(()=>postMessage(i),ms))';
                const worker = new Worker(URL.createObjectURL(new Blob([source])));
                worker.onmessage = (event) => handlers[event.data]();
                worker.postMessage(ticks.map((tick) => tick.interval));
                return 'worker';
            } catch (error) {
                console.error('[helper] worker timers unavailable:', error);
            }
        }

        ticks.forEach((tick, index) => setInterval(handlers[index], tick.interval));
        return 'setInterval';
    };
