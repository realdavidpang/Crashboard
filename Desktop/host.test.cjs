const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {assetNames, boardAsset, externalURL, openBoard} = require('./host.cjs');

test('the custom protocol exposes only the bundled board assets', async () => {
    assert.equal(boardAsset('crashboard://board/').name, 'index.html');
    for (const name of assetNames) {
        assert.equal(boardAsset('crashboard://board/' + name).name, name);
        await fs.access(path.join(__dirname, '..', 'Web', name));
    }
    assert.equal(boardAsset('crashboard://board/config.json'), null);
    assert.equal(boardAsset('crashboard://board/%2Fstyle.css'), null);
    assert.equal(boardAsset('crashboard://board:8000/'), null);
    assert.equal(boardAsset('crashboard://another-host/'), null);
    assert.equal(externalURL('https://example.org/'), 'https://example.org/');
    assert.equal(externalURL('https://user:password@example.org/'), null);
    assert.equal(externalURL('file:///example'), null);
});

test('board state persists separately for local mode and each SSH target', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crashboard-storage-'));
    t.after(() => fs.rm(root, {recursive: true, force: true}));
    const configure = target => fs.writeFile(path.join(root, 'config.json'), JSON.stringify({sshTarget: target}));
    const local = await openBoard(root);
    assert.equal(await local.read(), '');
    await local.write('{"tasks":[]}');
    await local.write('{"tasks":[{"title":"Draft"}]}');
    assert.equal(await (await openBoard(root)).read(), '{"tasks":[{"title":"Draft"}]}');

    await configure('board-server');
    const remote = await openBoard(root);
    assert.equal(remote.target, 'board-server');
    assert.equal(await remote.read(), '');
    await remote.write('{"operations":[]}');
    await configure('other-board');
    assert.equal(await (await openBoard(root)).read(), '');
    await configure(null);
    assert.equal(await (await openBoard(root)).read(), '{"tasks":[{"title":"Draft"}]}');

    await configure('-oProxyCommand=test');
    await assert.rejects(openBoard(root), /needs an SSH target/);
});
