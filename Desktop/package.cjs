const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {assetNames} = require('./host.cjs');
const manifest = require('../package.json');

async function build() {
    const [platform, arch = process.arch, ...extra] = process.argv.slice(2);
    if (!['win32', 'linux'].includes(platform) || !['x64', 'arm64'].includes(arch) || extra.length) {
        throw Error('Build usage: npm run build:windows or build:linux, optionally followed by -- x64 or -- arm64.');
    }

    const {packager} = await import('@electron/packager');
    const project = path.join(__dirname, '..');
    const stage = await fs.mkdtemp(path.join(os.tmpdir(), 'crashboard-package-'));
    try {
        // Package only the application files, keeping local settings and board data out of the bundle.
        for (const [folder, files] of [
            ['Desktop', ['host.cjs', 'main.cjs', 'preload.cjs']],
            ['Web', assetNames]
        ]) {
            await fs.mkdir(path.join(stage, folder));
            await Promise.all(files.map(file => fs.copyFile(path.join(project, folder, file), path.join(stage, folder, file))));
        }
        const {name, productName, version, description, main} = manifest;
        await fs.writeFile(path.join(stage, 'package.json'), JSON.stringify({name, productName, version, description, main}));
        const outputs = await packager({
            dir: stage, name: productName, executableName: productName,
            electronVersion: manifest.devDependencies.electron, platform, arch,
            out: path.join(project, 'dist'), asar: true, overwrite: true, prune: false
        });
        for (const output of outputs) console.log(output);
    } finally {
        await fs.rm(stage, {recursive: true, force: true});
    }
}

build().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
