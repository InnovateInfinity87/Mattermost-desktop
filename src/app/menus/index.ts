// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {ipcMain, Menu, type MenuItemConstructorOptions} from 'electron';

import MainWindow from 'app/mainWindow/mainWindow';
import Tray from 'app/system/tray/tray';
import TabManager from 'app/tabs/tabManager';
import ThreadManager from 'app/threads/threadManager';
import TileManager from 'app/threads/tileManager';
import {
    DEVELOPER_MODE_UPDATED,
    EMIT_CONFIGURATION,
    MAIN_WINDOW_FOCUSED,
    OPEN_THREADS_MENU,
    OPEN_THREAD_SHORTCUTS_MENU,
    SERVER_SWITCHED,
    TAB_ADDED,
    TAB_ORDER_UPDATED,
    TAB_REMOVED,
    THREADS_UPDATED,
    TILES_UPDATED,
    UPDATE_SHORTCUT_MENU,
    VIEW_TITLE_UPDATED,
    VIEW_TYPE_ADDED,
} from 'common/communication';
import Config from 'common/config';
import ServerManager from 'common/servers/serverManager';
import ViewManager from 'common/views/viewManager';
import {shouldShowTrayIcon} from 'main/app/utils';
import DeveloperMode from 'main/developerMode';

import createEditMenu from './appMenu/edit';
import {createAppMenu, createFileMenu} from './appMenu/file';
import createHelpMenu from './appMenu/help';
import createHistoryMenu from './appMenu/history';
import createThreadsMenu, {openShortcutsMenu, openThreadsMenu} from './appMenu/threads';
import createViewMenu from './appMenu/view';
import createWindowMenu from './appMenu/window';
import createTrayMenu from './tray';

export class MenuManager {
    constructor() {
        ipcMain.on(UPDATE_SHORTCUT_MENU, this.refreshMenu);
        ipcMain.on(EMIT_CONFIGURATION, this.refreshMenu);
        ipcMain.on(OPEN_THREADS_MENU, openThreadsMenu);
        ipcMain.on(OPEN_THREAD_SHORTCUTS_MENU, openShortcutsMenu);

        DeveloperMode.on(DEVELOPER_MODE_UPDATED, this.refreshMenu);
        TabManager.on(TAB_ADDED, this.refreshMenu);
        TabManager.on(TAB_REMOVED, this.refreshMenu);
        TabManager.on(TAB_ORDER_UPDATED, this.refreshMenu);
        ViewManager.on(VIEW_TITLE_UPDATED, this.refreshMenu);
        ViewManager.on(VIEW_TYPE_ADDED, this.refreshMenu);
        MainWindow.on(MAIN_WINDOW_FOCUSED, this.refreshMenu);
        ThreadManager.on(THREADS_UPDATED, this.refreshMenu);
        TileManager.on(TILES_UPDATED, this.refreshMenu);
        ServerManager.on(SERVER_SWITCHED, this.refreshMenu);
    }

    refreshMenu = () => {
        const appMenuTemplate: MenuItemConstructorOptions[] = [];

        if (process.platform === 'darwin') {
            appMenuTemplate.push(createAppMenu());
        }
        appMenuTemplate.push(
            createFileMenu(),
            createEditMenu(),
            createViewMenu(),
            createHistoryMenu(),
            ...(Config.openThreadsAsTiles ? [createThreadsMenu()] : []),
            createWindowMenu(),
            createHelpMenu(),
        );

        Menu.setApplicationMenu(Menu.buildFromTemplate(appMenuTemplate));

        // set up context menu for tray icon
        if (shouldShowTrayIcon()) {
            Tray.setMenu(createTrayMenu());
        }
    };
}

const menuManager = new MenuManager();
export default menuManager;
