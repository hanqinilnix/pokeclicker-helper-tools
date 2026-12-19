// Hotkeys, timers and start-up. Loaded last.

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
