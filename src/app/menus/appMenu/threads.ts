// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {MenuItemConstructorOptions} from 'electron';
import {Menu} from 'electron';

import ThreadManager from 'app/threads/threadManager';
import TileManager from 'app/threads/tileManager';
import PopoutManager from 'app/windows/popoutManager';
import ServerManager from 'common/servers/serverManager';
import {ViewType} from 'common/views/MattermostView';
import ViewManager from 'common/views/viewManager';
import {localizeMessage} from 'main/i18nManager';

import type {Thread} from 'types/threads';

const TILE_MARKER = '▣';
const WINDOW_MARKER = '□';
const MINIMIZED_MARKER = '▁';
const CLOSED_MARKER = '·';

// A single & in a menu label marks the mnemonic
const escapeLabel = (label: string) => label.replace(/&/g, '&&');

function getCurrentThreads() {
    const serverId = ServerManager.getCurrentServerId();
    return serverId ? ThreadManager.getThreads(serverId) : [];
}

function createThreadItem({serverId, path, title, pinned, viewId}: Thread): MenuItemConstructorOptions {
    const view = viewId ? ViewManager.getView(viewId) : undefined;
    const isTile = view?.type === ViewType.TILE;
    const isMinimized = Boolean(view && isTile && TileManager.isMinimized(view.id));

    let marker = CLOSED_MARKER;
    if (isMinimized) {
        marker = MINIMIZED_MARKER;
    } else if (isTile) {
        marker = TILE_MARKER;
    } else if (view) {
        marker = WINDOW_MARKER;
    }

    const submenu: MenuItemConstructorOptions[] = [{
        label: localizeMessage('main.menus.app.threads.open', 'Open'),
        click() {
            const parentView = ViewManager.getPrimaryView(serverId);
            if (parentView) {
                PopoutManager.openPopout(serverId, path, parentView.id, {isRHS: true});
            }
        },
    }, {
        label: pinned ? localizeMessage('main.menus.app.threads.unpin', 'Unpin') : localizeMessage('main.menus.app.threads.pin', 'Pin'),
        click() {
            ThreadManager.togglePin(serverId, path);
        },
    }];

    if (view) {
        if (isTile) {
            submenu.push({
                label: isMinimized ? localizeMessage('main.menus.app.threads.restore', 'Restore') : localizeMessage('main.menus.app.threads.minimize', 'Minimize'),
                click() {
                    if (isMinimized) {
                        TileManager.show(view.id);
                    } else {
                        TileManager.minimize(view.id);
                    }
                },
            });
        }
        submenu.push({
            label: isTile ? localizeMessage('main.menus.app.threads.moveToOwnWindow', 'Move to own window') : localizeMessage('main.menus.app.threads.moveToMainWindow', 'Move to main window'),
            click() {
                TileManager.toggleWindow(view.id);
            },
        }, {
            label: localizeMessage('main.menus.app.threads.close', 'Close'),
            click() {
                if (isTile) {
                    TileManager.close(view.id);
                } else {
                    // Closing the window is what tells the view that opened the thread
                    PopoutManager.getWindow(view.id)?.browserWindow.close();
                }
            },
        });
    }

    return {label: `${marker} ${escapeLabel(title)}`, submenu};
}

export function createThreadsListTemplate(threads = getCurrentThreads()): MenuItemConstructorOptions[] {
    if (!threads.length) {
        return [{
            label: localizeMessage('main.menus.app.threads.noThreads', 'No open or pinned threads'),
            enabled: false,
        }];
    }

    const channels = new Map<string, Thread[]>();
    threads.forEach((thread) => {
        const key = thread.channelId ?? thread.channelName ?? '';
        channels.set(key, [...(channels.get(key) ?? []), thread]);
    });

    return [...channels.values()].flatMap((channelThreads, index) => [
        ...(index ? [{type: 'separator' as const}] : []),
        {
            label: escapeLabel(channelThreads.find((thread) => thread.channelName)?.channelName ?? localizeMessage('main.menus.app.threads.unknownChannel', 'Unknown channel')),
            enabled: false,
        },
        ...channelThreads.
            sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.title.localeCompare(b.title)).
            map(createThreadItem),
    ]);
}

export function openThreadsMenu() {
    Menu.buildFromTemplate(createThreadsListTemplate()).popup();
}

// Every tiling command with its accelerator, for the Threads menu and the shortcuts popup.
// Enabled when the current server has a thread view, not by focus: nothing rebuilds the menu when the focus moves between panes.
function createCommandsTemplate(threads = getCurrentThreads()): MenuItemConstructorOptions[] {
    const enabled = threads.some((thread) => thread.viewId);

    // On Windows and Linux, Ctrl+Alt is also AltGr, so Ctrl+Alt+letter would take characters such as € or @ from the
    // keyboard: the commands are on Alt there, as in i3 and Windows tiling managers
    const mac = process.platform === 'darwin';
    const modifier = mac ? 'Ctrl+Alt' : 'Alt';
    const command = (label: string, key: string, click: () => void): MenuItemConstructorOptions => ({
        label,
        accelerator: `${modifier}+${key}`,
        enabled,
        click,
    });

    // An item takes one accelerator, the arrow key gets a hidden twin. Only on macOS: elsewhere Alt with an arrow key
    // already goes back and forward in the history and moves between channels in Mattermost.
    const withArrow = (label: string, key: string, arrow: string, click: () => void): MenuItemConstructorOptions[] => [
        command(label, key, click),
        ...(mac ? [{...command(label, arrow, click), visible: false}] : []),
    ];

    return [
        {
            label: localizeMessage('main.menus.app.threads.showList', 'Show Thread List'),
            accelerator: `${modifier}+D`,
            click: openThreadsMenu,
        },
        command(localizeMessage('main.menus.app.threads.togglePin', 'Pin or Unpin Thread'), 'P', () => {
            const viewId = TileManager.getFocusedThreadViewId();
            const thread = viewId && ThreadManager.getThreadByViewId(viewId);
            if (thread) {
                ThreadManager.togglePin(thread.serverId, thread.path);
            }
        }),
        command(localizeMessage('main.menus.app.threads.minimizeFocused', 'Minimize Thread'), 'Shift+-', () => TileManager.minimize()),
        command(localizeMessage('main.menus.app.threads.restoreLast', 'Restore Last Minimized Thread'), '-', () => TileManager.restoreLast()),
        command(localizeMessage('main.menus.app.threads.toggleWindow', 'Move Thread to or from Own Window'), 'Shift+Space', () => TileManager.toggleWindow()),
        command(localizeMessage('main.menus.app.threads.closeFocused', 'Close Thread'), 'Shift+Q', () => TileManager.close()),
        {type: 'separator'},
        ...withArrow(localizeMessage('main.menus.app.threads.focusLeft', 'Focus Left'), 'H', 'Left', () => TileManager.focus('left')),
        ...withArrow(localizeMessage('main.menus.app.threads.focusDown', 'Focus Down'), 'J', 'Down', () => TileManager.focus('down')),
        ...withArrow(localizeMessage('main.menus.app.threads.focusUp', 'Focus Up'), 'K', 'Up', () => TileManager.focus('up')),
        ...withArrow(localizeMessage('main.menus.app.threads.focusRight', 'Focus Right'), 'L', 'Right', () => TileManager.focus('right')),
        {type: 'separator'},
        ...withArrow(localizeMessage('main.menus.app.threads.moveLeft', 'Move Left'), 'Shift+H', 'Shift+Left', () => TileManager.move('left')),
        ...withArrow(localizeMessage('main.menus.app.threads.moveDown', 'Move Down'), 'Shift+J', 'Shift+Down', () => TileManager.move('down')),
        ...withArrow(localizeMessage('main.menus.app.threads.moveUp', 'Move Up'), 'Shift+K', 'Shift+Up', () => TileManager.move('up')),
        ...withArrow(localizeMessage('main.menus.app.threads.moveRight', 'Move Right'), 'Shift+L', 'Shift+Right', () => TileManager.move('right')),
        {type: 'separator'},
        command(localizeMessage('main.menus.app.threads.narrower', 'Make Narrower'), 'Y', () => TileManager.resize('left')),
        command(localizeMessage('main.menus.app.threads.taller', 'Make Taller'), 'U', () => TileManager.resize('down')),
        command(localizeMessage('main.menus.app.threads.shorter', 'Make Shorter'), 'I', () => TileManager.resize('up')),
        command(localizeMessage('main.menus.app.threads.wider', 'Make Wider'), 'O', () => TileManager.resize('right')),
        {type: 'separator'},
        command(localizeMessage('main.menus.app.threads.toggleSplit', 'Toggle Split Orientation'), 'E', () => TileManager.toggleSplit()),
        command(localizeMessage('main.menus.app.threads.toggleZoom', 'Zoom Pane'), 'F', () => TileManager.toggleZoom()),
        command(localizeMessage('main.menus.app.threads.toggleChannel', 'Show or Hide Channel'), 'C', () => TileManager.toggleChannel()),
    ];
}

export function openShortcutsMenu() {
    Menu.buildFromTemplate(createCommandsTemplate()).popup();
}

export default function createThreadsMenu(): MenuItemConstructorOptions {
    const threads = getCurrentThreads();

    return {
        id: 'threads',
        label: localizeMessage('main.menus.app.threads', '&Threads'),
        submenu: [
            ...createThreadsListTemplate(threads),
            {type: 'separator'},
            ...createCommandsTemplate(threads),
        ],
    };
}
