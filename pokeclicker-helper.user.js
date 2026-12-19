// ==UserScript==
// @name         PokeClicker Helper
// @namespace    https://github.com/hanqinilnix/pokeclicker-helper-tools
// @version      1.9.0
// @description  Dungeon crawler, safari crawler, auto mining, auto farm, auto clicker, hatchery filler, quest automation and cloud save for PokeClicker
// @match        https://www.pokeclicker.com/*
// @match        https://pokeclicker.com/*
// @grant        none
// @run-at       document-idle
// @downloadURL  https://raw.githubusercontent.com/hanqinilnix/pokeclicker-helper-tools/main/pokeclicker-helper.user.js
// @updateURL    https://raw.githubusercontent.com/hanqinilnix/pokeclicker-helper-tools/main/pokeclicker-helper.user.js
// ==/UserScript==
// Updates are detected by comparing @version, so bump it on every push or the
// manager will keep the copy it already has.

// The game compiles to a single classic script, so its classes (DungeonRunner,
// DungeonMap, Battle, ...) live in the global lexical scope rather than on
// `window`. Bare identifiers resolve; `window.DungeonRunner` does not. This is
// why `@grant none` is required: any GM_* grant moves the script into a sandbox
// where those bare lookups fail, and `unsafeWindow` cannot reach them either.

(function () {
    'use strict';

    /* ===================== core           ===================== */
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

    /* ===================== panel          ===================== */
    // ---------------------------------------------------------------------
    // Panel
    // ---------------------------------------------------------------------

    // One registry across four hosts, populated one at a time during boot,
    // so each refresh guards its own group.
    const controlElements = {};

    const PANEL_ID = 'helperPanel';
    const PANEL_BODY_ID = 'helperPanelBody';
    const CRAWLER_PANEL_ID = 'helperCrawlerPanel';
    const CRAWLER_PANEL_BODY_ID = 'helperCrawlerPanelBody';
    const COLLAPSED_STORAGE_PREFIX = 'pokeclicker-helper.collapsed.';

    const readPanelCollapsed = (bodyId) => {
        try {
            return localStorage.getItem(COLLAPSED_STORAGE_PREFIX + bodyId) === 'true';
        } catch (error) {
            return false;
        }
    };

    const writePanelCollapsed = (bodyId, isCollapsed) => {
        try {
            localStorage.setItem(COLLAPSED_STORAGE_PREFIX + bodyId, String(isCollapsed));
        } catch (error) {
            // Private windows: it just opens expanded next time.
        }
    };

    // Plain DOM: ko.applyBindings already ran. Collapse copies the game's cards.
    // State in localStorage - Settings would leave keys in the save.
    const buildCard = (panelId, bodyId, title, extraPanelClasses) => {
        const panel = buildElement('div', `card ${extraPanelClasses} border-secondary mb-3`);
        panel.id = panelId;

        const header = buildElement('div', 'card-header p-0');
        header.setAttribute('data-toggle', 'collapse');
        header.setAttribute('href', `#${bodyId}`);
        header.style.textAlign = 'center';
        header.style.cursor = 'pointer';
        header.appendChild(buildElement('span', null, title));
        panel.appendChild(header);

        const body = buildElement('div', `card-body p-2 collapse${readPanelCollapsed(bodyId) ? '' : ' show'}`);
        body.id = bodyId;
        panel.appendChild(body);

        if (typeof $ !== 'undefined') {
            $(body).on('show.bs.collapse', () => writePanelCollapsed(bodyId, false));
            $(body).on('hide.bs.collapse', () => writePanelCollapsed(bodyId, true));
        }

        return { panel, body };
    };

    // Modules register their own cell; registration order is left to right.
    const panelToggles = [];

    const contributeToggle = (elementId, labelText, description, isOn, setOn) => {
        panelToggles.push({ elementId, labelText, description, isOn, setOn, cell: null });
    };

    // Bootstrap prefers a title attribute over the option, so it is only a fallback.
    const attachTooltip = (element, title, placement) => {
        if (typeof $ === 'function' && typeof $(element).tooltip === 'function') {
            $(element).tooltip({ title, trigger: 'hover', placement, html: true, boundary: 'window', animation: false });
        } else {
            element.title = title.replace(/<br>/g, '\n');
        }
    };

    // Built from the key constants, so it cannot drift from the handler.
    const helpTooltip = () => [
        `${CRAWLER_TOGGLE_KEY.toUpperCase()} - start/stop dungeon crawler`,
        `${SAFARI_TOGGLE_KEY.toUpperCase()} - start/stop auto safari (in the Safari Zone)`,
        `${CLICKER_TOGGLE_KEY.toUpperCase()} - toggle auto clicker`,
        `${MINING_TOGGLE_KEY.toUpperCase()} - toggle auto mining`,
        `${FILL_HATCHERY_KEY.toUpperCase()} - fill the hatchery and queue`,
    ].join('<br>');

    const buildPanel = () => {
        const { panel, body } = buildCard(PANEL_ID, PANEL_BODY_ID, 'Helper', 'sortable');
        // Flush like the Poke Balls card, so the cells reach the card edges.
        body.classList.remove('p-2');
        body.classList.add('p-0');

        // Copied off the Poke Balls card's "?" button, styles and all.
        const helpButton = buildElement('button', 'btn btn-info', '?');
        helpButton.type = 'button';
        helpButton.id = 'helperHelpButton';
        Object.assign(helpButton.style, {
            position: 'absolute', right: '0px', top: '0px', width: 'auto', height: '41px', padding: '4px',
        });
        attachTooltip(helpButton, helpTooltip(), 'left');
        panel.insertBefore(helpButton, body);

        // Fixed layout so the cells split the width evenly.
        const table = buildElement('table', 'table table-sm m-0');
        table.style.tableLayout = 'fixed';
        const tableBody = buildElement('tbody');
        const row = buildElement('tr');
        panelToggles.forEach((toggle, index) => {
            const isLast = index === panelToggles.length - 1;
            const cell = buildElement('td', `align-middle text-center${isLast ? '' : ' border-right'}`);
            cell.id = toggle.elementId;
            cell.style.padding = '0.3rem';
            cell.addEventListener('contextmenu', (event) => {
                event.preventDefault();
                toggle.setOn(!toggle.isOn());
                refreshPanel();
            });

            const name = buildElement('span', null, toggle.labelText);
            attachTooltip(name, toggle.description, 'top');
            cell.appendChild(name);
            row.appendChild(cell);
            toggle.cell = cell;
        });
        tableBody.appendChild(row);
        table.appendChild(tableBody);
        body.appendChild(table);

        controlElements.panel = panel;
        return panel;
    };

    // The game's grey-out rule is scoped to #pokeballSelector, so its colours are copied.
    const refreshPanelButtons = () => {
        panelToggles.forEach((toggle) => {
            if (!toggle.cell) {
                return;
            }
            const isOn = toggle.isOn();
            toggle.cell.style.backgroundColor = isOn ? '' : 'gray';
            toggle.cell.style.color = isOn ? '' : 'lightgray';
        });
    };

    function refreshPanel() {
        refreshPanelButtons();
        refreshCrawlerControls();
        refreshHatcheryButton();
        refreshSafariButton();
        refreshFarmTab();
        refreshCloudPanel();
        savePreferences();
    }

    // Each column keeps its own order setting, and the cards are in different ones.
    const savedColumnOrder = (columnId) => {
        try {
            return String(Settings.getSetting(`modules.${columnId}`).observableValue() ?? '')
                .split('|').filter(Boolean);
        } catch (error) {
            return [];
        }
    };

    // The game's reorder pass skips these cards, so replay it here.
    const applySavedPanelPosition = (panel) => {
        const column = panel.parentNode;
        const order = savedColumnOrder(column.id);
        const panelIndex = order.indexOf(panel.id);
        if (panelIndex === -1) {
            return;
        }

        // Nearest saved neighbour still here; cards move columns or disappear.
        for (let index = panelIndex - 1; index >= 0; index--) {
            const previous = document.getElementById(order[index]);
            if (previous && previous.parentNode === column) {
                const reference = previous.nextSibling;
                // insertBefore(panel, panel) only works by spec special case.
                if (reference !== panel) {
                    column.insertBefore(panel, reference);
                }
                return;
            }
        }
        // When already first, firstChild IS the panel.
        if (column.firstChild !== panel) {
            column.insertBefore(panel, column.firstChild);
        }
    };

    // The game's own id is misspelled ("achivement"), so both are tried.
    const findTrackerContainer = () => document.getElementById('achivementTrackerContainer')
        ?? document.getElementById('achievementTrackerContainer');

    // Defaults first, then any dragged position overrides.
    const placeAllPanels = () => {
        const { panel, crawlerPanel, cloudPanel } = controlElements;
        if (!panel) {
            return false;
        }

        // Under the currency container; the tracker only covers a rename.
        const topAnchor = document.getElementById('currencyContainer') ?? findTrackerContainer();
        if (!topAnchor?.parentNode) {
            return false;
        }
        topAnchor.parentNode.insertBefore(panel, topAnchor.nextSibling);
        panel.parentNode.insertBefore(cloudPanel, panel.nextSibling);

        // Above the town map, which puts it between the battle view and the map.
        if (crawlerPanel) {
            const townMap = document.getElementById('townMap');
            const bottomColumn = document.getElementById('middle-bottom-sort-column');
            if (townMap?.parentNode) {
                townMap.parentNode.insertBefore(crawlerPanel, townMap);
            } else if (bottomColumn) {
                bottomColumn.appendChild(crawlerPanel);
            } else {
                panel.parentNode.insertBefore(crawlerPanel, panel.nextSibling);
            }
        }

        // Saved order, not build order, or a card anchors to an unmoved neighbour.
        [panel, cloudPanel, crawlerPanel]
            .filter((card) => card && savedColumnOrder(card.parentNode.id).includes(card.id))
            .sort((left, right) => savedColumnOrder(left.parentNode.id).indexOf(left.id)
                - savedColumnOrder(right.parentNode.id).indexOf(right.id))
            .forEach(applySavedPanelPosition);
        return true;
    };

    const insertPanel = () => {
        if (document.getElementById(PANEL_ID)) {
            return true;
        }
        if (!document.getElementById('currencyContainer') && !findTrackerContainer()) {
            return false;
        }
        buildPanel();
        buildCrawlerPanel();
        buildCloudPanel();
        placeAllPanels();
        refreshPanel();
        return true;
    };

    // SortModules runs from Save.load, long after document-idle, and strands
    // anything inserted earlier.
    const patchSortModules = () => {
        if (typeof window === 'undefined' || typeof SortModules !== 'function') {
            return;
        }
        const originalSortModules = SortModules;
        window.SortModules = (...sortArguments) => {
            const result = originalSortModules(...sortArguments);
            placeAllPanels();
            return result;
        };
    };

    /* ===================== auto-clicker   ===================== */
    // ---------------------------------------------------------------------
    // Auto clicker
    // ---------------------------------------------------------------------

    // Only states whose view exposes a click attack; Battle Frontier has none.
    // Dungeons go direct: handleInteraction would leave from the entrance.
    const clickAttack = () => {
        switch (App.game.gameState) {
            case gameStates().fighting:
                Battle.clickAttack();
                break;
            case gameStates().gym:
                GymBattle.clickAttack();
                break;
            case gameStates().dungeon:
                if (DungeonRunner.fighting() && !DungeonBattle.catching()) {
                    DungeonBattle.clickAttack();
                }
                break;
            case gameStates().temporaryBattle:
                TemporaryBattleBattle.clickAttack();
                break;
            default:
                break;
        }
    };

    const clickerTick = () => {
        if (!isClickerRunning || !App.game) {
            return;
        }
        clickAttack();
    };

    contributeToggle('helperClickerToggle', 'Auto Clicker [N]',
        'Click attacks on routes, gyms, dungeons and temporary battles.',
        () => isClickerRunning,
        (isOn) => { isClickerRunning = isOn; });

    /* ===================== frontier-restart ===================== */
    // ---------------------------------------------------------------------
    // Battle Frontier auto restart
    // ---------------------------------------------------------------------

    // battleLost is the game's own loss signal; battleQuit never reaches it.
    // start(true) skips the confirm start(false) would block on.
    const patchBattleLost = () => {
        const originalBattleLost = BattleFrontierRunner.battleLost.bind(BattleFrontierRunner);
        BattleFrontierRunner.battleLost = (...lostArguments) => {
            const result = originalBattleLost(...lostArguments);
            if (isFrontierRestartRunning) {
                // tick() carries on and subtracts one GYM_TICK from the timer
                // start() just reset. One tick of drift, not worth deferring for.
                BattleFrontierRunner.start(true);
            }
            return result;
        };
    };

    contributeToggle('helperFrontierToggle', 'Frontier Restart',
        'Starts a new Battle Frontier run when one ends in a loss.',
        () => isFrontierRestartRunning,
        (isOn) => { isFrontierRestartRunning = isOn; });

    /* ===================== crawler        ===================== */
    // ---------------------------------------------------------------------
    // Dungeon crawler
    // ---------------------------------------------------------------------

    const currentFloor = () => DungeonRunner.map.playerPosition().floor;
    const currentFloorSize = () => DungeonRunner.map.floorSizes[currentFloor()];
    const currentFloorBoard = () => DungeonRunner.map.board()[currentFloor()];
    const currentFloorTiles = () => currentFloorBoard().flat();

    const tileIndex = (position, floorSize) => position.y * floorSize + position.x;

    // Port of DungeonCrawler._getEdges. Weight belongs to the destination tile.
    const buildAdjacency = (floorSize, shouldAvoidEnemies) => {
        const board = currentFloorBoard();
        const enemyPenalty = floorSize * floorSize;
        const adjacency = new Map();

        for (let row = 0; row < floorSize; row++) {
            for (let column = 0; column < floorSize; column++) {
                const neighbourPositions = [];
                if (column - 1 >= 0) {
                    neighbourPositions.push({ x: column - 1, y: row });
                }
                if (column + 1 < floorSize) {
                    neighbourPositions.push({ x: column + 1, y: row });
                }
                if (row - 1 >= 0) {
                    neighbourPositions.push({ x: column, y: row - 1 });
                }
                if (row + 1 < floorSize) {
                    neighbourPositions.push({ x: column, y: row + 1 });
                }

                const weightedNeighbours = neighbourPositions.map((neighbourPosition) => {
                    const neighbourTile = board[neighbourPosition.y][neighbourPosition.x];
                    let weight;
                    if (neighbourTile.isVisited || neighbourTile.type() === tileTypes().empty) {
                        weight = 0;
                    } else if (neighbourTile.type() === tileTypes().enemy) {
                        // Hunting enemies makes crossing one progress, not a detour.
                        weight = shouldAvoidEnemies ? enemyPenalty : 1;
                    } else {
                        weight = 1;
                    }
                    return { weight, position: neighbourPosition };
                });

                adjacency.set(tileIndex({ x: column, y: row }, floorSize), weightedNeighbours);
            }
        }

        return adjacency;
    };

    // Port of DungeonCrawler._shortestPath, minus the start tile. Linear scan
    // not a heap: the board caps at 10x10.
    const findCheapestPath = (startPosition, goalPosition, shouldAvoidEnemies = true) => {
        const floorSize = currentFloorSize();
        const tileCount = floorSize * floorSize;
        const adjacency = buildAdjacency(floorSize, shouldAvoidEnemies);
        const goalIndex = tileIndex(goalPosition, floorSize);

        const distances = new Array(tileCount).fill(Infinity);
        const previous = new Array(tileCount).fill(null);
        const isSettled = new Array(tileCount).fill(false);
        distances[tileIndex(startPosition, floorSize)] = 0;

        for (let visited = 0; visited < tileCount; visited++) {
            let nearestIndex = -1;
            for (let candidateIndex = 0; candidateIndex < tileCount; candidateIndex++) {
                if (isSettled[candidateIndex]) {
                    continue;
                }
                if (nearestIndex === -1 || distances[candidateIndex] < distances[nearestIndex]) {
                    nearestIndex = candidateIndex;
                }
            }

            if (nearestIndex === -1 || distances[nearestIndex] === Infinity) {
                break;
            }
            if (nearestIndex === goalIndex) {
                break;
            }
            isSettled[nearestIndex] = true;

            const nearestPosition = {
                x: nearestIndex % floorSize,
                y: Math.floor(nearestIndex / floorSize),
            };

            adjacency.get(nearestIndex).forEach((neighbour) => {
                const neighbourIndex = tileIndex(neighbour.position, floorSize);
                const candidateDistance = distances[nearestIndex] + neighbour.weight;
                if (candidateDistance < distances[neighbourIndex]) {
                    distances[neighbourIndex] = candidateDistance;
                    previous[neighbourIndex] = nearestPosition;
                }
            });
        }

        const path = [];
        let cursor = goalPosition;
        while (cursor && !(cursor.x === startPosition.x && cursor.y === startPosition.y)) {
            path.unshift(cursor);
            cursor = previous[tileIndex(cursor, floorSize)];
        }

        return { distance: distances[goalIndex], path };
    };

    // generateMap only places a boss on the final floor; elsewhere it is a ladder.
    const findFloorExit = (tiles) => tiles.find((tile) => tile.type() === tileTypes().boss)
        ?? tiles.find((tile) => tile.type() === tileTypes().ladder)
        ?? null;

    // Ports of findAllChests and findBoss, minus their exploration phases.
    const chestSettingFor = (tile) => chestSettings[tile.metadata?.tier] ?? UNKNOWN_CHEST_SETTING;

    // One rule for both targeting and the tile underfoot.
    const wantsChest = (tile) => isOpeningChests && chestSettingFor(tile).isEnabled;

    // DungeonBattle rewrites a defeated enemy tile to empty.
    const remainingEnemyTiles = (tiles) => (isClearingEnemies
        ? tiles.filter((tile) => tile.type() === tileTypes().enemy)
        : []);

    const pickTarget = (playerPosition) => {
        const tiles = currentFloorTiles();

        // Enemies go first: every chest opened makes the rest of them tougher.
        const enemyTiles = remainingEnemyTiles(tiles);
        if (enemyTiles.length) {
            const rankedEnemies = enemyTiles.map((enemyTile) => ({
                distance: findCheapestPath(playerPosition, enemyTile.position, false).distance,
                tile: enemyTile,
            }));
            rankedEnemies.sort((left, right) => left.distance - right.distance);
            return rankedEnemies[0].tile;
        }

        // Rarities switched off in the panel are not targets, and are left shut
        // even when a step lands on one, so they never inflate enemy health.
        const chestTiles = tiles.filter((tile) => tile.type() === tileTypes().chest && wantsChest(tile));

        if (chestTiles.length) {
            const rankedChests = chestTiles.map((chestTile) => {
                const { distance } = findCheapestPath(playerPosition, chestTile.position);
                const priority = Math.max(MINIMUM_CHEST_PRIORITY, chestSettingFor(chestTile).priority);
                return { heuristic: distance / priority, tile: chestTile };
            });
            rankedChests.sort((left, right) => left.heuristic - right.heuristic);
            return rankedChests[0].tile;
        }

        // Every wanted chest is collected, so head for the exit.
        return findFloorExit(tiles);
    };

    // "On a dungeon" means either already inside one, or standing in a town that
    // has one to enter.
    const isAtDungeon = () => {
        if (!App.game) {
            return false;
        }
        if (App.game.gameState === gameStates().dungeon) {
            return true;
        }
        return App.game.gameState === gameStates().town && !!player?.town?.dungeon;
    };

    // A stop the player asked for, there and then, gets no sound.
    const stopCrawler = (message, isFinished = false) => {
        isCrawlerRunning = false;
        shouldStopAfterCurrentRun = false;
        if (message) {
            notify(message);
        }
        if (isFinished) {
            playDoneSound();
        }
        refreshPanel();
    };

    // Re-enters the dungeon the player is standing on top of, the way
    // DungeonGuide.end does when it has clears left to spend.
    const startNextDungeonRun = () => {
        const dungeon = player.town?.dungeon;
        if (!dungeon) {
            stopCrawler('Stopped — not standing on a dungeon', true);
            return;
        }
        if (!DungeonRunner.canStartDungeon(dungeon)) {
            stopCrawler(`Stopped after ${dungeonRunsAttempted} — cannot enter (tokens or requirements)`, true);
            return;
        }

        DungeonRunner.map?.board([]);
        DungeonRunner.initializeDungeon(dungeon);
    };

    // hasAccessToTile allows any visited tile or its neighbours, so explored
    // stretches collapse into one move.
    const furthestReachableStep = (path, floor) => {
        for (let index = path.length - 1; index >= 0; index--) {
            const step = path[index];
            if (DungeonRunner.map.hasAccessToTile(new Point(step.x, step.y, floor))) {
                return step;
            }
        }
        return null;
    };

    // Returns false when there is nothing more to do this tick.
    const takeDungeonStep = () => {
        // Moves are rejected outright while a battle is up (hasAccessToTile), so
        // let the auto clicker and the passive attack tick resolve it first.
        if (DungeonRunner.fighting() || DungeonBattle.catching()) {
            return false;
        }

        const standingTile = DungeonRunner.map.currentTile();
        const standingType = standingTile.type();

        // Each chest opened adds 20% of base health to every later enemy and the
        // boss, so only wanted ones are opened, and only once enemies are gone.
        // Crossing the tile is still free.
        const playerPosition = DungeonRunner.map.playerPosition();
        const targetTile = pickTarget(playerPosition);

        // The exit is only used once it is the target, or a path across the boss
        // tile would start the fight before the chests are open.
        const isStandingOnTarget = targetTile?.position.x === playerPosition.x
            && targetTile?.position.y === playerPosition.y;
        const isInteractive = (isStandingOnTarget
                && (standingType === tileTypes().boss || standingType === tileTypes().ladder))
            || (standingType === tileTypes().chest && wantsChest(standingTile)
                && !remainingEnemyTiles(currentFloorTiles()).length);

        if (isInteractive) {
            // Safe from the dungeonLeave branch: entrance is never interactive here.
            DungeonRunner.handleInteraction(GameConstants.DungeonInteractionSource.Click);
            return false;
        }

        if (!targetTile) {
            return false;
        }

        // Enemy hunting walks into fights on purpose, so the avoid-enemies
        // weighting would fight the target it was given.
        const { path } = findCheapestPath(playerPosition, targetTile.position,
            targetTile.type() !== tileTypes().enemy);
        if (!path.length) {
            return false;
        }

        const nextStep = furthestReachableStep(path, playerPosition.floor) ?? path[0];
        DungeonRunner.map.moveToCoordinates(nextStep.x, nextStep.y);

        // A refused move would otherwise spin the loop below doing nothing.
        const movedTo = DungeonRunner.map.playerPosition();
        return movedTo.x === nextStep.x && movedTo.y === nextStep.y;
    };

    const walkDungeon = () => {
        for (let move = 0; move < MAX_MOVES_PER_TICK; move++) {
            if (!takeDungeonStep()) {
                return;
            }
        }
    };

    // Walking only. Ending a run is an event now, not something sampled here.
    const crawlerTick = () => {
        if (!App.game) {
            return;
        }
        if (App.game.gameState !== gameStates().dungeon || DungeonRunner.dungeonFinished()) {
            return;
        }
        if (!isCrawlerRunning) {
            return;
        }
        walkDungeon();
    };

    // dungeonFinished is the one observable every ending funnels through. Any
    // ending is an attempt, so an unwinnable dungeon still terminates.
    const handleDungeonFinished = (isFinished) => {
        if (!isFinished) {
            return;
        }

        if (!isCrawlerRunning) {
            return;
        }

        dungeonRunsAttempted++;
        if (DungeonRunner.defeatedBoss()) {
            dungeonRunsCleared++;
        }

        if (dungeonRunsAttempted >= dungeonRunsRequested) {
            stopCrawler(`Ran ${dungeonRunsAttempted} dungeon${dungeonRunsAttempted === 1 ? '' : 's'} — ${dungeonRunsCleared} cleared`, true);
            return;
        }

        // The graceful stop lands here rather than mid-run, so the dungeon tokens
        // already spent on this attempt are not thrown away.
        if (shouldStopAfterCurrentRun) {
            stopCrawler(`Stopped after ${dungeonRunsAttempted} of ${dungeonRunsRequested} — ${dungeonRunsCleared} cleared`, true);
            return;
        }

        // returnToTown() has not run yet, so yield before opening the next run.
        setTimeout(() => {
            if (isCrawlerRunning) {
                startNextDungeonRun();
            }
        }, 0);
    };

    // A timeout and a deliberate exit both leave defeatedBoss null, so without
    // this the crawler would walk the player straight back in.
    const patchDungeonLeave = () => {
        const originalDungeonLeave = DungeonRunner.dungeonLeave.bind(DungeonRunner);
        DungeonRunner.dungeonLeave = (...leaveArguments) => {
            if (isCrawlerRunning) {
                stopCrawler('Crawler stopped — you left the dungeon');
            }
            return originalDungeonLeave(...leaveArguments);
        };
    };

    const startCrawler = () => {
        // Starting anywhere else would just idle: the tick only acts inside a
        // dungeon or on a town that can enter one.
        if (!isAtDungeon()) {
            notify('Stand on a dungeon to start the crawler');
            return;
        }

        dungeonRunsAttempted = 0;
        dungeonRunsCleared = 0;
        shouldStopAfterCurrentRun = false;
        isCrawlerRunning = true;
        const goals = [isClearingEnemies && 'enemies', isOpeningChests && 'chests', 'boss'].filter(Boolean);
        notify(`Crawling ${dungeonRunsRequested} dungeon${dungeonRunsRequested === 1 ? '' : 's'} — ${goals.join(', ')}`);

        // Standing in the town, so nothing would happen until the first run is
        // opened. Inside a dungeon already, the walking tick takes it from here.
        if (App.game.gameState !== gameStates().dungeon) {
            startNextDungeonRun();
        }
        refreshPanel();
    };

    const toggleCrawler = () => {
        if (!isCrawlerRunning) {
            startCrawler();
            return;
        }

        // Already winding down, so this press is a change of mind.
        if (shouldStopAfterCurrentRun) {
            shouldStopAfterCurrentRun = false;
            notify('Resuming attempts');
            refreshPanel();
            return;
        }

        // Between attempts there is nothing to finish, and arming would buy one
        // more dungeon nobody asked for. Stop outright instead.
        if (App.game.gameState !== gameStates().dungeon) {
            stopCrawler(`Stopped at ${dungeonRunsAttempted} of ${dungeonRunsRequested} — ${dungeonRunsCleared} cleared`);
            return;
        }

        shouldStopAfterCurrentRun = true;
        notify(`Finishing attempt ${dungeonRunsAttempted + 1}, then stopping`);
        refreshPanel();
    };

    // ---------------------------------------------------------------------
    // Crawler panel
    // ---------------------------------------------------------------------

    const buildCrawlerPanel = () => {
        // display:none rather than detaching, so it keeps its place in the
        // saved order while hidden.
        const { panel, body } = buildCard(CRAWLER_PANEL_ID, CRAWLER_PANEL_BODY_ID, 'Dungeon Crawler', 'sortable');

        // Independent toggles; the boss is always fought, so neither is a mode.
        const goalRow = buildRow();
        const goalGroup = buildElement('div', 'btn-group btn-block');
        const enemiesButton = buildElement('button', 'btn', CRAWLER_ENEMIES_LABEL);
        enemiesButton.addEventListener('click', () => {
            isClearingEnemies = !isClearingEnemies;
            refreshPanel();
        });
        const chestsButton = buildElement('button', 'btn', CRAWLER_CHESTS_LABEL);
        chestsButton.addEventListener('click', () => {
            isOpeningChests = !isOpeningChests;
            refreshPanel();
        });
        goalGroup.appendChild(enemiesButton);
        goalGroup.appendChild(chestsButton);
        goalRow.appendChild(goalGroup);
        body.appendChild(goalRow);

        // Hidden while chests are off, where nothing is collected.
        const chestBlock = buildElement('div', 'mb-2');
        // Five columns of inputs outrun a narrow card before the panel itself
        // wraps, so the table scrolls inside the block rather than the card.
        chestBlock.style.overflowX = 'auto';

        const chestTable = buildElement('table', 'table table-sm table-borderless text-center mb-0');
        const headerRow = buildElement('tr');
        const enabledRow = buildElement('tr');
        const priorityRow = buildElement('tr');

        const chestControls = {};
        CHEST_RARITIES.forEach((rarity) => {
            const header = buildElement('th', 'text-capitalize align-middle p-1', rarity);
            headerRow.appendChild(header);

            const enabledCell = buildElement('td', 'align-middle p-1');
            const enabledInput = buildElement('input');
            enabledInput.type = 'checkbox';
            enabledInput.checked = chestSettings[rarity].isEnabled;
            enabledInput.addEventListener('change', () => {
                chestSettings[rarity].isEnabled = enabledInput.checked;
                refreshPanel();
            });
            enabledCell.appendChild(enabledInput);
            enabledRow.appendChild(enabledCell);

            const priorityCell = buildElement('td', 'align-middle p-1');
            const priorityInput = buildNumberInput(chestSettings[rarity].priority, MINIMUM_CHEST_PRIORITY);
            priorityInput.classList.add('mx-auto');
            priorityInput.step = '0.05';
            priorityInput.style.width = '4.5rem';
            priorityInput.addEventListener('change', () => {
                const parsed = parseFloat(priorityInput.value);
                chestSettings[rarity].priority = Number.isFinite(parsed) && parsed >= MINIMUM_CHEST_PRIORITY
                    ? parsed
                    : DEFAULT_CHEST_PRIORITIES[rarity];
                priorityInput.value = String(chestSettings[rarity].priority);
                refreshPanel();
            });
            priorityCell.appendChild(priorityInput);
            priorityRow.appendChild(priorityCell);

            // `label` is the header cell now - it is what dims for a rarity that
            // has been switched off.
            chestControls[rarity] = { enabledInput, priorityInput, label: header };
        });

        const tableHead = buildElement('thead');
        tableHead.appendChild(headerRow);
        const tableBody = buildElement('tbody');
        tableBody.appendChild(enabledRow);
        tableBody.appendChild(priorityRow);
        chestTable.appendChild(tableHead);
        chestTable.appendChild(tableBody);
        chestBlock.appendChild(chestTable);
        body.appendChild(chestBlock);

        // Attempt count and the start/stop button share a row.
        const runsRow = buildRow();
        runsRow.appendChild(buildElement('span', 'text-nowrap', 'Attempts'));
        const runsInput = buildNumberInput(dungeonRunsRequested, 1);
        runsInput.addEventListener('change', () => {
            const parsed = parseInt(runsInput.value, 10);
            dungeonRunsRequested = Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_DUNGEON_RUNS;
            runsInput.value = String(dungeonRunsRequested);
            refreshPanel();
        });
        runsRow.appendChild(runsInput);

        // flex-fill rather than btn-block: btn-block forces its own line.
        const crawlerButton = buildElement('button', 'btn flex-fill text-nowrap');
        crawlerButton.addEventListener('click', toggleCrawler);
        runsRow.appendChild(crawlerButton);
        body.appendChild(runsRow);

        controlElements.enemiesButton = enemiesButton;
        controlElements.chestsButton = chestsButton;
        controlElements.chestBlock = chestBlock;
        controlElements.chestControls = chestControls;
        controlElements.runsInput = runsInput;
        controlElements.crawlerButton = crawlerButton;
        controlElements.crawlerPanel = panel;
        return panel;
    };

    function refreshCrawlerControls() {
        if (!controlElements.crawlerButton) {
            return;
        }

        // Stays up while running even if the player wanders off, or there would
        // be no way to stop.
        const shouldShow = isAtDungeon() || isCrawlerRunning;
        controlElements.crawlerPanel.style.display = shouldShow ? '' : 'none';

        setButtonState(controlElements.enemiesButton, isClearingEnemies, CRAWLER_ENEMIES_LABEL);
        setButtonState(controlElements.chestsButton, isOpeningChests, CRAWLER_CHESTS_LABEL);

        controlElements.chestBlock.style.display = isOpeningChests ? '' : 'none';
        CHEST_RARITIES.forEach((rarity) => {
            const controls = controlElements.chestControls[rarity];
            // A rarity that is switched off has nothing to prioritise.
            controls.priorityInput.disabled = !chestSettings[rarity].isEnabled;
            controls.label.style.opacity = chestSettings[rarity].isEnabled ? '1' : '0.5';
        });

        controlElements.runsInput.disabled = isCrawlerRunning;
        const canStartCrawler = isCrawlerRunning || isAtDungeon();
        controlElements.crawlerButton.disabled = !canStartCrawler;

        // Green to go, red to stop, amber while winding down. Grey only when the
        // button cannot do anything, so it reads as unavailable rather than idle.
        const progress = `${dungeonRunsAttempted}/${dungeonRunsRequested}, ${dungeonRunsCleared} cleared`;
        if (!isCrawlerRunning) {
            setButtonVariant(controlElements.crawlerButton, canStartCrawler ? 'success' : 'secondary',
                canStartCrawler ? 'Start crawler' : 'Start crawler — not on a dungeon');
        } else if (shouldStopAfterCurrentRun) {
            setButtonVariant(controlElements.crawlerButton, 'warning', `Stopping after this attempt (${progress})`);
        } else {
            setButtonVariant(controlElements.crawlerButton, 'danger', `Stop (${progress})`);
        }

    }

    /* ===================== safari         ===================== */
    // ---------------------------------------------------------------------
    // Safari walking
    // ---------------------------------------------------------------------

    const SAFARI_DIRECTIONS = [
        { name: 'up', x: 0, y: -1 },
        { name: 'down', x: 0, y: 1 },
        { name: 'left', x: -1, y: 0 },
        { name: 'right', x: 1, y: 0 },
    ];

    // TS `private` is erased at runtime, and nothing public exposes the player's tile.
    const safariPlayerPosition = () => Safari.playerXY;

    const isSafariWalkable = (x, y) => {
        const row = Safari.grid?.[y];
        return !!row && x >= 0 && x < row.length
            && GameConstants.SAFARI_LEGAL_WALK_BLOCKS.includes(row[x])
            && !!Safari.accessibleTiles?.[y]?.[x];
    };

    // Where a step can roll an encounter: grass, and water in the Alola pond.
    const isSafariEncounterTile = (x, y) => {
        const tile = Safari.grid[y][x];
        return tile === GameConstants.SafariTile.grass
            || GameConstants.SAFARI_WATER_BLOCKS.includes(tile);
    };

    // Encounters interrupt the trip, so grass and water cost more without being banned.
    const plainSafariTileCost = (x, y) => (isSafariEncounterTile(x, y) ? SAFARI_ENCOUNTER_TILE_COST : 1);

    // Linear scan, not a heap: a few hundred tiles, searched once per tile.
    // `steps` is the walk length of the cheapest path, which is what a despawn counts.
    const searchSafariMap = (start = safariPlayerPosition(), tileCost = plainSafariTileCost) => {
        const width = Safari.grid[0].length;
        const tileCount = width * Safari.grid.length;
        const startIndex = start.y * width + start.x;

        const distances = new Array(tileCount).fill(Infinity);
        const steps = new Array(tileCount).fill(Infinity);
        const previous = new Array(tileCount).fill(-1);
        const isSettled = new Array(tileCount).fill(false);
        distances[startIndex] = 0;
        steps[startIndex] = 0;

        for (let settled = 0; settled < tileCount; settled++) {
            let nearest = -1;
            for (let index = 0; index < tileCount; index++) {
                if (!isSettled[index] && (nearest === -1 || distances[index] < distances[nearest])) {
                    nearest = index;
                }
            }
            if (nearest === -1 || distances[nearest] === Infinity) {
                break;
            }
            isSettled[nearest] = true;

            const x = nearest % width;
            const y = Math.floor(nearest / width);
            SAFARI_DIRECTIONS.forEach((direction) => {
                const nextX = x + direction.x;
                const nextY = y + direction.y;
                if (!isSafariWalkable(nextX, nextY)) {
                    return;
                }
                const nextIndex = nextY * width + nextX;
                const cost = tileCost(nextX, nextY);
                if (distances[nearest] + cost < distances[nextIndex]) {
                    distances[nextIndex] = distances[nearest] + cost;
                    steps[nextIndex] = steps[nearest] + 1;
                    previous[nextIndex] = nearest;
                }
            });
        }

        return { width, distances, steps, previous, startIndex };
    };

    const firstSafariStepToward = (search, goalIndex) => {
        let cursor = goalIndex;
        while (search.previous[cursor] !== search.startIndex) {
            cursor = search.previous[cursor];
            if (cursor === -1) {
                return null;
            }
        }
        return { x: cursor % search.width, y: Math.floor(cursor / search.width) };
    };

    // Distance 0 is the player's own tile: standing still rolls nothing.
    const nearestSafariTile = (search, tiles) => {
        let best = null;
        tiles.forEach((tile) => {
            const index = tile.y * search.width + tile.x;
            const distance = search.distances[index];
            if (distance === Infinity || distance === 0) {
                return;
            }
            if (!best || distance < best.distance) {
                best = { index, distance };
            }
        });
        return best;
    };

    const safariEncounterTiles = (environment = null) => {
        const tiles = [];
        for (let y = 0; y < Safari.grid.length; y++) {
            for (let x = 0; x < Safari.grid[y].length; x++) {
                const isWater = GameConstants.SAFARI_WATER_BLOCKS.includes(Safari.grid[y][x]);
                const isInEnvironment = environment === null
                    || (environment === SafariEnvironments.Water) === isWater;
                if (isSafariWalkable(x, y) && isSafariEncounterTile(x, y) && isInEnvironment) {
                    tiles.push({ x, y });
                }
            }
        }
        return tiles;
    };

    // Inside a grass patch every neighbour ties on cost, so it keeps wandering it.
    const pickSafariTarget = (search) => {
        const target = nearestSafariTile(search, Safari.itemGrid())
            ?? nearestSafariTile(search, Safari.pokemonGrid())
            ?? nearestSafariTile(search, safariEncounterTiles());
        return target ? target.index : null;
    };

    // ---------------------------------------------------------------------
    // Contagious focus
    // ---------------------------------------------------------------------

    // Before paying, activeRegion still names the last run's Safari.
    const safariRegion = () => (Safari.inProgress() ? Safari.activeRegion() : player.region);

    // Only Contagious gains EVs from a catch; Resistant has nothing left to gain.
    const safariContagiousEncounters = () => {
        // Boot runs on the save-select screen: `player` and App.game only exist once a save loads.
        if (typeof SafariPokemonList === 'undefined' || !App.game?.party || typeof player === 'undefined' || !player) {
            return [];
        }
        const encounters = SafariPokemonList.list[safariRegion()]?.() ?? [];
        return encounters.filter((encounter) => encounter.isAvailable()
            && App.game.party.getPokemonByName(encounter.name)?.pokerus === GameConstants.Pokerus.Contagious);
    };

    // A random encounter draws by weight from its tile's pool, so the target share decides.
    const safariTargetShare = (environment, targetNames) => {
        const pool = (SafariPokemonList.list[safariRegion()]?.() ?? [])
            .filter((encounter) => encounter.isAvailable() && encounter.environments.includes(environment));
        const total = pool.reduce((sum, encounter) => sum + encounter.weight, 0);
        const wanted = pool.filter((encounter) => targetNames.has(encounter.name))
            .reduce((sum, encounter) => sum + encounter.weight, 0);
        return total > 0 ? wanted / total : 0;
    };

    // Null when off or nothing is left to hunt: the run then plays as a plain one.
    const currentSafariFocus = () => {
        if (!isSafariContagiousFocus) {
            return null;
        }
        const targetNames = new Set(safariContagiousEncounters().map((encounter) => encounter.name));
        if (!targetNames.size) {
            return null;
        }
        const environment = safariTargetShare(SafariEnvironments.Water, targetNames)
            > safariTargetShare(SafariEnvironments.Grass, targetNames)
            ? SafariEnvironments.Water : SafariEnvironments.Grass;
        return { targetNames, environment };
    };

    // Shinies and new species are worth a ball whatever their Pokerus.
    const isWantedSafariPokemon = (pokemon, focus) => focus.targetNames.has(pokemon.name)
        || pokemon.shiny || !App.game.party.alreadyCaughtPokemon(pokemon.id);

    const focusedSafariTileCost = (focus) => (x, y) => (Safari.pokemonGrid()
        .some((pokemon) => pokemon.x === x && pokemon.y === y && !isWantedSafariPokemon(pokemon, focus))
        ? SAFARI_BYSTANDER_TILE_COST
        : (isSafariEncounterTile(x, y) ? SAFARI_FOCUSED_ENCOUNTER_TILE_COST : 1));

    // A spawn loses a step as each step starts, so arriving on its last one is too late.
    const nearestReachableSafariPokemon = (search, focus) => {
        let best = null;
        Safari.pokemonGrid().forEach((pokemon) => {
            const index = pokemon.y * search.width + pokemon.x;
            const distance = search.distances[index];
            if (!isWantedSafariPokemon(pokemon, focus) || distance === 0 || !(search.steps[index] < pokemon.steps)) {
                return;
            }
            if (!best || distance < best.distance) {
                best = { index, distance, pokemon };
            }
        });
        return best;
    };

    // Ranked like crawler chests: distance over priority, so a target edges out an equally near item.
    const pickFocusedSafariTarget = (search, focus) => {
        const chased = nearestReachableSafariPokemon(search, focus);
        const item = nearestSafariTile(search, Safari.itemGrid());
        if (chased && (!item || chased.distance / SAFARI_TARGET_PRIORITY <= item.distance)) {
            return chased.index;
        }
        return item?.index
            ?? nearestSafariTile(search, safariEncounterTiles(focus.environment))?.index
            ?? nearestSafariTile(search, safariEncounterTiles())?.index
            ?? null;
    };

    const safariDirectionTo = (from, to) => SAFARI_DIRECTIONS
        .find((direction) => from.x + direction.x === to.x && from.y + direction.y === to.y);

    const nextSafariDirection = () => {
        const focus = currentSafariFocus();
        const tileCost = focus ? focusedSafariTileCost(focus) : plainSafariTileCost;
        const search = searchSafariMap(safariPlayerPosition(), tileCost);
        const targetIndex = focus ? pickFocusedSafariTarget(search, focus) : pickSafariTarget(search);
        const playerPosition = safariPlayerPosition();
        const step = targetIndex === null ? null : firstSafariStepToward(search, targetIndex);
        if (step) {
            return safariDirectionTo(playerPosition, step).name;
        }

        // Walled in: a step still advances the spawn timer.
        return SAFARI_DIRECTIONS.find((candidate) => isSafariWalkable(
            playerPosition.x + candidate.x, playerPosition.y + candidate.y))?.name ?? null;
    };

    // A held arrow key's calls: mid-walk, move() queues a turn, so the walk never pauses.
    const holdSafariDirection = (direction) => {
        const held = Safari.queue[0] ?? null;
        if (held === direction) {
            return;
        }
        if (direction) {
            Safari.move(direction);
        }
        if (held) {
            Safari.stop(held);
        }
    };

    // playerXY updates as a step starts, so steering on entry beats the next step.
    let safariSteeredTile = null;

    const walkSafari = () => {
        const position = safariPlayerPosition();
        const tileKey = `${position.x},${position.y}`;
        if (Safari.isMoving || Safari.walking) {
            // Released and coasting to a stop, or this tile is already steered.
            if (!Safari.walking || tileKey === safariSteeredTile) {
                return;
            }
        }
        safariSteeredTile = tileKey;
        holdSafariDirection(nextSafariDirection());
    };

    // ---------------------------------------------------------------------
    // Safari battles
    // ---------------------------------------------------------------------

    // Wiki "Catch Rate Table": base catch rate, Magic Ball none / level 5, level ranges.
    // RR Razz then Rock, NR Nanab then Rock, R Razz alone.
    const SAFARI_OPENER_TABLE = [
        [3, '1-40:RR', '1-40:RR'],
        [5, '1-40:RR', '1-40:RR'],
        [6, '1-40:RR', '1-40:RR'],
        [10, '1-40:RR', '1-40:RR'],
        [15, '1-40:RR', '1-40:RR'],
        [20, '1-40:RR', '1-40:RR'],
        [25, '1-40:RR', '1-40:RR'],
        [30, '1-40:RR', '1-40:RR'],
        [35, '1-40:RR', '1-40:RR'],
        [45, '1-40:RR', '1-40:RR'],
        [50, '1-40:RR', '1-40:RR'],
        [55, '1-40:RR', '1-40:RR'],
        [60, '1-40:RR', '1-39:RR,40-40:NR'],
        [65, '1-40:RR', '1-36:RR,37-40:NR'],
        [70, '1-40:RR', '1-34:RR,35-40:NR'],
        [75, '1-40:RR', '1-31:RR,32-40:NR'],
        [80, '1-40:RR', '1-29:RR,30-40:NR'],
        [90, '1-40:RR', '1-24:RR,25-40:NR'],
        [100, '1-40:RR', '1-20:RR,21-40:NR'],
        [120, '1-39:RR,40-40:NR', '1-13:RR,14-40:NR'],
        [125, '1-36:RR,37-40:NR', '1-11:RR,12-40:NR'],
        [127, '1-35:RR,36-40:NR', '1-11:RR,12-40:NR'],
        [130, '1-34:RR,35-40:NR', '1-10:RR,11-40:NR'],
        [140, '1-29:RR,30-40:NR', '1-6:RR,7-40:NR'],
        [145, '1-27:RR,28-40:NR', '1-5:RR,6-40:NR'],
        [150, '1-24:RR,25-40:NR', '1-4:RR,5-40:NR'],
        [155, '1-22:RR,23-40:NR', '1-2:RR,3-40:NR'],
        [160, '1-20:RR,21-40:NR', '1-1:RR,2-40:NR'],
        [170, '1-16:RR,17-40:NR', '1-40:NR'],
        [180, '1-13:RR,14-40:NR', '1-39:NR,40-40:R'],
        [190, '1-10:RR,11-40:NR', '1-37:NR,38-40:R'],
        [200, '1-6:RR,7-40:NR', '1-36:NR,37-40:R'],
        [205, '1-5:RR,6-40:NR', '1-35:NR,36-40:R'],
        [220, '1-1:RR,2-40:NR', '1-33:NR,34-40:R'],
        [225, '1-40:NR', '1-33:NR,34-40:R'],
        [235, '1-40:NR', '1-31:NR,32-40:R'],
        [255, '1-37:NR,38-40:R', '1-28:NR,29-40:R'],
    ];

    const SAFARI_OPENER_STEPS = {
        RR: ['Razz', 'rock'],
        NR: ['Nanab', 'rock'],
        R: ['Razz'],
    };

    // Magic Ball gives 5-10%; the table has only 0 and 10, so the nearer column wins.
    const usesMagicBallColumn = () => {
        try {
            return App.game.oakItems.calculateBonus(OakItemType.Magic_Ball) >= 7.5;
        } catch (error) {
            return false;
        }
    };

    const safariOpenerCode = (catchRate, level, hasMagicBall) => {
        const row = SAFARI_OPENER_TABLE.reduce((best, candidate) =>
            (Math.abs(candidate[0] - catchRate) < Math.abs(best[0] - catchRate) ? candidate : best));
        const ranges = row[hasMagicBall ? 2 : 1].split(',');
        const match = ranges.find((range) => {
            const [low, high] = range.split(':')[0].split('-').map(Number);
            return level >= low && level <= high;
        }) ?? ranges[ranges.length - 1];
        return match.split(':')[1];
    };

    // No berry, no opener: a Rock alone doubles the escape chance for nothing.
    const safariOpenerFor = (enemy) => {
        if (enemy.catchFactor >= 100) {
            return [];
        }
        const code = safariOpenerCode(enemy.baseCatchFactor * 6, Safari.safariLevel(), usesMagicBallColumn());
        const steps = SAFARI_OPENER_STEPS[code] ?? [];
        const hasBerries = steps.every((step) => step === 'rock' || Number(BaitList[step].amount()) > 0);
        return hasBerries ? [...steps] : [];
    };

    // throwBait reads the selection synchronously, so it is restored at once.
    const throwSafariBerry = (berryName) => {
        const previousBait = SafariBattle.selectedBait();
        SafariBattle.selectedBait(BaitList[berryName]);
        SafariBattle.throwBait();
        SafariBattle.selectedBait(previousBait);
    };

    let safariPlanEnemy = null;
    let safariPlanSteps = [];

    const fightSafariBattle = () => {
        // Every action is a long animation chain; busy() is the game's own gate.
        if (SafariBattle.busy()) {
            return;
        }
        // Bootstrap drops a hide while the modal is opening, which a background tab stretches out.
        if ($('#safariBattleModal').data('bs.modal')?._isTransitioning) {
            return;
        }
        const enemy = SafariBattle.enemy;
        if (enemy !== safariPlanEnemy) {
            safariPlanEnemy = enemy;
            const focus = currentSafariFocus();
            // Running is free; a ball is the run's only cost.
            safariPlanSteps = (focus && !isWantedSafariPokemon(enemy, focus)) ? ['run'] : safariOpenerFor(enemy);
        }

        // Kept rather than shifted: a run that did not start is tried again, never a ball.
        const step = safariPlanSteps[0] === 'run' ? 'run' : safariPlanSteps.shift();
        if (step === 'run') {
            SafariBattle.run();
        } else if (step === 'rock') {
            SafariBattle.throwRock();
        } else if (step) {
            throwSafariBerry(step);
        } else {
            SafariBattle.throwBall();
        }
    };

    // ---------------------------------------------------------------------
    // Safari crawler
    // ---------------------------------------------------------------------

    // True once a run is paid for, so its end is counted exactly once.
    let isSafariRunOpen = false;
    // Left mid-run: the run keeps its balls, so re-entering carries on with it.
    let isSafariPaused = false;
    // Null until the run's first check, so a run with no targets still says so.
    let wasSafariFocused = null;

    // Said once per change, so a run that falls back to catching everything says why.
    const noteSafariFocus = () => {
        if (!isSafariContagiousFocus) {
            return;
        }
        const isFocused = currentSafariFocus() !== null;
        if (isFocused === wasSafariFocused) {
            return;
        }
        if (!isFocused) {
            notify(wasSafariFocused
                ? 'Contagious focus: every target is Resistant — catching everything'
                : 'Contagious focus: no targets in this Safari — catching everything');
        }
        wasSafariFocused = isFocused;
    };

    // Let go of the held direction, or the player walks on into a wall.
    const releaseSafariKeys = () => {
        safariSteeredTile = null;
        [...Safari.queue].forEach((direction) => Safari.stop(direction));
    };

    const stopSafari = (message, isFinished = false) => {
        isSafariRunning = false;
        isSafariRunOpen = false;
        isSafariPaused = false;
        if (typeof Safari !== 'undefined') {
            releaseSafariKeys();
        }
        if (message) {
            notify(message);
        }
        if (isFinished) {
            playDoneSound();
        }
        refreshPanel();
    };

    const safariProgress = () => `${safariRunsCompleted} of ${safariRunsRequested} run${safariRunsRequested === 1 ? '' : 's'}`;

    // From the entrance screen, or partway through a run entered by hand.
    const isInSafariModal = () => typeof Safari !== 'undefined'
        && App.game?.gameState === gameStates().safari;

    const startSafari = () => {
        if (!isInSafariModal()) {
            notify('Open the Safari Zone to start auto safari');
            return;
        }
        safariRunsCompleted = 0;
        // A run already under way is taken over and counts as the first.
        isSafariRunOpen = Safari.inProgress();
        isSafariPaused = false;
        wasSafariFocused = null;
        isSafariRunning = true;
        notify(`Auto safari: ${safariRunsRequested} run${safariRunsRequested === 1 ? '' : 's'}`);
        refreshPanel();
        safariTick();
    };

    const toggleSafari = () => {
        if (isSafariRunning) {
            stopSafari(`Auto safari stopped after ${safariProgress()}`);
            return;
        }
        startSafari();
    };

    // gameOver clears inProgress once the last ball is spent.
    const handleSafariProgressChanged = (isInProgress) => {
        if (isInProgress || !isSafariRunning || !isSafariRunOpen) {
            return;
        }
        isSafariRunOpen = false;
        safariRunsCompleted++;
        if (safariRunsCompleted >= safariRunsRequested) {
            stopSafari(`Auto safari done — ${safariProgress()}`, true);
            return;
        }
        refreshPanel();
    };

    // Pays only once the modal is fully open: load() sizes the map off its width.
    const openNextSafariRun = () => {
        const modal = $('#safariModal').data('bs.modal');
        if (DisplayObservables.modalState.safariModal === 'hidden') {
            Safari.openModal();
            return;
        }
        if (!modal?._isShown || modal._isTransitioning) {
            return;
        }
        if (!Safari.canPay()) {
            stopSafari(`Auto safari stopped after ${safariProgress()} — not enough Quest Points`, true);
            return;
        }
        Safari.payEntranceFee();
        isSafariRunOpen = Safari.inProgress();
        wasSafariFocused = null;
        refreshPanel();
    };

    const safariTick = () => {
        if (!isSafariRunning || typeof Safari === 'undefined' || !App.game) {
            return;
        }

        if (!Safari.inProgress()) {
            openNextSafariRun();
            return;
        }
        if (App.game.gameState !== gameStates().safari) {
            if (!isSafariPaused) {
                isSafariPaused = true;
                releaseSafariKeys();
                notify('Auto safari paused — enter the Safari Zone again to carry on');
                refreshPanel();
            }
            return;
        }
        if (isSafariPaused) {
            isSafariPaused = false;
            notify(`Auto safari resumed — ${Safari.balls()} balls left`);
        }
        noteSafariFocus();

        if (Safari.inBattle()) {
            // SafariBattle.load releases every arrow, so the walk restarts clean.
            safariSteeredTile = null;
            if (typeof SafariBattle !== 'undefined') {
                fightSafariBattle();
            }
            return;
        }

        if (!safariPlayerPosition()) {
            stopSafari('Auto safari stopped — cannot read the player position');
            return;
        }
        walkSafari();
    };

    const subscribeSafariProgress = () => {
        if (typeof Safari !== 'undefined') {
            Safari.inProgress.subscribe(guardedTick('safari run ended', handleSafariProgressChanged));
        }
    };

    // ---------------------------------------------------------------------
    // Safari controls
    // ---------------------------------------------------------------------

    let safariControlElements = null;

    // A second header row: its static backdrop blocks the Helper card, and the game's own row has no room.
    const insertSafariButton = () => {
        if (safariControlElements) {
            return true;
        }
        const leaveButton = document.querySelector('#safariModal .modalClose');
        const header = leaveButton?.parentNode;
        if (!header) {
            return false;
        }

        const group = buildElement('div', 'modal-header justify-content-end align-items-center py-2');
        group.id = 'helperSafariControls';
        group.style.gap = '0.375rem';

        const focusButton = buildElement('button', 'btn text-nowrap');
        focusButton.type = 'button';
        focusButton.id = 'helperSafariContagious';
        focusButton.addEventListener('click', () => {
            if (isSafariRunning) {
                return;
            }
            isSafariContagiousFocus = !isSafariContagiousFocus;
            refreshPanel();
        });
        // A function title, so the hover reads the targets as they are now.
        if (typeof $ === 'function' && typeof $(focusButton).tooltip === 'function') {
            $(focusButton).tooltip({ title: safariFocusTooltip, trigger: 'hover', placement: 'bottom', html: true, boundary: 'window', animation: false });
        }
        group.appendChild(focusButton);

        const runsInput = buildNumberInput(safariRunsRequested, 1);
        runsInput.id = 'helperSafariRuns';
        runsInput.title = 'Runs';
        runsInput.addEventListener('change', () => {
            const parsed = parseInt(runsInput.value, 10);
            safariRunsRequested = Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_SAFARI_RUNS;
            runsInput.value = String(safariRunsRequested);
            refreshPanel();
        });
        group.appendChild(runsInput);

        const button = buildElement('button', 'btn text-nowrap');
        button.type = 'button';
        button.id = 'helperSafariToggle';
        button.title = `Hotkey: ${SAFARI_TOGGLE_KEY.toUpperCase()}`;
        button.addEventListener('click', toggleSafari);
        group.appendChild(button);

        header.parentNode.insertBefore(group, header.nextSibling);
        safariControlElements = { group, focusButton, runsInput, button };

        // The panel refresh ran before this existed; without it, blank for 500ms.
        refreshSafariButton();
        return true;
    };

    // One line per species, in list order; a name in two pools is listed once.
    const safariFocusTargetLines = () => [...new Set(safariContagiousEncounters().map((encounter) => encounter.name))]
        .map((name) => `${name} ${Math.floor(App.game.party.getPokemonByName(name).evs())}/50`);

    function safariFocusTooltip() {
        const lines = safariFocusTargetLines();
        const summary = 'Catches Contagious Pokemon, shinies and new species; runs from the rest';
        return [summary, ...(lines.length ? lines : ['No Contagious targets here — a run catches everything'])].join('<br>');
    }

    function refreshSafariButton() {
        if (!safariControlElements) {
            return;
        }
        const { focusButton, runsInput, button } = safariControlElements;

        // Fixed for the whole series of runs, so a run never changes rules halfway.
        setButtonState(focusButton, isSafariContagiousFocus, `Contagious: ${safariFocusTargetLines().length}`);
        focusButton.disabled = isSafariRunning;
        if (typeof $ !== 'function' || typeof $(focusButton).tooltip !== 'function') {
            focusButton.title = safariFocusTooltip().replace(/<br>/g, '\n');
        }

        runsInput.style.display = isSafariRunning ? 'none' : '';
        if (isSafariRunning) {
            setButtonVariant(button, 'danger', `Stop auto safari (run ${Math.min(safariRunsCompleted + 1, safariRunsRequested)} of ${safariRunsRequested})`);
        } else {
            setButtonVariant(button, 'success', `Auto safari ${safariRunsRequested} run${safariRunsRequested === 1 ? '' : 's'}`);
        }
    }

    /* ===================== mining         ===================== */
    // ---------------------------------------------------------------------
    // Auto mining
    // ---------------------------------------------------------------------

    const activeMine = () => App.game.underground?.mine;
    const miningTools = () => App.game.underground?.tools;

    // Durability, not a cooldown flag; the getter is a computed.
    const canUseMiningTool = (toolType) => !!miningTools()?.getTool(toolType)?.canUseTool();

    // useTool directly rather than clickModalMineSquare: the selected tool is
    // saved with the game, and switching it would write to the player's save.
    const digWith = (toolType, target) => miningTools().useTool(toolType, target.x, target.y);

    const MINING_NEIGHBOURS = [-1, 0, 1]
        .flatMap((x) => [-1, 0, 1].map((y) => ({ x, y })))
        .filter((offset) => offset.x || offset.y);
    const MINING_HAMMER_AREA = [{ x: 0, y: 0 }, ...MINING_NEIGHBOURS];

    const mineCoordinate = (mine, index) => ({ x: index % mine.width, y: Math.floor(index / mine.width) });

    const mineTile = (mine, x, y) => (x < 0 || y < 0 || x >= mine.width || y >= mine.height
        ? null
        : mine.grid[y * mine.width + x]);

    // Exposed: at least one tile of the item is dug out, and it is uncollected.
    const exposedItemIds = (mine) => new Set(mine.grid
        .filter((tile) => tile.layerDepth === 0 && tile.reward && !tile.reward.rewarded)
        .map((tile) => tile.reward.rewardID));

    const coveredTilesOfItems = (mine, rewardIds) => mine.grid
        .map((tile, index) => ({ tile, index }))
        .filter(({ tile }) => tile.layerDepth > 0 && tile.reward && rewardIds.has(tile.reward.rewardID))
        .map(({ tile, index }) => ({ ...mineCoordinate(mine, index), layerDepth: tile.layerDepth }));

    // A survey marks its centre tile with the box size.
    const surveyedBox = (mine) => {
        const index = mine.grid.findIndex((tile) => tile.survey > 0);
        if (index === -1) {
            return null;
        }
        const { x, y } = mineCoordinate(mine, index);
        return { x, y, half: Math.floor(mine.grid[index].survey / 2) };
    };

    const isInsideBox = (box, x, y) => !box
        || (Math.abs(x - box.x) <= box.half && Math.abs(y - box.y) <= box.half);

    // The 3x3 breaking the most rock, inside the surveyed box when there is one.
    const bestHammerCentre = (mine, box) => {
        let best = null;
        for (let y = 0; y < mine.height; y++) {
            for (let x = 0; x < mine.width; x++) {
                if (!isInsideBox(box, x, y)) {
                    continue;
                }
                const covered = MINING_HAMMER_AREA
                    .filter((offset) => mineTile(mine, x + offset.x, y + offset.y)?.layerDepth > 0).length;
                if (covered > 0 && (!best || covered > best.covered)) {
                    best = { x, y, covered };
                }
            }
        }
        return best;
    };

    // The 3x3 over the most tiles of the items being uncovered.
    const bestHammerCentreForTiles = (tiles) => {
        let best = null;
        tiles.forEach((tile) => {
            const covered = tiles.filter((other) => Math.abs(other.x - tile.x) <= 1
                && Math.abs(other.y - tile.y) <= 1).length;
            if (!best || covered > best.covered) {
                best = { x: tile.x, y: tile.y, covered };
            }
        });
        return best;
    };

    // The bomb destroys seven of every eight items it digs up, so it never gets
    // to be the hit that finishes one; its two layers are what decides that.
    const BOMB_LAYERS = 2;
    const BOMB_TILES = 10;

    const canBombFinishAnItem = (mine) => {
        const coveredDepthsByReward = new Map();
        mine.grid.forEach((tile) => {
            if (!tile.reward || tile.reward.rewarded || tile.layerDepth === 0) {
                return;
            }
            const depths = coveredDepthsByReward.get(tile.reward.rewardID) ?? [];
            depths.push(tile.layerDepth);
            coveredDepthsByReward.set(tile.reward.rewardID, depths);
        });
        return [...coveredDepthsByReward.values()]
            .some((depths) => depths.every((depth) => depth <= BOMB_LAYERS));
    };

    const hasUnseenItems = (mine) => {
        const seenIds = new Set(mine.grid
            .filter((tile) => tile.reward && tile.layerDepth === 0)
            .map((tile) => tile.reward.rewardID));
        return mine.grid.some((tile) => tile.reward && !seenIds.has(tile.reward.rewardID));
    };

    // Layers taken off the exposed items themselves, per action. The bomb lands
    // on ten random tiles, so on one item it is nearly always the worst of the
    // three, but it is still allowed to compete while it cannot finish one.
    const uncoverExposedItems = (mine, canBomb) => {
        const tiles = coveredTilesOfItems(mine, exposedItemIds(mine));
        if (!tiles.length) {
            return false;
        }

        const hammer = bestHammerCentreForTiles(tiles);
        const deepest = tiles.reduce((best, tile) => (tile.layerDepth > best.layerDepth ? tile : best));
        const candidates = [
            { toolType: UndergroundToolType.Hammer, target: hammer, layers: hammer.covered },
            { toolType: UndergroundToolType.Chisel, target: deepest, layers: Math.min(deepest.layerDepth, 2) },
        ];
        if (canBomb) {
            candidates.push({
                toolType: UndergroundToolType.Bomb,
                target: { x: 0, y: 0 },
                layers: BOMB_TILES * BOMB_LAYERS * tiles.length / (mine.width * mine.height),
            });
        }

        const choice = candidates
            .filter((candidate) => canUseMiningTool(candidate.toolType))
            .sort((left, right) => right.layers - left.layers)[0];
        if (!choice) {
            return false;
        }
        digWith(choice.toolType, choice.target);
        return true;
    };

    const miningTick = () => {
        if (!isMiningRunning || !App.game?.underground?.canAccess()) {
            return;
        }

        const mine = activeMine();
        // useTool refuses all three of these anyway.
        if (!mine || mine.completed || mine.timeUntilDiscovery > 0 || mine.itemsFound >= mine.itemsBuried) {
            return;
        }

        // Free tiles, and it charges again from the digging below.
        const battery = App.game.underground.battery;
        if (battery?.canDischarge()) {
            battery.discharge();
            return;
        }

        const canBomb = !canBombFinishAnItem(mine) && canUseMiningTool(UndergroundToolType.Bomb);

        // Collect what is already showing before turning over more ground.
        if (uncoverExposedItems(mine, canBomb)) {
            return;
        }

        const box = surveyedBox(mine);
        // One box at a time: a second survey would only mark what is already dug.
        if (!box && hasUnseenItems(mine) && canUseMiningTool(UndergroundToolType.Survey)) {
            miningTools().useTool(UndergroundToolType.Survey, 0, 0);
            return;
        }

        // Twenty layers a throw against the hammer's nine.
        if (canBomb) {
            miningTools().useTool(UndergroundToolType.Bomb, 0, 0);
            return;
        }

        const centre = bestHammerCentre(mine, box);
        const attempts = [
            [UndergroundToolType.Hammer, centre],
            [UndergroundToolType.Chisel, centre],
        ];
        const choice = attempts.find(([toolType, target]) => target && canUseMiningTool(toolType));
        if (choice) {
            digWith(choice[0], choice[1]);
        }
    };

    contributeToggle('helperMiningToggle', 'Auto Mining [X]',
        'Uncovers exposed treasures first, then surveys and bombs for more.',
        () => isMiningRunning,
        (isOn) => { isMiningRunning = isOn; });

    /* ===================== farm           ===================== */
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

    /* ===================== hatchery       ===================== */
    // ---------------------------------------------------------------------
    // Hatchery fill
    // ---------------------------------------------------------------------

    // Rebuilds the modal's order from public pieces: BreedingController's own
    // computed is private and pauses while the modal is closed.
    const hatcheryCandidates = () => {
        const regionalDebuff = App.game.challenges.list.regionalAttackDebuff.active()
            ? Settings.getSetting('breedingRegionalAttackDebuffSetting').observableValue()
            : -1;

        const candidates = App.game.party.caughtPokemon.filter((pokemon) => pokemon.isHatchableFiltered());
        candidates.sort(PartyController.compareBy(
            Settings.getSetting('hatcherySort').observableValue(),
            Settings.getSetting('hatcherySortDirection').observableValue(),
            regionalDebuff,
        ));
        return candidates;
    };

    // Mirrors hasFreeEggSlot: a slot is taken when it holds an egg, or when a
    // hired hatchery helper occupies it.
    const freeEggSlotCount = () => {
        const breeding = App.game.breeding;
        const occupiedEggSlots = breeding.eggList
            .filter((eggObservable, slotIndex) => !eggObservable().isNone() || breeding.hatcheryHelpers.hired()[slotIndex])
            .length;
        return Math.max(0, breeding.eggSlots - occupiedEggSlots);
    };

    // How many Pokemon can still be accepted right now, counting egg slots first
    // and then the queue, the same order addPokemonToHatchery fills them.
    const hatcheryCapacity = () => {
        const breeding = App.game.breeding;
        // usableQueueSlots already folds in breedingQueueSizeSetting, which can
        // cap the queue below the queueSlots the save actually owns.
        const freeQueueSlots = Math.max(0, breeding.usableQueueSlots() - breeding.queueList().length);
        return freeEggSlotCount() + freeQueueSlots;
    };

    // With an empty queue the game leaves ready eggs for a click.
    // Descending, because each hatch compacts the eggs after it forward.
    const hatchReadyEggs = () => {
        const breeding = App.game.breeding;
        let hatchedCount = 0;
        for (let slotIndex = breeding.eggList.length - 1; slotIndex >= 0; slotIndex--) {
            if (!breeding.hatcheryHelpers.hired()[slotIndex] && breeding.eggList[slotIndex]().canHatch()) {
                breeding.hatchPokemonEgg(slotIndex);
                hatchedCount++;
            }
        }
        return hatchedCount;
    };

    // Bounded by capacity and by matches, so it cannot overshoot or trip
    // addPokemonToHatchery's "full" warning.
    const runHatcheryFillPass = (wantedCount) => {
        const breeding = App.game.breeding;

        // Never cached, so a Pokemon that just reached level 100 is picked up.
        const candidates = hatcheryCandidates();
        const capacity = hatcheryCapacity();
        const targetCount = Math.min(wantedCount, capacity, candidates.length);

        let addedCount = 0;
        for (const pokemon of candidates) {
            if (addedCount >= targetCount) {
                break;
            }
            // Should not reject; without the stop a rejection would notify per item.
            if (!breeding.addPokemonToHatchery(pokemon)) {
                break;
            }
            addedCount++;
        }

        // Adding sets pokemon.breeding, so no entry can be picked up twice.
        return addedCount;
    };

    // Fills to capacity. Not configurable - there is only one sensible amount.
    const fillHatcheryToCapacity = () => {
        if (!App.game?.party) {
            return;
        }

        const capacity = hatcheryCapacity();
        if (capacity <= 0) {
            notify('Hatchery and queue are already full');
            return;
        }

        const addedCount = runHatcheryFillPass(capacity);

        if (addedCount === 0) {
            notify('No hatchable Pokemon match the current filters');
        } else if (addedCount < capacity) {
            notify(`Queued ${addedCount} Pokemon — no more match the current filters`);
        } else {
            notify(`Queued ${addedCount} Pokemon — hatchery and queue are now full`);
        }
        refreshPanel();
    };

    // An invisible queue: egg slots only, each freed slot taking the best candidate
    // at that moment, so the top breeder never waits behind a stale queue. Silent by
    // design: a notification every couple of seconds would be unusable.
    const hatcheryAutoFillTick = () => {
        if (!isHatcheryAutoFillRunning || !App.game?.party) {
            return;
        }
        hatchReadyEggs();
        const freeEggSlots = freeEggSlotCount();
        if (freeEggSlots > 0 && runHatcheryFillPass(freeEggSlots) > 0) {
            refreshHatcheryButton();
        }
    };

    // Refills the moment an egg is ready rather than on the next tick. Gated on a
    // hatch, so the per-defeat path never sorts the party for nothing.
    const patchProgressEggs = () => {
        // Boot runs on the save-select screen; App.game only exists once a save loads.
        if (!App.game?.breeding) {
            setTimeout(patchProgressEggs, 500);
            return;
        }
        const breeding = App.game.breeding;
        const originalProgressEggs = breeding.progressEggs.bind(breeding);
        // Guarded: this runs inside the game's battle step, which must never see our error.
        const refillAfterHatch = guardedTick('hatchery refill', () => {
            if (isHatcheryAutoFillRunning && hatchReadyEggs() > 0) {
                runHatcheryFillPass(freeEggSlotCount());
            }
        });
        breeding.progressEggs = (...progressArguments) => {
            const result = originalProgressEggs(...progressArguments);
            refillAfterHatch();
            return result;
        };
    };

    // ---------------------------------------------------------------------
    // Hatchery controls
    // ---------------------------------------------------------------------

    let hatcheryButtonElement = null;
    let hatcheryAutoFillButtonElement = null;

    // The breeding modal's warning row has no id, so reach it via a warning.
    const insertHatcheryButton = () => {
        if (hatcheryButtonElement) {
            return true;
        }
        const warningButton = document.querySelector('#breedingModal .hatchery-warnings');
        const warningsRow = warningButton?.parentNode;
        if (!warningsRow) {
            return false;
        }

        const button = buildElement('button', 'btn ml-2');
        button.type = 'button';
        button.id = 'helperQueueHatchery';
        button.addEventListener('click', fillHatcheryToCapacity);
        warningsRow.appendChild(button);
        hatcheryButtonElement = button;

        // A button, not a switch: this row is already a line of buttons. Stays
        // visible when the queue button hides, or auto-fill could not be undone.
        const autoFillButton = buildElement('button', 'btn ml-2');
        autoFillButton.type = 'button';
        autoFillButton.id = 'helperAutoFillHatchery';
        autoFillButton.addEventListener('click', () => {
            isHatcheryAutoFillRunning = !isHatcheryAutoFillRunning;
            if (isHatcheryAutoFillRunning) {
                hatcheryAutoFillTick();
            }
            refreshPanel();
        });
        warningsRow.appendChild(autoFillButton);
        hatcheryAutoFillButtonElement = autoFillButton;
        // The panel refresh ran before this existed; without it, blank for 500ms.
        refreshHatcheryButton();
        return true;
    };

    // Capacity is cheap enough for every refresh; the candidate list is not,
    // so it is built only on press.
    const refreshHatcheryButton = () => {
        if (!hatcheryButtonElement) {
            return;
        }

        // Helpers take the first slots (Breeding indexes hired() by slot), so the toggle owns the rest.
        const breeding = App.game?.breeding;
        const ownedSlots = breeding ? Math.max(0, breeding.eggSlots - breeding.hatcheryHelpers.hired().length) : 0;
        setButtonState(hatcheryAutoFillButtonElement, isHatcheryAutoFillRunning,
            `Auto-fill ${ownedSlots} slots: ${isHatcheryAutoFillRunning ? 'ON' : 'OFF'}`);
        hatcheryAutoFillButtonElement.title = 'Hatches ready eggs and fills each free egg slot with the first Pokemon in the hatchery list. Never touches the queue or helper slots.';

        // Hidden, not disabled: the game's own "queue is full" warning is here.
        const capacity = App.game?.breeding ? hatcheryCapacity() : 0;
        hatcheryButtonElement.style.display = capacity > 0 ? '' : 'none';
        if (capacity > 0) {
            setButtonVariant(hatcheryButtonElement, 'success', `Queue ${capacity} Pokemon`);
        }
    };

    /* ===================== quests         ===================== */
    // ---------------------------------------------------------------------
    // Quests
    // ---------------------------------------------------------------------

    let isQuestPatchInstalled = false;

    // Direct begin(): Quests.beginQuest would close the modal under hideQuestsOnFull.
    const startAllQuests = () => {
        const quests = App.game?.quests;
        if (!quests?.isDailyQuestsUnlocked()) {
            return;
        }
        quests.questList().forEach((quest) => {
            if (!quest.inProgress() && !quest.isCompleted()) {
                quest.begin();
            }
        });
    };

    // Through Quests.claimQuest for its Medichamite roll and the all-claimed refresh.
    const claimQuests = (completedQuests) => {
        const quests = App.game.quests;
        completedQuests.forEach((quest) => {
            // Claiming the last quest swaps in a new list mid-loop.
            const index = quests.questList().indexOf(quest);
            if (index !== -1 && quest.isCompleted() && !quest.claimed()) {
                quests.claimQuest(index);
            }
        });
    };

    // App.game only exists once a save is picked, so this retries from the panel tick.
    const installQuestPatch = () => {
        const quests = App.game?.quests;
        if (isQuestPatchInstalled || !quests) {
            return;
        }
        isQuestPatchInstalled = true;
        // Replaces the level-based cap of GameConstants.MAX_QUEST_SLOTS; bindings reread the property.
        quests.questSlots = ko.pureComputed(() => Math.max(1, quests.questList().length));
        // Only a new set, not a loaded save, so a quest the player quits stays quit.
        const originalGenerateQuestList = quests.generateQuestList.bind(quests);
        quests.generateQuestList = (...generateArguments) => {
            const result = originalGenerateQuestList(...generateArguments);
            guardedTick('quest start', startAllQuests)();
            return result;
        };
        const completedQuests = ko.pureComputed(() => quests.questList()
            .filter((quest) => quest.isCompleted() && !quest.claimed()));
        const guardedClaimQuests = guardedTick('quest claim', claimQuests);
        completedQuests.subscribe(guardedClaimQuests);
        guardedClaimQuests(completedQuests());
    };

    /* ===================== bulk-selling   ===================== */
    // ---------------------------------------------------------------------
    // Underground bulk selling
    // ---------------------------------------------------------------------

    // gainProfit returns false for every value type but these two. Gems land
    // in eighteen per-type wallets, so only diamonds report a figure.
    const UNDERGROUND_SELL_TYPES = [
        { valueTypeName: 'Diamond', currencyLabel: 'Diamonds', reportsGain: true },
        { valueTypeName: 'Gem', currencyLabel: 'Gems', reportsGain: false },
    ];

    // Read the balance rather than predict it.
    const diamondBalance = () => App.game.wallet.currencies[GameConstants.Currency.diamond]();

    const sellAllUndergroundItems = ({ valueTypeName, currencyLabel, reportsGain }) => {
        const valueType = UndergroundItemValueType[valueTypeName];
        const owned = UndergroundItems.getUnlockedItems()
            .filter((item) => item.valueType === valueType && player.itemList[item.itemName]() > 0);

        // Guards sellLocked, which is dev scaffolding for unreleased content.
        const lockedCount = owned.filter((item) => item.sellLocked()).length;
        const sellable = owned.filter((item) => !item.sellLocked());

        const balanceBefore = reportsGain ? diamondBalance() : 0;
        let soldCount = 0;
        sellable.forEach((item) => {
            const amount = player.itemList[item.itemName]();
            UndergroundController.sellMineItem(item, amount);
            soldCount += amount;
        });

        const gainedNote = reportsGain
            ? `${(diamondBalance() - balanceBefore).toLocaleString('en-US')} ${currencyLabel}`
            : currencyLabel;
        const lockedNote = lockedCount ? ` — ${lockedCount} locked kind${lockedCount === 1 ? '' : 's'} kept` : '';
        notify(soldCount
            ? `Sold ${soldCount.toLocaleString('en-US')} item${soldCount === 1 ? '' : 's'} for ${gainedNote}${lockedNote}`
            : `Nothing to sell for ${currencyLabel}${lockedNote}`);
    };

    // ---------------------------------------------------------------------
    // Bulk selling controls
    // ---------------------------------------------------------------------

    // The Quick-Sell button has no id, so its data-bind is the anchor.
    const insertUndergroundSellButtons = () => {
        if (document.getElementById('helperSellAllDiamond')) {
            return true;
        }
        const quickSellButton = document.querySelector('#treasures button[data-bind*="quickSellEnabled"]');
        const formGroup = quickSellButton?.parentNode;
        if (!formGroup) {
            return false;
        }

        UNDERGROUND_SELL_TYPES.forEach((sellType) => {
            const button = buildElement('button', quickSellButton.className, `Sell all for ${sellType.currencyLabel}`);
            button.type = 'button';
            button.id = `helperSellAll${sellType.valueTypeName}`;
            button.addEventListener('click', () => sellAllUndergroundItems(sellType));
            formGroup.appendChild(button);
        });

        return true;
    };

    /* ===================== cloud-save     ===================== */
    // ---------------------------------------------------------------------
    // Cloud save: GitHub and the sync record
    // ---------------------------------------------------------------------

    // Neither key may begin with "save": the game lists those as save slots.
    const CLOUD_STORAGE_KEY = 'pokeclicker-helper.cloud';
    const CLOUD_SAFETY_KEY = 'pokeclicker-helper.cloud.safety';
    const CLOUD_LOCK_NAME = 'pokeclicker-helper.cloud-slot';
    const CLOUD_FILE = 'cloud-slot.json.gz';
    const GITHUB_API = 'https://api.github.com';
    const NEW_REPOSITORY_URL = 'https://github.com/new?visibility=private';
    const NEW_TOKEN_URL = 'https://github.com/settings/personal-access-tokens/new?name=pokeclicker-save&contents=write&expires_in=366';

    const CLOUD_TICK_INTERVAL_MS = 30 * 1000;
    const CLOUD_UPLOAD_INTERVAL_MS = 3 * 60 * 60 * 1000;
    const CLOUD_RETRY_INTERVAL_MS = 5 * 60 * 1000;
    const CLOUD_START_DELAY_MS = 60 * 1000;
    const CLOUD_OPEN_WAIT_MS = 10 * 1000;
    const CLOUD_REQUEST_TIMEOUT_MS = 30 * 1000;
    const CLOUD_HISTORY_MS = 7 * 24 * 60 * 60 * 1000;
    const COMMITS_PER_PAGE = 100;

    const CLOUD_PROBLEMS = {
        offline: 'GitHub could not be reached.',
        refused: 'GitHub refused the token. It may have expired or been deleted.',
        readonly: 'The token cannot write to the repository. It needs Contents: Read and write.',
        missing: 'The repository was not found. Check its name, and that the token can reach it.',
        public: 'That repository is public. Use a private one, or anyone could read the save.',
        stale: 'The other computer has uploaded since this one last synced.',
        locked: 'The cloud slot is open in another tab. Close that tab first.',
        storage: 'The browser has no room left for the save. Nothing was changed.',
        invalid: 'That copy is not a valid save. Nothing was changed.',
        empty: 'There is no save in the cloud yet.',
        form: 'Fill in every box. The repository looks like your-name/pokeclicker-save.',
    };

    const cloudError = (kind, details = {}) => Object.assign(new Error(CLOUD_PROBLEMS[kind]), { kind }, details);

    const describeCloudError = (error) => {
        if (error?.kind) {
            return error.message;
        }
        console.error('[helper] cloud save failed:', error);
        return 'Something went wrong. The browser console has the details.';
    };

    // Read afresh each time: another tab may have changed it.
    const readCloud = () => {
        let stored = null;
        try {
            stored = JSON.parse(localStorage.getItem(CLOUD_STORAGE_KEY));
        } catch (error) {
            // Unreadable counts as not set up.
        }
        const text = (value) => (typeof value === 'string' && value ? value : null);
        const number = (value) => (Number.isFinite(value) ? value : null);
        return {
            token: text(stored?.token),
            repository: text(stored?.repository),
            computer: text(stored?.computer),
            // The game pastes keys into inline handlers, so only its own alphabet is accepted.
            slotKey: /^[a-z0-9]+$/i.test(stored?.slotKey ?? '') ? stored.slotKey : null,
            syncedSha: text(stored?.syncedSha),
            syncedSeconds: number(stored?.syncedSeconds),
            lastUploadAt: number(stored?.lastUploadAt),
            notifiedSha: text(stored?.notifiedSha),
        };
    };

    const updateCloud = (changes) => {
        try {
            localStorage.setItem(CLOUD_STORAGE_KEY, JSON.stringify({ ...readCloud(), ...changes }));
        } catch (error) {
            throw cloudError('storage');
        }
    };

    const isCloudConnected = (record = readCloud()) => !!(record.token && record.repository && record.slotKey);

    const problemForStatus = (response, method) => {
        if (response.status === 401) {
            return 'refused';
        }
        if (response.status === 403) {
            const isRateLimited = response.headers.get('x-ratelimit-remaining') === '0' || response.headers.get('retry-after');
            if (isRateLimited) {
                return 'offline';
            }
            return method === 'GET' ? 'refused' : 'readonly';
        }
        if (response.status === 404) {
            return 'missing';
        }
        return response.status === 409 || response.status === 422 ? 'conflict' : 'offline';
    };

    // The token goes to api.github.com and nowhere else.
    const githubRequest = async (path, { method = 'GET', body, token = readCloud().token } = {}) => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), CLOUD_REQUEST_TIMEOUT_MS);
        try {
            const response = await fetch(GITHUB_API + path, {
                method,
                cache: 'no-store',
                signal: controller.signal,
                headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
                body: body && JSON.stringify(body),
            });
            if (!response.ok) {
                throw cloudError(problemForStatus(response, method));
            }
            return await response.json();
        } catch (error) {
            throw error?.kind ? error : cloudError('offline');
        } finally {
            clearTimeout(timeout);
        }
    };

    const contentsPath = (record = readCloud()) => `/repos/${record.repository}/contents/${CLOUD_FILE}`;

    // Null when the cloud is empty. A 404 can also mean the repository is out of reach.
    const fetchCloudFile = async (commit) => {
        const record = readCloud();
        try {
            return await githubRequest(contentsPath(record) + (commit ? `?ref=${encodeURIComponent(commit)}` : ''));
        } catch (error) {
            if (error.kind !== 'missing') {
                throw error;
            }
            await githubRequest(`/repos/${record.repository}`);
            return null;
        }
    };

    const fetchCloudSha = async () => (await fetchCloudFile())?.sha ?? null;

    const readBytes = async (stream) => new Uint8Array(await new Response(stream).arrayBuffer());
    const gzipText = (text) => readBytes(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip')));
    const gunzipText = async (bytes) => new TextDecoder().decode(
        await readBytes(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))));

    const bytesToBase64 = (bytes) => {
        let binary = '';
        // In slices: spreading the whole array overflows the call stack.
        for (let index = 0; index < bytes.length; index += 8192) {
            binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
        }
        return btoa(binary);
    };
    const base64ToBytes = (text) => Uint8Array.from(atob(text), (character) => character.charCodeAt(0));

    // A copy is the three parts the game exports, as one JSON text.
    const parseCopy = (text) => {
        let copy;
        try {
            copy = JSON.parse(text);
        } catch (error) {
            throw cloudError('invalid');
        }
        if (!copy?.player || !copy.save?.update?.version) {
            throw cloudError('invalid');
        }
        return copy;
    };

    const describeCopy = (copy) => ({
        version: copy.save.update.version,
        seconds: copy.save.statistics?.secondsPlayed ?? 0,
        badges: (copy.save.badgeCase ?? []).filter(Boolean).length,
        pokedex: copy.save.party?.caughtPokemon?.length ?? 0,
    });

    // Null unless the slot could really be opened: the game crashes on half a save.
    const readSlotText = (slotKey) => {
        const player = slotKey && localStorage.getItem(`player${slotKey}`);
        const save = slotKey && localStorage.getItem(`save${slotKey}`);
        if (!player || !save) {
            return null;
        }
        const settings = localStorage.getItem(`settings${slotKey}`);
        const text = `{"player":${player},"save":${save}${settings ? `,"settings":${settings}` : ''}}`;
        try {
            parseCopy(text);
            return text;
        } catch (error) {
            return null;
        }
    };

    const SLOT_PARTS = ['player', 'save', 'settings'];

    const setOrRemove = (key, value) => {
        if (value === null || value === undefined) {
            localStorage.removeItem(key);
        } else {
            localStorage.setItem(key, value);
        }
    };

    // Three keys cannot be written atomically, so any failure puts the old ones back.
    const writeSlot = (slotKey, copy) => {
        const previous = SLOT_PARTS.map((part) => localStorage.getItem(part + slotKey));
        try {
            SLOT_PARTS.forEach((part) => setOrRemove(part + slotKey, copy[part] ? JSON.stringify(copy[part]) : null));
        } catch (error) {
            SLOT_PARTS.forEach((part) => localStorage.removeItem(part + slotKey));
            SLOT_PARTS.forEach((part, index) => setOrRemove(part + slotKey, previous[index]));
            throw cloudError('storage');
        }
    };

    const compareCopies = (record, localSeconds, cloudSha) => {
        if (localSeconds === null) {
            return cloudSha ? 'ready' : 'empty';
        }
        if (!cloudSha) {
            return 'local';
        }
        if (!record.syncedSha) {
            return 'both';
        }
        const hasCloudChanged = cloudSha !== record.syncedSha;
        if (record.syncedSeconds === null || localSeconds > record.syncedSeconds) {
            return hasCloudChanged ? 'both' : 'local';
        }
        // Below the synced time: the game died after an upload, before it saved.
        return hasCloudChanged || localSeconds < record.syncedSeconds ? 'cloud' : 'same';
    };

    // --- one tab at a time ---

    let isCloudLockHeld = false;

    const needsNoCloudLock = () => isCloudLockHeld || typeof navigator === 'undefined' || !navigator.locks;

    const isCloudSlotOpenElsewhere = async () => !needsNoCloudLock()
        && (await navigator.locks.query()).held.some((lock) => lock.name === CLOUD_LOCK_NAME);

    const withCloudLock = async (task) => {
        if (needsNoCloudLock()) {
            return task();
        }
        return navigator.locks.request(CLOUD_LOCK_NAME, { ifAvailable: true }, (lock) => {
            if (!lock) {
                throw cloudError('locked');
            }
            return task();
        });
    };

    // Held until the page goes away. Resolves to whether this tab has it.
    const holdCloudLock = () => new Promise((resolve) => {
        if (needsNoCloudLock()) {
            resolve(true);
            return;
        }
        navigator.locks.request(CLOUD_LOCK_NAME, { ifAvailable: true }, (lock) => {
            isCloudLockHeld = !!lock;
            resolve(isCloudLockHeld);
            return lock ? new Promise(() => {}) : undefined;
        }).catch(() => resolve(true));
    });

    // --- replacing this computer's copy ---

    const readSafetyCopy = () => {
        try {
            return JSON.parse(localStorage.getItem(CLOUD_SAFETY_KEY));
        } catch (error) {
            return null;
        }
    };

    const replaceSlot = (copy, sync) => withCloudLock(async () => {
        const record = readCloud();
        const previousText = readSlotText(record.slotKey);
        const previousSafety = localStorage.getItem(CLOUD_SAFETY_KEY);
        const safety = previousText && JSON.stringify({
            copy: bytesToBase64(await gzipText(previousText)),
            syncedSha: record.syncedSha,
            syncedSeconds: record.syncedSeconds,
        });
        try {
            setOrRemove(CLOUD_SAFETY_KEY, safety);
        } catch (error) {
            throw cloudError('storage');
        }
        try {
            writeSlot(record.slotKey, copy);
        } catch (error) {
            setOrRemove(CLOUD_SAFETY_KEY, previousSafety);
            throw error;
        }
        updateCloud(sync);
    });

    const decodeCloudFile = async (file) => {
        // shortcut: GitHub leaves content out above 1 MB, about 14 times today's save; fetch it raw then.
        if (!file?.content) {
            throw cloudError(file ? 'invalid' : 'empty');
        }
        let text;
        try {
            text = await gunzipText(base64ToBytes(file.content.replace(/\s/g, '')));
        } catch (error) {
            throw cloudError('invalid');
        }
        return parseCopy(text);
    };

    const downloadNewest = async () => {
        const file = await fetchCloudFile();
        const copy = await decodeCloudFile(file);
        await replaceSlot(copy, { syncedSha: file.sha, syncedSeconds: describeCopy(copy).seconds });
    };

    // Counts as changed here, but knowingly: the next upload gets no stale warning.
    const downloadOlder = async (commit) => {
        const file = await fetchCloudFile(commit);
        const copy = await decodeCloudFile(file);
        const currentSha = await fetchCloudSha();
        await replaceSlot(copy, {
            syncedSha: currentSha,
            syncedSeconds: file.sha === currentSha ? describeCopy(copy).seconds : null,
        });
    };

    // Swaps the two copies, so undoing cannot lose what was played since the download.
    const undoDownload = async () => {
        const safety = readSafetyCopy();
        if (safety) {
            const copy = parseCopy(await gunzipText(base64ToBytes(safety.copy)));
            await replaceSlot(copy, { syncedSha: safety.syncedSha, syncedSeconds: safety.syncedSeconds });
        }
    };

    // --- uploading ---

    const uploadMessage = (details, computer) => [
        `[v${details.version}] PokeClicker ${GameConstants.formatDate(new Date())} - ${computer}`,
        '',
        `played: ${details.seconds}`,
        `badges: ${details.badges}`,
        `pokedex: ${details.pokedex}`,
    ].join('\n');

    const parseUpload = (entry) => {
        const message = String(entry.commit?.message ?? '');
        const label = message.split('\n')[0].match(/^\[v[^\]]*\] PokeClicker (\S+ \S+) - (.*)$/);
        const field = (name) => Number(message.match(new RegExp(`^${name}: (\\d+)`, 'm'))?.[1] ?? 0);
        return {
            commit: entry.sha,
            time: label?.[1] ?? String(entry.commit?.committer?.date ?? '').replace('T', ' ').replace('Z', ''),
            computer: label?.[2] || 'Unknown',
            seconds: field('played'),
            badges: field('badges'),
            pokedex: field('pokedex'),
        };
    };

    const fetchUploads = async (query) => (await githubRequest(
        `/repos/${readCloud().repository}/commits?path=${CLOUD_FILE}&${query}`)).map(parseUpload);

    const fetchNewestUpload = async () => (await fetchUploads('per_page=1'))[0] ?? null;

    const fetchPastWeek = async () => {
        const since = new Date(Date.now() - CLOUD_HISTORY_MS).toISOString();
        const uploads = [];
        for (let page = 1; ; page++) {
            const batch = await fetchUploads(`since=${since}&per_page=${COMMITS_PER_PAGE}&page=${page}`);
            uploads.push(...batch);
            if (batch.length < COMMITS_PER_PAGE) {
                break;
            }
        }
        // After a long break the week is empty, but the newest is always offered.
        return uploads.length ? uploads : [await fetchNewestUpload()].filter(Boolean);
    };

    // GitHub refuses a sha that is out of date, so this cannot overwrite unseen progress.
    const uploadCopy = async (text, { isForced = false } = {}) => {
        const record = readCloud();
        const details = describeCopy(parseCopy(text));
        const content = bytesToBase64(await gzipText(text));
        let sha = isForced ? await fetchCloudSha() : record.syncedSha;
        for (let attempt = 0; ; attempt++) {
            try {
                const response = await githubRequest(contentsPath(record), {
                    method: 'PUT',
                    body: { message: uploadMessage(details, record.computer), content, ...(sha && { sha }) },
                });
                updateCloud({
                    syncedSha: response.content.sha,
                    syncedSeconds: details.seconds,
                    lastUploadAt: Date.now(),
                });
                return;
            } catch (error) {
                if (error.kind !== 'conflict') {
                    throw error;
                }
                const currentSha = await fetchCloudSha();
                if (!isForced && currentSha && currentSha !== sha) {
                    throw cloudError('stale', { sha: currentSha });
                }
                if (attempt > 0) {
                    throw cloudError('offline');
                }
                sha = currentSha;
            }
        }
    };

    // ---------------------------------------------------------------------
    // Cloud save: dialogs
    // ---------------------------------------------------------------------

    const CLOUD_DIALOG_ID = 'helperCloudModal';

    const formatPlayTime = (seconds) => {
        const minutes = Math.floor(seconds / 60);
        if (minutes < 1) {
            return 'less than 1 min';
        }
        const hours = Math.floor(minutes / 60);
        return hours ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
    };

    const hideCloudDialog = () => {
        if (document.getElementById(CLOUD_DIALOG_ID)) {
            $(`#${CLOUD_DIALOG_ID}`).modal('hide');
        }
    };

    const buildParagraph = (text) => buildElement('p', null, text);

    const buildCloudButton = (label, variant) => {
        const button = buildElement('button', `btn btn-${variant}`, label);
        button.type = 'button';
        return button;
    };

    // Each action either moves on by itself or throws, and its error shows in the dialog.
    const wireDialogButton = (button, dialog, run) => {
        button.addEventListener('click', async () => {
            const buttons = [...dialog.querySelectorAll('button')].filter((other) => !other.disabled);
            const errorLine = dialog.querySelector('.helper-cloud-error');
            errorLine.textContent = '';
            buttons.forEach((other) => { other.disabled = true; });
            try {
                await run();
            } catch (error) {
                errorLine.textContent = describeCloudError(error);
            }
            buttons.forEach((other) => { other.disabled = false; });
        });
        return button;
    };

    // One modal, refilled each time. No fade: Bootstrap ignores a show during a hide.
    const showCloudDialog = (title, buildContent, actions = []) => {
        let modal = document.getElementById(CLOUD_DIALOG_ID);
        if (!modal) {
            modal = buildElement('div', 'modal');
            modal.id = CLOUD_DIALOG_ID;
            modal.tabIndex = -1;
            modal.setAttribute('role', 'dialog');
            modal.setAttribute('aria-labelledby', `${CLOUD_DIALOG_ID}Label`);
            // The game's and the helper's hotkeys would otherwise act behind the dialog.
            modal.addEventListener('keydown', (event) => event.stopPropagation());
            document.body.appendChild(modal);
        }
        const dialog = buildElement('div', 'modal-dialog modal-dialog-scrollable');
        const content = buildElement('div', 'modal-content');
        const header = buildElement('div', 'modal-header');
        header.style.justifyContent = 'space-around';
        const heading = buildElement('h5', 'modal-title', title);
        heading.id = `${CLOUD_DIALOG_ID}Label`;
        const close = buildElement('button', 'close', '×');
        close.type = 'button';
        close.setAttribute('data-dismiss', 'modal');
        close.setAttribute('aria-label', 'Close');
        header.append(heading, close);

        const body = buildElement('div', 'modal-body');
        const errorLine = buildElement('p', 'text-danger mb-0 helper-cloud-error');
        errorLine.setAttribute('role', 'alert');
        const footer = buildElement('div', 'modal-footer');
        content.append(header, body, footer);
        dialog.appendChild(content);
        body.append(...buildContent(dialog), errorLine);
        actions.filter(Boolean).forEach(({ label, variant = 'primary', run }) => {
            footer.appendChild(wireDialogButton(buildCloudButton(label, variant), dialog, run));
        });
        modal.textContent = '';
        modal.appendChild(dialog);
        $(modal).modal('show');
    };

    const buildField = (label, type, value, placeholder) => {
        const wrapper = buildElement('label', 'd-block text-left', label);
        wrapper.style.fontSize = 'inherit';
        const input = buildElement('input', 'form-control');
        input.type = type;
        input.value = value;
        input.placeholder = placeholder;
        input.autocomplete = type === 'password' ? 'new-password' : 'off';
        wrapper.appendChild(input);
        return { wrapper, input };
    };

    const buildLink = (text, url) => {
        const link = buildElement('a', null, text);
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener';
        return link;
    };

    const checkRepository = async (repository, token) => {
        const details = await githubRequest(`/repos/${repository}`, { token });
        if (details.private !== true) {
            throw cloudError('public');
        }
    };

    const connectCloud = async (computerText, repositoryText, tokenText) => {
        const record = readCloud();
        const computer = computerText.replace(/\s+/g, ' ').trim().slice(0, 30);
        const repository = repositoryText.trim().replace(/^https:\/\/github\.com\//, '').replace(/(\.git)?\/?$/, '');
        const token = tokenText.trim() || record.token;
        if (!computer || !/^[\w.-]+\/[\w.-]+$/.test(repository) || !token) {
            throw cloudError('form');
        }
        await checkRepository(repository, token);
        const isSameRepository = repository.toLowerCase() === record.repository?.toLowerCase();
        updateCloud({
            computer,
            repository,
            token,
            slotKey: record.slotKey ?? Rand.string(6),
            ...(!isSameRepository && { syncedSha: null, syncedSeconds: null, lastUploadAt: null, notifiedSha: null }),
        });
    };

    const replaceToken = async (tokenText) => {
        const token = tokenText.trim();
        if (!token) {
            throw cloudError('form');
        }
        await checkRepository(readCloud().repository, token);
        updateCloud({ token });
    };

    const showSetupDialog = () => {
        const record = readCloud();
        const computer = buildField('This computer\'s name', 'text', record.computer ?? '', 'Home');
        const repository = buildField('Repository', 'text', record.repository ?? '', 'your-name/pokeclicker-save');
        const token = buildField('Token', 'password', '', record.token ? 'Leave empty to keep the current one' : '');
        showCloudDialog('Connect to GitHub', () => {
            const help = buildElement('p');
            help.append('Make ', buildLink('a private repository', NEW_REPOSITORY_URL), ', then ',
                buildLink('a token', NEW_TOKEN_URL),
                ' that can reach only that repository, with Contents set to Read and write. Use the same two on both computers.');
            return [help, computer.wrapper, repository.wrapper, token.wrapper];
        }, [{
            label: 'Check and connect',
            run: async () => {
                await connectCloud(computer.input.value, repository.input.value, token.input.value);
                hideCloudDialog();
                notify('Connected to GitHub');
                handleCloudReconnected();
            },
        }]);
    };

    const showTokenDialog = () => {
        const token = buildField('Token', 'password', '', '');
        showCloudDialog('Update token', () => {
            const help = buildElement('p');
            help.append('Make ', buildLink('a new token', NEW_TOKEN_URL),
                ', then paste it here and on the other computer. Your save and settings stay as they are.');
            return [help, token.wrapper];
        }, [{
            label: 'Check and save',
            run: async () => {
                await replaceToken(token.input.value);
                hideCloudDialog();
                notify('Token updated');
                handleCloudReconnected();
            },
        }]);
    };

    const showStaleUploadDialog = (newest, runForced) => showCloudDialog('The cloud copy is newer', () => [
        buildParagraph(`${newest ? `${newest.computer} uploaded at ${newest.time}` : 'The other computer has uploaded'}. `
            + 'Uploading replaces that with this computer\'s copy. The replaced one can be imported for a week.'),
    ], [{ label: 'Upload anyway', variant: 'danger', run: runForced }]);

    // ---------------------------------------------------------------------
    // Cloud save: the save selector
    // ---------------------------------------------------------------------

    // On the card, then in the pop-up. The card's has to clear the version number beside it.
    const CLOUD_STATE_TEXT = {
        setup: ['Not connected', 'Not connected'],
        checking: ['Checking', 'Checking the cloud'],
        empty: ['Empty cloud slot', 'Empty cloud slot'],
        ready: ['Ready to download', 'Ready to download'],
        same: ['Same as cloud', 'Same as the cloud'],
        local: ['Newer here', 'This computer is newer'],
        cloud: ['Cloud is newer', 'Cloud is newer'],
        both: ['Both changed', 'Both changed'],
        offline: ['Offline', 'Can\'t reach GitHub'],
        refused: ['Token refused', 'GitHub refused the token'],
        missing: ['Repo not found', 'Repository not found'],
        locked: ['In another tab', 'Open in another tab'],
    };

    const cloudView = { state: 'checking', newest: null, check: null };
    let isOpeningCloudSlot = false;

    const isOnSaveSelector = () => !!document.querySelector('#saveSelector')
        && GameLoadState.getLoadState() === GameLoadState.states.none;

    const localCopyDetails = () => {
        const text = readSlotText(readCloud().slotKey);
        if (!text) {
            return null;
        }
        const copy = JSON.parse(text);
        const lastSeen = copy.player._lastSeen;
        return { ...describeCopy(copy), time: lastSeen ? GameConstants.formatDate(new Date(lastSeen)) : 'unknown time' };
    };

    const cloudStateDetail = () => {
        const { state, newest } = cloudView;
        const record = readCloud();
        const uploaded = newest ? `${newest.computer} uploaded at ${newest.time}.` : 'The other computer has uploaded.';
        const details = ['local', 'both'].includes(state) ? localCopyDetails() : null;
        const playedHere = details && record.syncedSeconds !== null
            ? `Played ${formatPlayTime(Math.max(0, details.seconds - record.syncedSeconds))} here since the last sync.`
            : 'This computer\'s copy changed since the last sync.';
        return {
            setup: 'Play one save on both computers through a private GitHub repository.',
            checking: 'Waiting for GitHub.',
            empty: 'Nothing is in the cloud yet. Import a save to start sharing it.',
            ready: uploaded,
            same: uploaded,
            local: `${playedHere} It uploads while you play.`,
            cloud: uploaded,
            both: `${uploaded} ${playedHere}`,
            offline: 'You can still play. Nothing uploads until GitHub can be reached.',
            refused: 'You can still play. Uploads are paused until you add a new token.',
            missing: 'Check the repository\'s name, and that the token can reach it. You can still play.',
            locked: 'Close that tab first, or it would overwrite this copy.',
        }[state];
    };

    const checkCloud = () => {
        const record = readCloud();
        const finish = (state, newest = null) => {
            // A later check has taken over.
            if (cloudView.check === check) {
                Object.assign(cloudView, { state, newest });
                renderCloudSelector();
            }
        };
        const run = async () => {
            // Lets the assignment below happen before anything finishes.
            await null;
            if (!isCloudConnected(record)) {
                finish('setup');
                return;
            }
            try {
                if (await isCloudSlotOpenElsewhere()) {
                    finish('locked');
                    return;
                }
                const sha = await fetchCloudSha();
                const newest = sha ? await fetchNewestUpload() : null;
                finish(compareCopies(readCloud(), localCopyDetails()?.seconds ?? null, sha), newest);
            } catch (error) {
                describeCloudError(error);
                finish(['refused', 'missing'].includes(error.kind) ? error.kind : 'offline');
            }
        };
        cloudView.state = 'checking';
        const check = run();
        cloudView.check = check;
        renderCloudSelector();
        return check;
    };

    // A new or repaired connection, from either the selector or the running game.
    function handleCloudReconnected() {
        isCloudUploadBlocked = false;
        cloudProblem = null;
        nextUploadAttemptAt = 0;
        if (isOnSaveSelector()) {
            checkCloud();
        }
    }

    const openCloudSlot = async () => {
        if (isOpeningCloudSlot || !isOnSaveSelector()) {
            return;
        }
        isOpeningCloudSlot = true;
        try {
            if (!await holdCloudLock()) {
                cloudView.state = 'locked';
                renderCloudSelector();
                showCloudStatusDialog();
                return;
            }
            // Another save may have been chosen while waiting.
            if (!isOnSaveSelector()) {
                return;
            }
            hideCloudMenu();
            hideCloudDialog();
            // What the game's own card does, in its order.
            document.querySelector('#saveSelector').remove();
            Save.key = readCloud().slotKey;
            App.start();
        } finally {
            isOpeningCloudSlot = false;
        }
    };

    // The game's card still shows the replaced copy, so it is drawn again.
    const redrawTrainerCard = () => {
        const { slotKey } = readCloud();
        const container = document.querySelector('#saveSelector .save-container');
        if (!container || !readSlotText(slotKey)) {
            return;
        }
        const card = SaveSelector.getTrainerCard(slotKey);
        const existing = container.querySelector(`.trainer-card-container[data-key="${slotKey}"]`);
        if (existing) {
            existing.replaceWith(card);
        } else {
            container.appendChild(card);
        }
    };

    const afterSlotReplaced = async () => {
        redrawTrainerCard();
        await checkCloud();
    };

    const downloadAndOpen = async () => {
        await downloadNewest();
        await openCloudSlot();
    };

    const showOlderCopyDialog = () => showCloudDialog('The cloud copy is newer', () => [
        buildParagraph(`${cloudStateDetail()} If you play this older copy, the two computers will have different progress.`),
    ], [
        { label: 'Open local anyway', variant: 'secondary', run: openCloudSlot },
        { label: 'Download first', run: downloadAndOpen },
    ]);

    const showChooseCopyDialog = () => showCloudDialog('Both copies changed', (dialog) => {
        const row = buildElement('div', 'row');
        const addCopy = (title, details, run) => {
            const column = buildElement('div', 'col-sm-6 mb-2');
            const card = buildElement('div', 'card h-100');
            card.appendChild(buildElement('div', 'card-header', title));
            const body = buildElement('div', 'card-body p-2');
            [details.time, `${formatPlayTime(details.seconds)} played`, `${details.badges} badges, ${details.pokedex} Pokédex`]
                .forEach((line) => body.appendChild(buildElement('div', null, line)));
            card.append(body, wireDialogButton(buildCloudButton('Play this one', 'primary'), dialog, run));
            column.appendChild(card);
            row.appendChild(column);
        };
        const newest = cloudView.newest ?? { computer: 'Unknown', time: 'unknown time', seconds: 0, badges: 0, pokedex: 0 };
        addCopy(`${readCloud().computer} (this computer)`, localCopyDetails(), openCloudSlot);
        addCopy(`${newest.computer} (cloud)`, newest, downloadAndOpen);
        return [
            buildParagraph('Neither copy has the other\'s progress. Which one do you want to play?'),
            row,
            buildParagraph('If you pick the cloud copy, this computer\'s copy is kept for Undo. The cloud copy can be imported for a week.'),
        ];
    });

    const requestOpenCloudSlot = async () => {
        if (cloudView.state === 'checking') {
            await Promise.race([
                cloudView.check,
                new Promise((resolve) => setTimeout(resolve, CLOUD_OPEN_WAIT_MS)),
            ]);
        }
        if (!isOnSaveSelector()) {
            return;
        }
        if (cloudView.state === 'cloud') {
            showOlderCopyDialog();
        } else if (cloudView.state === 'both') {
            showChooseCopyDialog();
        } else if (cloudView.state === 'locked') {
            showCloudStatusDialog();
        } else {
            await openCloudSlot();
        }
    };

    const importFileToCloudSlot = () => {
        hideCloudDialog();
        // The game reads Save.key a second after the file is chosen.
        Save.key = readCloud().slotKey;
        document.getElementById('import-save').click();
    };

    const showImportDialog = async () => {
        const fileAction = { label: 'Import a file instead', variant: 'secondary', run: importFileToCloudSlot };
        const title = 'Import from cloud';
        showCloudDialog(title, () => [buildParagraph('Waiting for GitHub.')], [fileAction]);
        const isStillShown = () => document.getElementById(`${CLOUD_DIALOG_ID}Label`)?.textContent === title
            && document.getElementById(CLOUD_DIALOG_ID).classList.contains('show');
        let uploads;
        try {
            uploads = await fetchPastWeek();
        } catch (error) {
            if (isStillShown()) {
                showCloudDialog(title, () => [buildParagraph(`${describeCloudError(error)} Past uploads can't be listed.`)], [fileAction]);
            }
            return;
        }
        if (!isStillShown()) {
            return;
        }
        showCloudDialog(title, (dialog) => {
            const wrapper = buildElement('div', 'table-responsive');
            const table = buildElement('table', 'table table-sm');
            const head = buildElement('tr');
            ['Uploaded', 'Computer', 'Played', ''].forEach((text) => head.appendChild(buildElement('th', null, text)));
            table.appendChild(buildElement('thead')).appendChild(head);
            const rows = table.appendChild(buildElement('tbody'));
            uploads.forEach((upload, index) => {
                const row = buildElement('tr');
                [upload.time + (index ? '' : ' (newest)'), upload.computer, formatPlayTime(upload.seconds)]
                    .forEach((text) => row.appendChild(buildElement('td', 'align-middle', text)));
                const button = wireDialogButton(buildCloudButton('Import', 'primary'), dialog, async () => {
                    await downloadOlder(upload.commit);
                    hideCloudDialog();
                    notify(`Imported the upload from ${upload.time}`);
                    await afterSlotReplaced();
                });
                row.appendChild(buildElement('td')).appendChild(button);
                rows.appendChild(row);
            });
            wrapper.appendChild(table);
            return [wrapper, buildParagraph('This replaces the save on this computer only. The replaced copy is kept for Undo.')];
        }, [fileAction]);
    };

    const uploadStoredSlot = async (options) => {
        const text = readSlotText(readCloud().slotKey);
        if (!text) {
            throw cloudError('invalid');
        }
        // Another tab could be playing it, ahead of what is stored.
        await withCloudLock(() => uploadCopy(text, options));
        hideCloudDialog();
        notify('Uploaded to the cloud');
        await checkCloud();
    };

    const runFromMenu = async (task) => {
        try {
            await task();
        } catch (error) {
            notify(describeCloudError(error));
            checkCloud();
        }
    };

    const requestStoredUpload = () => runFromMenu(async () => {
        if (cloudView.state === 'same') {
            notify('Already the same as the cloud');
            return;
        }
        try {
            await uploadStoredSlot();
        } catch (error) {
            if (error.kind !== 'stale') {
                throw error;
            }
            showStaleUploadDialog(await fetchNewestUpload(), () => uploadStoredSlot({ isForced: true }));
        }
    });

    const showDisconnectDialog = () => showCloudDialog('Disconnect this computer?', () => [
        buildParagraph('Uploads stop here and the token is removed from this browser. Your save and everything on GitHub stay.'),
        buildParagraph('The token still works until you delete it on GitHub. Deleting it also cuts off the other computer.'),
    ], [{
        label: 'Disconnect',
        variant: 'danger',
        run: async () => {
            updateCloud({ token: null });
            hideCloudDialog();
            await checkCloud();
        },
    }]);

    function showCloudStatusDialog() {
        const { state } = cloudView;
        if (state === 'setup') {
            showSetupDialog();
            return;
        }
        const open = { label: 'Open', run: openCloudSlot };
        const retry = {
            label: 'Try again',
            variant: 'secondary',
            run: async () => {
                await checkCloud();
                showCloudStatusDialog();
            },
        };
        const download = { label: 'Download and open', run: downloadAndOpen };
        const hasSlot = !!localCopyDetails();
        const actions = {
            checking: [retry],
            empty: [{ label: 'Import a save', run: importFileToCloudSlot }],
            ready: [download],
            same: [open],
            local: [open],
            cloud: [{ label: 'Open local anyway', variant: 'secondary', run: openCloudSlot }, download],
            both: [{ label: 'Choose a copy', run: showChooseCopyDialog }],
            offline: [retry, hasSlot && open],
            refused: [hasSlot && { ...open, variant: 'secondary' }, { label: 'Add new token', run: showTokenDialog }],
            missing: [hasSlot && { ...open, variant: 'secondary' }, { label: 'Check setup', run: showSetupDialog }],
            locked: [{ ...retry, label: 'Check again' }],
        }[state];
        const canImport = ['ready', 'same', 'local', 'cloud', 'both'].includes(state);
        const canUndo = state !== 'locked' && !!readSafetyCopy();
        showCloudDialog('Cloud slot', () => [
            buildElement('p', 'font-weight-bold mb-1', `☁ ${CLOUD_STATE_TEXT[state][1]}`),
            buildParagraph(cloudStateDetail()),
        ], [
            canImport && { label: 'Import from cloud', variant: 'secondary', run: showImportDialog },
            canUndo && {
                label: 'Undo last download',
                variant: 'secondary',
                run: async () => {
                    await undoDownload();
                    hideCloudDialog();
                    notify('The copy from before the download is back');
                    await afterSlotReplaced();
                },
            },
            ...actions,
        ]);
    }

    // --- the ⋮ menu ---

    const CLOUD_MENU_ID = 'helperCloudMenu';

    const hideCloudMenu = () => document.getElementById(CLOUD_MENU_ID)?.classList.remove('show');

    const showCloudMenu = (event) => {
        let menu = document.getElementById(CLOUD_MENU_ID);
        if (!menu) {
            menu = buildElement('div', 'dropdown-menu py-0');
            menu.id = CLOUD_MENU_ID;
            document.body.appendChild(menu);
        }
        const { state } = cloudView;
        const isLocked = state === 'locked';
        const hasSlot = !!localCopyDetails();
        const isCloudOut = ['offline', 'refused', 'missing', 'locked', 'checking'].includes(state);
        menu.textContent = '';
        // The game's own order and colours.
        [
            hasSlot && ['Download (to cloud)', 'success', requestStoredUpload, isCloudOut],
            hasSlot && ['Load', 'info', () => runFromMenu(requestOpenCloudSlot), isLocked],
            state === 'empty'
                ? ['Import', 'warning', importFileToCloudSlot, false]
                : ['Import (from cloud)', 'warning', showImportDialog, isLocked],
            ['Update token', 'secondary', showTokenDialog, false],
            ['Disconnect', 'secondary', showDisconnectDialog, false],
            hasSlot && ['Delete', 'danger', () => {
                Save.key = readCloud().slotKey;
                Save.delete();
            }, isLocked],
        ].filter(Boolean).forEach(([label, variant, run, isDisabled]) => {
            const item = buildElement('button', `dropdown-item bg-${variant}`, label);
            item.type = 'button';
            item.disabled = isDisabled;
            item.style.opacity = isDisabled ? '0.45' : '';
            item.addEventListener('click', () => {
                hideCloudMenu();
                run();
            });
            menu.appendChild(item);
        });
        // A keyboard press has no pointer position.
        const box = event.target.getBoundingClientRect();
        const left = event.clientX ? event.pageX : box.left + window.scrollX;
        const top = event.clientY ? event.pageY : box.bottom + window.scrollY;
        Object.assign(menu.style, { position: 'absolute', left: `${left}px`, top: `${top}px` });
        // The game shows its own menu with an inline display, so the class alone will not hide it.
        $('#saveSelectorContextMenu').removeClass('show').hide();
        menu.classList.add('show');
    };

    // --- drawing ---

    const CLOUD_EMPTY_CARD_ID = 'helperCloudEmptyCard';

    const buildCloudText = (label) => {
        const button = buildElement('button', 'helper-cloud-text', `☁ ${label}`);
        button.type = 'button';
        // 14px is the size of the card's Badges, Pokédex and Time rows.
        Object.assign(button.style, {
            position: 'absolute', bottom: '4px', left: '50%', transform: 'translateX(-50%)', zIndex: 2,
            background: 'none', border: 0, padding: 0, font: 'inherit', fontSize: '14px', color: 'inherit', whiteSpace: 'nowrap',
        });
        button.addEventListener('mouseenter', () => { button.style.textDecoration = 'underline'; });
        button.addEventListener('mouseleave', () => { button.style.textDecoration = ''; });
        return button;
    };

    // A long row of challenge icons reaches under the text, so it moves up one line.
    const clearChallengeIcons = (card, text) => {
        const icons = card.querySelector('.challenge-badges');
        if (!icons) {
            return;
        }
        icons.style.bottom = '';
        const textBox = text.getBoundingClientRect();
        const isCovered = [...icons.children].some((icon) => {
            const box = icon.getBoundingClientRect();
            return box.left < textBox.right && box.right > textBox.left && box.top < textBox.bottom && box.bottom > textBox.top;
        });
        if (isCovered) {
            icons.style.bottom = '24px';
        }
    };

    // Outside .save-container and without trainer-card, or the game would sort it
    // as a save and give it a number key.
    const buildEmptyCloudCard = () => {
        const row = buildElement('div', 'justify-content-center container row');
        row.id = CLOUD_EMPTY_CARD_ID;
        const column = buildElement('div', 'mb-3 col-lg-4 col-md-6 col-sm-12');
        const card = buildElement('div', 'card font-weight-bold');
        Object.assign(card.style, { border: '2px dashed', minHeight: '120px' });
        const button = buildElement('button', 'card-body clickable text-center');
        button.type = 'button';
        Object.assign(button.style, { background: 'none', border: 0, font: 'inherit', color: 'inherit' });
        const icon = buildElement('div', null, '☁');
        Object.assign(icon.style, { fontSize: '40px', lineHeight: 1 });
        button.append(icon, buildElement('div', null, CLOUD_STATE_TEXT[cloudView.state][0]));
        button.addEventListener('click', showCloudStatusDialog);
        card.appendChild(button);
        if (cloudView.state !== 'setup') {
            const dots = buildElement('button', 'position-absolute px-1', '⋮');
            dots.type = 'button';
            dots.setAttribute('aria-label', 'Cloud slot menu');
            Object.assign(dots.style, { top: 0, left: '2px', background: 'none', border: 0, font: 'inherit', color: 'inherit', cursor: 'help' });
            dots.addEventListener('click', showCloudMenu);
            card.appendChild(dots);
            card.addEventListener('contextmenu', (event) => {
                event.preventDefault();
                showCloudMenu(event);
            });
        }
        column.appendChild(card);
        row.appendChild(column);
        return row;
    };

    const findCloudTrainerCard = () => {
        const { slotKey } = readCloud();
        return slotKey ? document.querySelector(`#saveSelector .trainer-card[data-key="${slotKey}"]`) : null;
    };

    function renderCloudSelector() {
        const container = document.querySelector('#saveSelector .save-container');
        if (!container) {
            return;
        }
        document.getElementById(CLOUD_EMPTY_CARD_ID)?.remove();
        document.querySelectorAll('#saveSelector .helper-cloud-text').forEach((text) => text.remove());
        // Disconnected, the save is an ordinary local card beside a "Not connected" one.
        const card = isCloudConnected() ? findCloudTrainerCard() : null;
        if (card && readSlotText(readCloud().slotKey)) {
            clearChallengeIcons(card, card.appendChild(buildCloudText(CLOUD_STATE_TEXT[cloudView.state][0])));
        } else {
            container.parentNode.insertBefore(buildEmptyCloudCard(), container);
        }
    }

    // Caught before the game's own handlers: its card, number keys and right-click
    // Load all open the slot without looking at the cloud.
    const guardCloudCard = (event) => {
        if (!event.target?.closest?.(`#${CLOUD_MENU_ID}`)) {
            hideCloudMenu();
        }
        const card = event.target?.closest?.('#saveSelector .trainer-card');
        if (!card || !isCloudConnected() || card.dataset.key !== readCloud().slotKey) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (event.type === 'contextmenu' || event.target.closest('.context-menu-button')) {
            showCloudMenu(event);
        } else if (event.target.closest('.helper-cloud-text')) {
            showCloudStatusDialog();
        } else {
            runFromMenu(requestOpenCloudSlot);
        }
    };

    const insertCloudSelector = () => {
        if (typeof GameLoadState === 'undefined' || !isOnSaveSelector()) {
            return;
        }
        document.addEventListener('click', guardCloudCard, true);
        document.addEventListener('contextmenu', guardCloudCard, true);
        checkCloud();
    };

    // An imported file is a change made here, whatever play time it holds.
    const watchCloudFileImport = () => {
        document.addEventListener('change', (event) => {
            const { slotKey } = readCloud();
            if (event.target?.id === 'import-save' && slotKey && Save.key === slotKey) {
                updateCloud({ syncedSeconds: null });
            }
        }, true);
    };

    // ---------------------------------------------------------------------
    // Cloud save: while playing
    // ---------------------------------------------------------------------

    const CLOUD_PANEL_ID = 'helperCloudPanel';
    const CLOUD_PANEL_BODY_ID = 'helperCloudPanelBody';

    let isCloudUploading = false;
    // A refused token or missing repository: no point retrying until it is fixed.
    let isCloudUploadBlocked = false;
    // What the status line says instead of the countdown.
    let cloudProblem = null;
    let nextUploadAttemptAt = 0;
    let hasNotifiedUploadFailure = false;
    let cloudPlayingSince = null;

    const isPlayingCloudSlot = () => {
        if (typeof Save === 'undefined' || typeof GameLoadState === 'undefined'
            || GameLoadState.getLoadState() !== GameLoadState.states.running) {
            return false;
        }
        const record = readCloud();
        return isCloudConnected(record) && Save.key === record.slotKey;
    };

    // The running game, not what is stored: auto save can be off.
    const uploadRunningSlot = async (options) => {
        await uploadCopy(JSON.stringify({ player, save: Save.getSaveObject(), settings: Settings.toJSON() }), options);
        isCloudUploadBlocked = false;
        cloudProblem = null;
        nextUploadAttemptAt = 0;
        hasNotifiedUploadFailure = false;
    };

    const describeSkippedUpload = async () => {
        const newest = await fetchNewestUpload().catch(() => null);
        return `Skipped: ${newest ? `${newest.computer} uploaded at ${newest.time}` : 'the other computer has uploaded'}`;
    };

    const handleFailedAutomaticUpload = async (error) => {
        if (error.kind === 'stale') {
            nextUploadAttemptAt = Date.now() + CLOUD_UPLOAD_INTERVAL_MS;
            cloudProblem = await describeSkippedUpload();
            if (readCloud().notifiedSha !== error.sha) {
                notify(`Cloud upload. ${cloudProblem}`);
                updateCloud({ notifiedSha: error.sha });
            }
            return;
        }
        cloudProblem = describeCloudError(error);
        isCloudUploadBlocked = ['refused', 'readonly', 'missing'].includes(error.kind);
        nextUploadAttemptAt = Date.now() + CLOUD_RETRY_INTERVAL_MS;
        if (!hasNotifiedUploadFailure) {
            hasNotifiedUploadFailure = true;
            notify(`Cloud upload failed. ${cloudProblem}`);
        }
    };

    const isCloudUploadDue = (now) => {
        // Further off than any wait is ever set: the clock was moved back.
        const isWaiting = now < nextUploadAttemptAt && nextUploadAttemptAt - now <= CLOUD_UPLOAD_INTERVAL_MS;
        if (isWaiting || isCloudUploadBlocked || now - cloudPlayingSince < CLOUD_START_DELAY_MS) {
            return false;
        }
        const { lastUploadAt } = readCloud();
        return lastUploadAt === null || lastUploadAt > now || now - lastUploadAt >= CLOUD_UPLOAD_INTERVAL_MS;
    };

    // Checks the clock rather than setting a long timer, which sleep would break.
    const cloudTick = async () => {
        if (!isPlayingCloudSlot()) {
            cloudPlayingSince = null;
            return;
        }
        const now = Date.now();
        if (cloudPlayingSince === null || cloudPlayingSince > now) {
            cloudPlayingSince = now;
            // For a slot opened before the helper could guard it.
            holdCloudLock();
        }
        if (isCloudUploading || !isCloudUploadDue(now)) {
            return;
        }
        isCloudUploading = true;
        try {
            await uploadRunningSlot();
        } catch (error) {
            await handleFailedAutomaticUpload(error).catch(describeCloudError);
        } finally {
            isCloudUploading = false;
            refreshCloudPanel();
        }
    };

    const uploadNow = async (options) => {
        if (isCloudUploading) {
            return;
        }
        isCloudUploading = true;
        refreshCloudPanel();
        try {
            await uploadRunningSlot(options);
            hideCloudDialog();
            notify('Uploaded to the cloud');
        } catch (error) {
            if (error.kind === 'stale') {
                const newest = await fetchNewestUpload().catch(() => null);
                cloudProblem = await describeSkippedUpload();
                showStaleUploadDialog(newest, () => uploadNow({ isForced: true }));
            } else {
                cloudProblem = describeCloudError(error);
                isCloudUploadBlocked = ['refused', 'readonly', 'missing'].includes(error.kind);
                notify(cloudProblem);
            }
        } finally {
            isCloudUploading = false;
            refreshCloudPanel();
        }
    };

    const cloudStatusText = () => {
        if (isCloudUploading) {
            return 'Uploading';
        }
        if (cloudProblem) {
            return cloudProblem;
        }
        const { lastUploadAt } = readCloud();
        if (lastUploadAt === null) {
            return 'Not uploaded yet';
        }
        const sinceUpload = Math.max(0, Date.now() - lastUploadAt);
        const untilNext = CLOUD_UPLOAD_INTERVAL_MS - sinceUpload;
        return `Uploaded ${formatPlayTime(sinceUpload / 1000)} ago, `
            + (untilNext > 0 ? `next in ${formatPlayTime(untilNext / 1000)}` : 'next one is due');
    };

    const buildCloudPanel = () => {
        const { panel, body } = buildCard(CLOUD_PANEL_ID, CLOUD_PANEL_BODY_ID, 'Cloud save', 'sortable');
        body.classList.add('text-center');
        const uploadButton = buildCloudButton('Upload now', 'primary');
        uploadButton.id = 'helperCloudUpload';
        uploadButton.addEventListener('click', () => uploadNow());
        const tokenButton = buildCloudButton('Update token', 'secondary');
        tokenButton.id = 'helperCloudToken';
        tokenButton.classList.add('ml-2');
        tokenButton.addEventListener('click', showTokenDialog);
        const status = buildElement('div', 'mt-2', '');
        status.id = 'helperCloudStatus';
        [uploadButton, tokenButton, status].forEach((element) => body.appendChild(element));
        Object.assign(controlElements, {
            cloudPanel: panel, cloudUploadButton: uploadButton, cloudTokenButton: tokenButton, cloudStatus: status,
        });
        return panel;
    };

    function refreshCloudPanel() {
        const panel = controlElements.cloudPanel;
        if (!panel) {
            return;
        }
        const isPlaying = isPlayingCloudSlot();
        setShown(panel, isPlaying);
        if (!isPlaying) {
            return;
        }
        controlElements.cloudUploadButton.disabled = isCloudUploading;
        setShown(controlElements.cloudTokenButton, isCloudUploadBlocked);
        controlElements.cloudStatus.textContent = cloudStatusText();
    }

    /* ===================== boot           ===================== */
    // ---------------------------------------------------------------------
    // Wiring
    // ---------------------------------------------------------------------

    const handleKeyDown = (event) => {
        if (event.ctrlKey || event.altKey || event.metaKey) {
            return;
        }
        const pressedKey = event.key.toLowerCase();
        // The runs box takes numbers only, so V there still means start.
        const isInSafariRunsBox = event.target.id === 'helperSafariRuns' && pressedKey === SAFARI_TOGGLE_KEY;
        if (event.target.matches('input, textarea, [contenteditable]') && !isInSafariRunsBox) {
            return;
        }
        if (pressedKey === CRAWLER_TOGGLE_KEY) {
            // Inert away from a dungeon. Stopping is always allowed.
            if (!isCrawlerRunning && !isAtDungeon()) {
                return;
            }
            toggleCrawler();
        } else if (pressedKey === CLICKER_TOGGLE_KEY) {
            isClickerRunning = !isClickerRunning;
            notify(`Auto clicker ${isClickerRunning ? 'ON' : 'OFF'}`);
            refreshPanel();
        } else if (pressedKey === MINING_TOGGLE_KEY) {
            isMiningRunning = !isMiningRunning;
            notify(`Auto mining ${isMiningRunning ? 'ON' : 'OFF'}`);
            refreshPanel();
        } else if (pressedKey === FILL_HATCHERY_KEY) {
            fillHatcheryToCapacity();
        } else if (pressedKey === SAFARI_TOGGLE_KEY) {
            // Only on the safari screen, entrance included.
            if (App.game?.gameState !== gameStates().safari) {
                return;
            }
            if (isInSafariRunsBox) {
                // Blurring fires `change`, so a count still being typed is used.
                event.preventDefault();
                event.target.blur();
            }
            toggleSafari();
        }
    };

    const boot = () => {
        const isGameReady = typeof DungeonRunner !== 'undefined'
            && typeof Battle !== 'undefined'
            && typeof PartyController !== 'undefined'
            && typeof BattleFrontierRunner !== 'undefined'
            && typeof Point !== 'undefined'
            && typeof App !== 'undefined'
            && typeof Notifier !== 'undefined';

        if (!isGameReady) {
            setTimeout(boot, 500);
            return;
        }

        // Idempotent, so a retry cannot duplicate an earlier control.
        const isEverythingInserted = insertPanel()
            && insertHatcheryButton() && insertUndergroundSellButtons()
            && insertSafariButton() && insertFarmTab();
        if (!isEverythingInserted) {
            setTimeout(boot, 500);
            return;
        }

        // Each on its own guard: one patch throwing must not stop the timers below.
        [patchBattleLost, patchSortModules, patchDungeonLeave, patchProgressEggs, subscribeSafariProgress,
            insertCloudSelector, watchCloudFileImport]
            .forEach((patch) => guardedTick(patch.name, patch)());
        DungeonRunner.dungeonFinished.subscribe(guardedTick('dungeon finished', handleDungeonFinished));

        const tickSource = startTicks([
            { label: 'auto clicker', interval: CLICK_INTERVAL_MS, run: clickerTick },
            { label: 'dungeon crawler', interval: CRAWLER_INTERVAL_MS, run: crawlerTick },
            { label: 'panel refresh', interval: PANEL_REFRESH_INTERVAL_MS, run: refreshPanel },
            { label: 'hatchery auto-fill', interval: HATCHERY_AUTO_FILL_INTERVAL_MS, run: hatcheryAutoFillTick },
            { label: 'auto safari', interval: SAFARI_INTERVAL_MS, run: safariTick },
            { label: 'auto mining', interval: MINING_INTERVAL_MS, run: miningTick },
            { label: 'auto farm', interval: FARM_INTERVAL_MS, run: farmTick },
            { label: 'quest patch', interval: PANEL_REFRESH_INTERVAL_MS, run: installQuestPatch },
            { label: 'cloud save', interval: CLOUD_TICK_INTERVAL_MS, run: cloudTick },
        ]);
        document.addEventListener('keydown', guardedTick('hotkey', handleKeyDown));

        console.log(`[helper] ready (${tickSource} timers)`
            + `\n  ${CRAWLER_TOGGLE_KEY.toUpperCase()} — start/stop dungeon crawler`
            + `\n  ${CLICKER_TOGGLE_KEY.toUpperCase()} — toggle auto clicker`
            + `\n  ${MINING_TOGGLE_KEY.toUpperCase()} — toggle auto mining`
            + `\n  ${FILL_HATCHERY_KEY.toUpperCase()} — fill the hatchery and queue`
            + `\n  ${SAFARI_TOGGLE_KEY.toUpperCase()} — start/stop auto safari`);
    };

    boot();
})();
