const {spawn} = require('node:child_process');
const {createHash, randomUUID} = require('node:crypto');
const {existsSync} = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');

const maxBytes = 32 * 1024 * 1024;
const entry = 'crashboard://board/';
const mimeTypes = {css: 'text/css', html: 'text/html', js: 'text/javascript'};
const assetNames = [
    'index.html', 'app.js', 'calendar.js', 'daily.css', 'daily.js', 'desktop.css',
    'desktop.js', 'importance.js', 'priority.js', 'slots.css', 'slots.js', 'style.css', 'task-links.js'
];

function boardAsset(url) {
    const location = new URL(url);
    if (location.protocol !== 'crashboard:' || location.host !== 'board' || location.username || location.password) {
        return null;
    }
    const name = location.pathname === '/' ? 'index.html' : location.pathname.slice(1);
    if (!assetNames.includes(name)) return null;
    return {name, contentType: mimeTypes[path.extname(name).slice(1)] + '; charset=utf-8'};
}

function externalURL(value) {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
}

async function readOptional(file) {
    try {
        const contents = await fs.readFile(file);
        if (contents.length > maxBytes) throw Error('The local board file is too large.');
        return contents.toString('utf8');
    } catch (error) {
        if (error.code === 'ENOENT') return '';
        throw error;
    }
}

async function openBoard(root) {
    const settings = await readOptional(path.join(root, 'config.json'));
    const config = settings ? JSON.parse(settings) : {};
    const target = config?.sshTarget;
    if (!config || Array.isArray(config) || typeof config !== 'object' ||
        (target != null && (typeof target !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9.@:_-]{0,252}$/.test(target)))) {
        throw Error('The Crashboard config needs an SSH target such as board-server or user@example.net.');
    }

    const name = target ? createHash('sha256').update(target).digest('hex') : 'local';
    const folder = path.join(root, 'Boards', name);
    await fs.mkdir(folder, {recursive: true, mode: 0o700});
    const file = path.join(folder, 'board.json');
    return {
        target,
        read: () => readOptional(file),
        async write(contents) {
            if (Buffer.byteLength(contents) > maxBytes) throw Error('The local board file is too large.');
            const temporary = path.join(folder, randomUUID() + '.tmp');
            try {
                await fs.writeFile(temporary, contents, {flag: 'wx', mode: 0o600});
                await fs.rename(temporary, file);
            } finally {
                await fs.rm(temporary, {force: true});
            }
        }
    };
}

function sshBinary() {
    if (process.platform === 'win32' && process.env.SystemRoot) {
        const executable = path.join(process.env.SystemRoot, 'System32', 'OpenSSH', 'ssh.exe');
        if (existsSync(executable)) return executable;
    }
    return 'ssh';
}

function requestBackend(target, payload) {
    const unavailable = 'The sync backend is unreachable. Check your network and SSH configuration.';
    if (Buffer.byteLength(payload) > maxBytes) throw Error('The sync request is too large.');
    return new Promise((resolve, reject) => {
        const child = spawn(sshBinary(), [
            '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=5',
            '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=2', '--', target,
            'exec python3 -I "$HOME/.local/lib/crashboard/backend.py"'
        ], {windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']});
        const chunks = [];
        let size = 0;
        const timer = setTimeout(() => {
            reject(Error(unavailable));
            child.kill();
        }, 35000);
        child.once('error', () => {
            clearTimeout(timer);
            reject(Error(unavailable));
        });
        child.stdin.on('error', () => { /* The exit handler reports transport failures. */ });
        child.stdout.on('data', chunk => {
            size += chunk.length;
            if (size > maxBytes) {
                reject(Error('The sync backend returned too much data.'));
                child.kill();
                return;
            }
            chunks.push(chunk);
        });
        child.once('close', code => {
            clearTimeout(timer);
            if (size > maxBytes) return;
            if (code !== 0) return reject(Error(unavailable));
            const output = Buffer.concat(chunks).toString('utf8');
            try {
                const response = JSON.parse(output);
                if (!response || Array.isArray(response) || typeof response !== 'object') throw Error();
                resolve(output);
            } catch {
                reject(Error('The sync backend returned an unreadable response.'));
            }
        });
        child.stdin.end(payload);
    });
}

module.exports = {assetNames, boardAsset, entry, externalURL, openBoard, requestBackend};
