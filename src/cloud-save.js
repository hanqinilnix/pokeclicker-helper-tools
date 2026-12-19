// Cloud save: one slot shared between computers through a private GitHub
// repository. Storage and sync rules first, then the save selector's card, then
// the in-game card and its automatic uploads.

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
