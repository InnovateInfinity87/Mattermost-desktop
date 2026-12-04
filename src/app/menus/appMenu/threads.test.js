// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {Menu} from 'electron';

import ThreadManager from 'app/threads/threadManager';
import TileManager from 'app/threads/tileManager';
import PopoutManager from 'app/windows/popoutManager';
import ServerManager from 'common/servers/serverManager';
import ViewManager from 'common/views/viewManager';

import createThreadsMenu, {createThreadsListTemplate, openShortcutsMenu, openThreadsMenu} from './threads';

jest.mock('electron', () => ({
    Menu: {
        buildFromTemplate: jest.fn(),
    },
}));

jest.mock('main/i18nManager', () => ({
    localizeMessage: jest.fn((id, defaultMessage) => defaultMessage),
}));

jest.mock('app/threads/threadManager', () => ({
    __esModule: true,
    default: {
        getThreads: jest.fn(),
        getThreadByViewId: jest.fn(),
        togglePin: jest.fn(),
    },
}));

jest.mock('app/threads/tileManager', () => ({
    __esModule: true,
    default: {
        show: jest.fn(),
        isMinimized: jest.fn(),
        minimize: jest.fn(),
        restoreLast: jest.fn(),
        focus: jest.fn(),
        move: jest.fn(),
        resize: jest.fn(),
        toggleSplit: jest.fn(),
        toggleZoom: jest.fn(),
        toggleChannel: jest.fn(),
        toggleWindow: jest.fn(),
        close: jest.fn(),
        getFocusedThreadViewId: jest.fn(),
    },
}));

jest.mock('app/windows/popoutManager', () => ({
    openPopout: jest.fn(),
    getWindow: jest.fn(),
}));

jest.mock('common/servers/serverManager', () => ({
    getCurrentServerId: jest.fn(),
}));

jest.mock('common/views/MattermostView', () => ({
    ViewType: {
        TAB: 'tab',
        WINDOW: 'window',
        TILE: 'tile',
    },
}));

jest.mock('common/views/viewManager', () => ({
    getView: jest.fn(),
    getPrimaryView: jest.fn(),
}));

describe('app/menus/appMenu/threads', () => {
    const thread = (name, props) => ({
        serverId: 'server-1',
        path: `/_popout/thread/team/${name}`,
        postId: name,
        teamName: 'team',
        channelId: 'channel-1',
        channelName: 'Town Square',
        title: name,
        pinned: false,
        ...props,
    });

    const views = {
        'tile-1': {id: 'tile-1', type: 'tile'},
        'tile-2': {id: 'tile-2', type: 'tile'},
        'window-1': {id: 'window-1', type: 'window'},
    };

    const labels = (items) => items.map((item) => item.label ?? item.type);

    beforeEach(() => {
        ServerManager.getCurrentServerId.mockReturnValue('server-1');
        ThreadManager.getThreads.mockReturnValue([]);
        ViewManager.getView.mockImplementation((viewId) => views[viewId]);
        ViewManager.getPrimaryView.mockReturnValue({id: 'primary-1'});
        TileManager.isMinimized.mockImplementation((viewId) => viewId === 'tile-2');
    });

    afterEach(() => {
        jest.clearAllMocks();
    });

    describe('createThreadsListTemplate', () => {
        it('should show a disabled item when there are no threads', () => {
            expect(createThreadsListTemplate()).toEqual([{label: 'No open or pinned threads', enabled: false}]);
        });

        it('should show a disabled item when there is no current server', () => {
            ServerManager.getCurrentServerId.mockReturnValue(undefined);

            expect(createThreadsListTemplate()).toEqual([{label: 'No open or pinned threads', enabled: false}]);
            expect(ThreadManager.getThreads).not.toHaveBeenCalled();
        });

        it('should group threads by channel, pinned threads first, then by title', () => {
            ThreadManager.getThreads.mockReturnValue([
                thread('zebra', {viewId: 'tile-1'}),
                thread('other', {channelId: 'channel-2', channelName: 'Off-Topic', viewId: 'window-1'}),
                thread('apple', {viewId: 'tile-2'}),
                thread('mango', {pinned: true}),
            ]);

            const template = createThreadsListTemplate();

            expect(labels(template)).toEqual([
                'Town Square',
                '· mango',
                '▁ apple',
                '▣ zebra',
                'separator',
                'Off-Topic',
                '□ other',
            ]);
            expect(template[0].enabled).toBe(false);
            expect(template[5].enabled).toBe(false);
        });

        it('should group by channel name until the channel id is known', () => {
            ThreadManager.getThreads.mockReturnValue([
                thread('one', {channelId: undefined}),
                thread('two', {channelId: undefined}),
                thread('three', {channelId: undefined, channelName: undefined}),
            ]);

            expect(labels(createThreadsListTemplate())).toEqual([
                'Town Square',
                '· one',
                '· two',
                'separator',
                'Unknown channel',
                '· three',
            ]);
        });

        it('should not let an ampersand become a mnemonic', () => {
            ThreadManager.getThreads.mockReturnValue([thread('this & that', {channelName: 'R&D'})]);

            expect(labels(createThreadsListTemplate())).toEqual(['R&&D', '· this && that']);
        });

        it('should offer to open and unpin a pinned thread without a view', () => {
            const pinned = thread('mango', {pinned: true});
            ThreadManager.getThreads.mockReturnValue([pinned]);

            const submenu = createThreadsListTemplate()[1].submenu;
            expect(labels(submenu)).toEqual(['Open', 'Unpin']);

            submenu[0].click();
            expect(PopoutManager.openPopout).toHaveBeenCalledWith('server-1', pinned.path, 'primary-1', {isRHS: true});

            submenu[1].click();
            expect(ThreadManager.togglePin).toHaveBeenCalledWith('server-1', pinned.path);
        });

        it('should not open a thread when the server has no primary view', () => {
            ThreadManager.getThreads.mockReturnValue([thread('mango', {pinned: true})]);
            ViewManager.getPrimaryView.mockReturnValue(undefined);

            createThreadsListTemplate()[1].submenu[0].click();
            expect(PopoutManager.openPopout).not.toHaveBeenCalled();
        });

        it('should offer the tile actions for a tile', () => {
            ThreadManager.getThreads.mockReturnValue([thread('zebra', {viewId: 'tile-1'})]);

            const submenu = createThreadsListTemplate()[1].submenu;
            expect(labels(submenu)).toEqual(['Open', 'Pin', 'Minimize', 'Move to own window', 'Close']);

            submenu[2].click();
            expect(TileManager.minimize).toHaveBeenCalledWith('tile-1');

            submenu[3].click();
            expect(TileManager.toggleWindow).toHaveBeenCalledWith('tile-1');

            submenu[4].click();
            expect(TileManager.close).toHaveBeenCalledWith('tile-1');
            expect(PopoutManager.getWindow).not.toHaveBeenCalled();
        });

        it('should offer to restore a minimized tile', () => {
            ThreadManager.getThreads.mockReturnValue([thread('apple', {viewId: 'tile-2'})]);

            const submenu = createThreadsListTemplate()[1].submenu;
            expect(labels(submenu)).toEqual(['Open', 'Pin', 'Restore', 'Move to own window', 'Close']);

            submenu[2].click();
            expect(TileManager.show).toHaveBeenCalledWith('tile-2');
            expect(TileManager.minimize).not.toHaveBeenCalled();
        });

        it('should offer the window actions for a thread window', () => {
            ThreadManager.getThreads.mockReturnValue([thread('other', {viewId: 'window-1'})]);

            const submenu = createThreadsListTemplate()[1].submenu;
            expect(labels(submenu)).toEqual(['Open', 'Pin', 'Move to main window', 'Close']);

            submenu[2].click();
            expect(TileManager.toggleWindow).toHaveBeenCalledWith('window-1');

            const browserWindow = {close: jest.fn()};
            PopoutManager.getWindow.mockReturnValue({browserWindow});
            submenu[3].click();
            expect(PopoutManager.getWindow).toHaveBeenCalledWith('window-1');
            expect(browserWindow.close).toHaveBeenCalled();
            expect(TileManager.close).not.toHaveBeenCalled();
        });
    });

    describe('openThreadsMenu', () => {
        it('should pop up the thread list', () => {
            const popup = jest.fn();
            Menu.buildFromTemplate.mockReturnValue({popup});

            openThreadsMenu();

            expect(Menu.buildFromTemplate).toHaveBeenCalledWith([{label: 'No open or pinned threads', enabled: false}]);
            expect(popup).toHaveBeenCalled();
        });
    });

    describe('openShortcutsMenu', () => {
        it('should pop up the commands of the Threads menu, without the threads', () => {
            ThreadManager.getThreads.mockReturnValue([thread('zebra', {viewId: 'tile-1'})]);
            const popup = jest.fn();
            Menu.buildFromTemplate.mockReturnValue({popup});

            openShortcutsMenu();

            const shortcuts = Menu.buildFromTemplate.mock.calls[0][0];
            const commands = createThreadsMenu().submenu.slice(createThreadsMenu().submenu.findIndex((item) => item.accelerator));
            expect(labels(shortcuts)).toEqual(labels(commands));
            expect(shortcuts.map((item) => [item.accelerator, item.enabled, item.visible])).toEqual(commands.map((item) => [item.accelerator, item.enabled, item.visible]));
            expect(labels(shortcuts)).not.toContain('▣ zebra');
            expect(popup).toHaveBeenCalled();
        });
    });

    describe('createThreadsMenu', () => {
        const commands = (menu) => menu.submenu.filter((item) => item.accelerator);
        const originalPlatform = process.platform;

        // The shortcuts depend on the platform, the tests below expect those of macOS unless they say otherwise
        beforeEach(() => {
            Object.defineProperty(process, 'platform', {value: 'darwin'});
        });

        afterEach(() => {
            Object.defineProperty(process, 'platform', {value: originalPlatform});
        });

        it('should list the threads before the commands', () => {
            ThreadManager.getThreads.mockReturnValue([thread('zebra', {viewId: 'tile-1'})]);

            const menu = createThreadsMenu();

            expect(menu.id).toBe('threads');
            expect(menu.label).toBe('&Threads');
            expect(labels(menu.submenu).slice(0, 4)).toEqual(['Town Square', '▣ zebra', 'separator', 'Show Thread List']);
        });

        const onPlatform = (platform, run) => {
            const original = process.platform;
            Object.defineProperty(process, 'platform', {value: platform});
            try {
                return run();
            } finally {
                Object.defineProperty(process, 'platform', {value: original});
            }
        };

        it('should bind every shortcut once', () => {
            const accelerators = onPlatform('darwin', () => commands(createThreadsMenu()).map((item) => item.accelerator));

            expect(accelerators).toEqual([
                'Ctrl+Alt+D',
                'Ctrl+Alt+P',
                'Ctrl+Alt+Shift+-',
                'Ctrl+Alt+-',
                'Ctrl+Alt+Shift+Space',
                'Ctrl+Alt+Shift+Q',
                'Ctrl+Alt+H',
                'Ctrl+Alt+Left',
                'Ctrl+Alt+J',
                'Ctrl+Alt+Down',
                'Ctrl+Alt+K',
                'Ctrl+Alt+Up',
                'Ctrl+Alt+L',
                'Ctrl+Alt+Right',
                'Ctrl+Alt+Shift+H',
                'Ctrl+Alt+Shift+Left',
                'Ctrl+Alt+Shift+J',
                'Ctrl+Alt+Shift+Down',
                'Ctrl+Alt+Shift+K',
                'Ctrl+Alt+Shift+Up',
                'Ctrl+Alt+Shift+L',
                'Ctrl+Alt+Shift+Right',
                'Ctrl+Alt+Y',
                'Ctrl+Alt+U',
                'Ctrl+Alt+I',
                'Ctrl+Alt+O',
                'Ctrl+Alt+E',
                'Ctrl+Alt+F',
                'Ctrl+Alt+C',
            ]);
        });

        it.each(['win32', 'linux'])('should use Alt on %s, where Ctrl+Alt is AltGr, without the arrow keys', (platform) => {
            const accelerators = onPlatform(platform, () => commands(createThreadsMenu()).map((item) => item.accelerator));

            expect(accelerators).toEqual([
                'Alt+D',
                'Alt+P',
                'Alt+Shift+-',
                'Alt+-',
                'Alt+Shift+Space',
                'Alt+Shift+Q',
                'Alt+H',
                'Alt+J',
                'Alt+K',
                'Alt+L',
                'Alt+Shift+H',
                'Alt+Shift+J',
                'Alt+Shift+K',
                'Alt+Shift+L',
                'Alt+Y',
                'Alt+U',
                'Alt+I',
                'Alt+O',
                'Alt+E',
                'Alt+F',
                'Alt+C',
            ]);
        });

        it('should hide the arrow key variants only', () => {
            const hidden = commands(createThreadsMenu()).filter((item) => item.visible === false);

            expect(hidden).toHaveLength(8);
            hidden.forEach((item) => expect(item.accelerator).toMatch(/\+(Left|Down|Up|Right)$/));
        });

        it('should only enable the thread list command without a thread view', () => {
            ThreadManager.getThreads.mockReturnValue([thread('mango', {pinned: true})]);

            const enabled = commands(createThreadsMenu()).filter((item) => item.enabled !== false);

            expect(enabled.map((item) => item.accelerator)).toEqual(['Ctrl+Alt+D']);
        });

        it('should enable every command when a thread has a view', () => {
            ThreadManager.getThreads.mockReturnValue([thread('other', {viewId: 'window-1'})]);

            commands(createThreadsMenu()).forEach((item) => expect(item.enabled).not.toBe(false));
        });

        it('should run the commands on the focused pane', () => {
            ThreadManager.getThreads.mockReturnValue([thread('zebra', {viewId: 'tile-1'})]);
            const click = (accelerator) => commands(createThreadsMenu()).find((item) => item.accelerator === accelerator).click({}, {}, {});

            click('Ctrl+Alt+H');
            click('Ctrl+Alt+Down');
            expect(TileManager.focus.mock.calls).toEqual([['left'], ['down']]);

            click('Ctrl+Alt+Shift+K');
            click('Ctrl+Alt+Shift+Right');
            expect(TileManager.move.mock.calls).toEqual([['up'], ['right']]);

            ['Y', 'U', 'I', 'O'].forEach((key) => click(`Ctrl+Alt+${key}`));
            expect(TileManager.resize.mock.calls).toEqual([['left'], ['down'], ['up'], ['right']]);

            click('Ctrl+Alt+E');
            expect(TileManager.toggleSplit).toHaveBeenCalledWith();
            click('Ctrl+Alt+F');
            expect(TileManager.toggleZoom).toHaveBeenCalledWith();
            click('Ctrl+Alt+C');
            expect(TileManager.toggleChannel).toHaveBeenCalledWith();
            click('Ctrl+Alt+Shift+Q');
            expect(TileManager.close).toHaveBeenCalledWith();
            click('Ctrl+Alt+Shift+-');
            expect(TileManager.minimize).toHaveBeenCalledWith();
            click('Ctrl+Alt+-');
            expect(TileManager.restoreLast).toHaveBeenCalledWith();
            click('Ctrl+Alt+Shift+Space');
            expect(TileManager.toggleWindow).toHaveBeenCalledWith();
        });

        it('should pin the focused thread', () => {
            const focused = thread('zebra', {viewId: 'tile-1'});
            ThreadManager.getThreads.mockReturnValue([focused]);
            ThreadManager.getThreadByViewId.mockReturnValue(focused);
            const pin = commands(createThreadsMenu()).find((item) => item.accelerator === 'Ctrl+Alt+P');

            pin.click();
            expect(ThreadManager.togglePin).not.toHaveBeenCalled();

            TileManager.getFocusedThreadViewId.mockReturnValue('tile-1');
            pin.click();
            expect(ThreadManager.getThreadByViewId).toHaveBeenCalledWith('tile-1');
            expect(ThreadManager.togglePin).toHaveBeenCalledWith('server-1', focused.path);
        });

        it('should pop up the thread list', () => {
            const popup = jest.fn();
            Menu.buildFromTemplate.mockReturnValue({popup});

            commands(createThreadsMenu()).find((item) => item.accelerator === 'Ctrl+Alt+D').click();
            expect(popup).toHaveBeenCalled();
        });
    });
});
