/* keyhtml desktop — the bridge between the editor page and the app (see keyhtml/static/js/desktop.js).
   Only the editor gets it: decks that are playing, and frames inside the editor, do not. */
const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame && location.pathname === '/edit') {
  const boot = ipcRenderer.sendSync('kh:boot') || {};
  const listeners = [];
  ipcRenderer.on('kh:command', (_e, name, arg) => listeners.forEach((fn) => fn(name, arg)));
  contextBridge.exposeInMainWorld('khDesktop', {
    platform: process.platform,
    home: boot.home || '',
    version: boot.version || '',
    sshRoot: boot.sshRoot || '',
    mas: !!boot.mas, // the Mac App Store build, in the App Sandbox: no ssh, no files by path
    invoke: (name, arg) => ipcRenderer.invoke('kh:invoke', name, arg),
    send: (name, arg) => ipcRenderer.send('kh:send', name, arg),
    onCommand: (fn) => { listeners.push(fn); },
  });
}
