import defaultMenu from 'electron-default-menu';
import { app, BrowserWindow, dialog, globalShortcut, Menu, shell } from 'electron';
import { join } from 'node:path';

import './ipc-handlers';
import contextMenu from 'electron-context-menu';

contextMenu();

let mainWindow: BrowserWindow | null = null;

// TRACKING_TOOL_NO_QUIT_PROMPT=1 skips the quit confirmation, so automated runs can close the app
const quitPromptEnabled = !process.env.TRACKING_TOOL_NO_QUIT_PROMPT;
let showExitPrompt = quitPromptEnabled;

const createWindow = () => {
  mainWindow = new BrowserWindow({
    backgroundColor: '#F7F7F7',
    minWidth: 400,
    show: false,
    title: `Tracking Tool v${app.getVersion()}`,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      preload: join(__dirname, '../preload/index.js'),
    },
    height: 860,
    width: 1280,
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'));
  }

  mainWindow.once('ready-to-show', () => {
    mainWindow!.show();
  });

  // Forward find-in-page results to the renderer
  mainWindow.webContents.on('found-in-page', (_event, result) => {
    mainWindow!.webContents.send('find:result', result);
  });

  mainWindow.on('focus', () => {
    globalShortcut.register('CommandOrControl+F', () => {
      if (mainWindow?.webContents) {
        mainWindow.webContents.send('on-find', '');
      }
    });
  });

  mainWindow.on('blur', () => {
    globalShortcut.unregister('CommandOrControl+F');
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.on('close', async (e) => {
    if (!showExitPrompt) {
      return;
    }

    e.preventDefault();

    const response = await dialog.showMessageBox(mainWindow!, {
      type: 'question',
      buttons: ['&Yes', '&No'],
      normalizeAccessKeys: true,
      cancelId: 1,
      defaultId: 0,
      title: 'Confirm',
      message: 'Are you sure you want to quit?',
    });

    if (response.response === 0) {
      showExitPrompt = false;
      mainWindow!.close();
    }
  });
};

const generateMenu = () => {
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(Menu.buildFromTemplate(defaultMenu(app, shell)));
  } else {
    Menu.setApplicationMenu(null);
  }
};

app.on('ready', () => {
  showExitPrompt = quitPromptEnabled;

  createWindow();
  generateMenu();
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('activate', () => {
  if (mainWindow === null) {
    showExitPrompt = quitPromptEnabled;
    createWindow();
  }
});
