/* Renders build/icon.svg to build/icon.png (1024 px), which electron-builder turns into the app icon.
   Run:  npm run icon */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const build = path.join(__dirname, '..', 'build');
app.dock && app.dock.hide();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1024, height: 1024, useContentSize: true, transparent: true, frame: false,
    webPreferences: { offscreen: true } });
  const svg = fs.readFileSync(path.join(build, 'icon.svg'), 'utf8');
  await win.loadURL('data:text/html,' + encodeURIComponent('<body style="margin:0;background:transparent">' + svg));
  await new Promise((r) => setTimeout(r, 300));
  const img = (await win.webContents.capturePage()).resize({ width: 1024, height: 1024 });
  fs.writeFileSync(path.join(build, 'icon.png'), img.toPNG());
  app.quit();
});
