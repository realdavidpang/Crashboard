const {contextBridge, ipcRenderer} = require('electron');

contextBridge.exposeInMainWorld('crashboardDesktop', {
    syncConfigured: process.argv.includes('--crashboard-sync-configured'),
    async request(action, payload) {
        const reply = await ipcRenderer.invoke('crashboard:desktop', action, payload);
        if (reply.error) throw Error(reply.error);
        return reply.value;
    }
});
