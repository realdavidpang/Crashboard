const {app, BrowserWindow, dialog, ipcMain, Menu, protocol, shell} = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const {boardAsset, entry, externalURL, openBoard, requestBackend} = require('./host.cjs');

protocol.registerSchemesAsPrivileged([{scheme: 'crashboard', privileges: {standard: true, secure: true}}]);

function openLink(value) {
    const url = externalURL(value);
    if (url) shell.openExternal(url).catch(() => {});
}

function boardMenu(window, hasBackend) {
    const action = script => () => window.webContents.executeJavaScript(script).catch(() => {});
    return Menu.buildFromTemplate([
        {label: 'Board', submenu: [
            {label: 'New Task', accelerator: 'CommandOrControl+N',
                click: action("document.querySelector('#add-task')?.click()")},
            {label: 'Sync Now', accelerator: 'CommandOrControl+R', enabled: hasBackend,
                click: action('window.crashboard?.sync()')},
            {type: 'separator'},
            {role: 'quit'}
        ]},
        {role: 'editMenu'},
        {role: 'viewMenu', submenu: [{role: 'resetZoom'}, {role: 'zoomIn'}, {role: 'zoomOut'}, {role: 'togglefullscreen'}]}
    ]);
}

async function launch() {
    const folder = process.env.CRASHBOARD_DATA_DIR || path.join(app.getPath('appData'), 'Crashboard');
    const board = await openBoard(folder);
    const web = path.join(__dirname, '..', 'Web');

    protocol.handle('crashboard', async request => {
        const asset = boardAsset(request.url);
        if (request.method !== 'GET' || !asset) return new Response(null, {status: 404});
        try {
            const contents = await fs.readFile(path.join(web, asset.name));
            return new Response(contents, {headers: {'Content-Type': asset.contentType}});
        } catch {
            return new Response(null, {status: 404});
        }
    });

    const window = new BrowserWindow({
        title: 'Crashboard', width: 1200, height: 850, minWidth: 620, minHeight: 480, show: false,
        webPreferences: {
            preload: path.join(__dirname, 'preload.cjs'),
            contextIsolation: true, sandbox: true, nodeIntegration: false,
            additionalArguments: board.target ? ['--crashboard-sync-configured'] : []
        }
    });
    window.once('ready-to-show', () => window.show());
    window.webContents.on('will-navigate', event => {
        if (event.url === entry) return;
        event.preventDefault();
        openLink(event.url);
    });
    window.webContents.setWindowOpenHandler(({url}) => {
        openLink(url);
        return {action: 'deny'};
    });
    window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    window.webContents.session.setPermissionCheckHandler(() => false);
    Menu.setApplicationMenu(boardMenu(window, Boolean(board.target)));

    ipcMain.handle('crashboard:desktop', async (event, action, payload) => {
        if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame ||
            event.senderFrame.url !== entry || typeof payload !== 'string') {
            return {error: 'Crashboard received an invalid app request.'};
        }
        try {
            if (action === 'read') return {value: await board.read()};
            if (action === 'write') {
                await board.write(payload);
                return {value: ''};
            }
            if (action === 'backend' && board.target) return {value: await requestBackend(board.target, payload)};
            return {error: 'Crashboard received an invalid app request.'};
        } catch (error) {
            return {error: error.message};
        }
    });

    app.on('second-instance', () => {
        if (window.isMinimized()) window.restore();
        window.focus();
    });
    await window.loadURL(entry);
}

if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    app.on('window-all-closed', () => app.quit());
    app.whenReady().then(launch).catch(error => {
        dialog.showErrorBox('Crashboard could not open', error.message);
        app.quit();
    });
}
