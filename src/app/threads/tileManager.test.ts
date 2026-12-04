// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {ipcMain as originalIpcMain} from 'electron';
import {EventEmitter} from 'events';

import OriginalMainWindow from 'app/mainWindow/mainWindow';
import OriginalModalManager from 'app/mainWindow/modals/modalManager';
import OriginalTabManager from 'app/tabs/tabManager';
import OriginalThreadManager from 'app/threads/threadManager';
import type {MattermostWebContentsView} from 'app/views/MattermostWebContentsView';
import OriginalWebContentsManager from 'app/views/webContentsManager';
import {
    LOAD_FAILED,
    LOAD_SUCCESS,
    TAB_FOCUSED,
    TAB_SWITCH_REQUESTED,
    MAIN_WINDOW_RESIZED,
    POPOUT_CLOSED,
    RELOAD_VIEW,
    REQUEST_THREADS,
    RESIZE_TILE_SPLIT,
    SERVER_LOGGED_IN_CHANGED,
    SERVER_SWITCHED,
    THREADS_UPDATED,
    TILE_ACTION,
    TILES_UPDATED,
    UPDATE_TARGET_URL,
    VIEW_CREATED,
    VIEW_REMOVED,
    VIEW_TYPE_ADDED,
    VIEW_TYPE_REMOVED,
    WINDOW_CLOSE,
} from 'common/communication';
import OriginalServerManager from 'common/servers/serverManager';
import type {MattermostView} from 'common/views/MattermostView';
import {ViewType} from 'common/views/MattermostView';
import OriginalViewManager from 'common/views/viewManager';
import {getWindowBoundaries as originalGetWindowBoundaries} from 'main/utils';

import type {Thread, TileLayout} from 'types/threads';

import {TileManager} from './tileManager';

jest.mock('electron', () => {
    const {EventEmitter: Emitter} = jest.requireActual('events');
    return {ipcMain: new Emitter()};
});

jest.mock('app/mainWindow/mainWindow', () => {
    const {EventEmitter: Emitter} = jest.requireActual('events');
    const mainWindow = new Emitter();
    mainWindow.get = jest.fn();
    mainWindow.sendToRenderer = jest.fn();
    return {
        __esModule: true,
        default: mainWindow,
    };
});

jest.mock('app/mainWindow/modals/modalManager', () => ({
    __esModule: true,
    default: {
        isModalDisplayed: jest.fn(),
    },
}));

jest.mock('app/tabs/tabManager', () => {
    const {EventEmitter: Emitter} = jest.requireActual('events');
    const tabManager = new Emitter();
    tabManager.setTabBoundsProvider = jest.fn();
    tabManager.setTabFocusProvider = jest.fn();
    tabManager.applyTabBounds = jest.fn();
    tabManager.getCurrentActiveTabView = jest.fn();
    return {
        __esModule: true,
        default: tabManager,
    };
});

jest.mock('app/threads/threadManager', () => {
    const {EventEmitter: Emitter} = jest.requireActual('events');
    const threadManager = new Emitter();
    threadManager.getThreads = jest.fn();
    threadManager.getThreadByViewId = jest.fn();
    threadManager.togglePin = jest.fn();
    return {
        __esModule: true,
        default: threadManager,
    };
});

jest.mock('app/views/webContentsManager', () => ({
    __esModule: true,
    default: {
        createView: jest.fn(),
        getView: jest.fn(),
        getViewByWebContentsId: jest.fn(),
        getFocusedView: jest.fn(),
        removeView: jest.fn(),
    },
}));

jest.mock('common/servers/serverManager', () => {
    const {EventEmitter: Emitter} = jest.requireActual('events');
    const serverManager = new Emitter();
    serverManager.getCurrentServerId = jest.fn();
    serverManager.updateCurrentServer = jest.fn();
    return {
        __esModule: true,
        default: serverManager,
    };
});

jest.mock('common/views/viewManager', () => {
    const {EventEmitter: Emitter} = jest.requireActual('events');
    const viewManager = new Emitter();
    viewManager.getView = jest.fn();
    viewManager.removeView = jest.fn();
    viewManager.updateViewType = jest.fn();
    viewManager.isViewLimitReached = jest.fn();
    return {
        __esModule: true,
        default: viewManager,
    };
});

jest.mock('main/utils', () => ({
    getWindowBoundaries: jest.fn(),
}));

const ipcMain = jest.mocked(originalIpcMain);
const MainWindow = jest.mocked(OriginalMainWindow);
const ModalManager = jest.mocked(OriginalModalManager);
const TabManager = jest.mocked(OriginalTabManager);
const ThreadManager = jest.mocked(OriginalThreadManager);
const WebContentsManager = jest.mocked(OriginalWebContentsManager);
const ServerManager = jest.mocked(OriginalServerManager);
const ViewManager = jest.mocked(OriginalViewManager);
const getWindowBoundaries = jest.mocked(originalGetWindowBoundaries);

const windowBounds = {x: 0, y: 40, width: 1600, height: 800};

// Half of the window each, 4px apart
const tabBounds = {x: 0, y: 40, width: 798, height: 800};
const tileBounds = {x: 802, y: 40, width: 798, height: 800};

const createWebContentsView = (id: string) => {
    const webContents = Object.assign(new EventEmitter(), {
        id: Number(id.replace(/\D/g, '')),
        insertCSS: jest.fn(() => Promise.resolve(`css-${id}`)),
        removeInsertedCSS: jest.fn(() => Promise.resolve()),
        isDestroyed: jest.fn(() => false),
    });
    const nativeView = {
        webContents,
        visible: true,
        setVisible: jest.fn((visible: boolean) => {
            nativeView.visible = visible;
        }),
    };
    return Object.assign(new EventEmitter(), {
        id,
        webContents,
        nativeView,
        getWebContentsView: () => nativeView,
        focus: jest.fn(),
        setBounds: jest.fn(),
        isErrored: jest.fn(() => false),
        updateParentWindow: jest.fn(),
        sendToRenderer: jest.fn(),
    });
};

describe('app/threads/tileManager', () => {
    let tileManager: TileManager;
    let views: Map<string, MattermostView>;
    let webContentsViews: Map<string, ReturnType<typeof createWebContentsView>>;
    let focusedViewId: string | undefined;
    let currentServerId: string;
    let tabView: ReturnType<typeof createWebContentsView>;

    const browserWindow = {
        contentView: {
            addChildView: jest.fn(),
            removeChildView: jest.fn(),
        },
    };
    const mainWindow = {
        browserWindow,
        showURLView: jest.fn(),
        handleAltKeyPressed: jest.fn(),
    };

    const getTabBounds = () => TabManager.setTabBoundsProvider.mock.calls[0][0](windowBounds);
    const focusInPlaceOfTab = () => TabManager.setTabFocusProvider.mock.calls[0][0]();
    const getLayout = () => MainWindow.sendToRenderer.mock.calls.findLast(([channel]) => channel === TILES_UPDATED)![1] as TileLayout;
    const getPanes = () => Object.fromEntries(getLayout().tiles.map((tile) => [tile.viewId, tile.bounds]));

    const focusView = (viewId: string) => {
        focusedViewId = viewId;
        webContentsViews.get(viewId)?.webContents.emit('focus');
    };

    const createTile = (id: string, serverId = 'server-1', parentViewId?: string) => {
        views.set(id, {id, serverId, type: ViewType.TILE, parentViewId} as MattermostView);
        ViewManager.emit(VIEW_CREATED, id);
        if (serverId === currentServerId) {
            focusView(id);
        }
        return webContentsViews.get(id)!;
    };

    beforeEach(() => {
        jest.clearAllMocks();
        [ipcMain, MainWindow, TabManager, ThreadManager, ServerManager, ViewManager].forEach((emitter) => emitter.removeAllListeners());

        views = new Map();
        webContentsViews = new Map();
        focusedViewId = undefined;
        currentServerId = 'server-1';
        tabView = createWebContentsView('tab-0');

        Object.defineProperty(MainWindow, 'window', {value: mainWindow, configurable: true});
        MainWindow.get.mockReturnValue(browserWindow as never);
        getWindowBoundaries.mockReturnValue(windowBounds);
        ModalManager.isModalDisplayed.mockReturnValue(false);
        TabManager.getCurrentActiveTabView.mockReturnValue(tabView as unknown as MattermostWebContentsView);
        ThreadManager.getThreads.mockReturnValue([]);
        ThreadManager.getThreadByViewId.mockImplementation((viewId) => ({serverId: 'server-1', path: `/path/${viewId}`, title: `Title ${viewId}`, pinned: false} as Thread));
        ServerManager.getCurrentServerId.mockImplementation(() => currentServerId);
        ServerManager.updateCurrentServer.mockImplementation((serverId) => {
            if (serverId !== currentServerId) {
                currentServerId = serverId;
                ServerManager.emit(SERVER_SWITCHED, serverId);
            }
        });
        ViewManager.getView.mockImplementation((viewId) => views.get(viewId));
        ViewManager.isViewLimitReached.mockReturnValue(false);
        ViewManager.removeView.mockImplementation((viewId) => {
            const view = views.get(viewId);
            if (view) {
                views.delete(viewId);
                ViewManager.emit(VIEW_REMOVED, viewId, view.serverId);
            }
        });
        WebContentsManager.createView.mockImplementation((view) => {
            const webContentsView = createWebContentsView(view.id);
            webContentsViews.set(view.id, webContentsView);
            return webContentsView as unknown as MattermostWebContentsView;
        });
        WebContentsManager.getView.mockImplementation((viewId) => webContentsViews.get(viewId) as unknown as MattermostWebContentsView);
        WebContentsManager.getViewByWebContentsId.mockImplementation((webContentsId) => {
            return [...webContentsViews.values()].find((view) => view.webContents.id === webContentsId) as unknown as MattermostWebContentsView;
        });
        WebContentsManager.getFocusedView.mockImplementation(() => (focusedViewId ? {id: focusedViewId} as MattermostWebContentsView : undefined));
        WebContentsManager.removeView.mockImplementation((viewId) => {
            webContentsViews.delete(viewId);
        });

        tileManager = new TileManager();
        tileManager.init();
    });

    describe('placement', () => {
        it('should leave the whole window to the tab while there is no tile', () => {
            expect(getTabBounds()).toEqual(windowBounds);
        });

        it('should ignore views that are not tiles', () => {
            views.set('view-1', {id: 'view-1', serverId: 'server-1', type: ViewType.WINDOW} as MattermostView);
            ViewManager.emit(VIEW_CREATED, 'view-1');

            expect(WebContentsManager.createView).not.toHaveBeenCalled();
            expect(getTabBounds()).toEqual(windowBounds);
        });

        it('should put the first tile right of the tab, inside the frame the renderer draws', () => {
            const view = createTile('view-1');

            expect(WebContentsManager.createView).toHaveBeenCalledWith(views.get('view-1'), mainWindow);
            expect(browserWindow.contentView.addChildView).toHaveBeenCalledWith(view.getWebContentsView());
            expect(view.setBounds).toHaveBeenCalledWith({x: 804, y: 68, width: 794, height: 770});
            expect(view.focus).toHaveBeenCalled();
            expect(getTabBounds()).toEqual(tabBounds);
            expect(TabManager.applyTabBounds).toHaveBeenCalled();
            expect(getLayout()).toEqual({
                tiles: [{viewId: 'view-1', title: 'Title view-1', pinned: false, focused: true, bounds: tileBounds}],
                gutters: [{path: [], index: 0, direction: 'h', bounds: {x: 798, y: 40, width: 4, height: 800}, start: 2, length: 1596}],
            });
        });

        it('should keep the channel out of its mobile layout when the window has the room', () => {
            const getTabWidth = (width: number) => {
                const bounds = {...windowBounds, width};
                getWindowBoundaries.mockReturnValue(bounds);
                createTile(`view-${width}`);
                const tabWidth = TabManager.setTabBoundsProvider.mock.calls[0][0](bounds)!.width;
                tileManager.close(`view-${width}`);
                return tabWidth;
            };

            expect(getTabWidth(2000)).toBe(1198);
            expect(getTabWidth(1280)).toBe(782);
            expect(getTabWidth(1000)).toBe(677);
        });

        it('should put the next tiles below the most recently focused one', () => {
            createTile('view-1');
            createTile('view-2');
            focusView('view-1');
            createTile('view-3');

            expect(getPanes()).toEqual({
                'view-1': {x: 802, y: 40, width: 798, height: 264},
                'view-3': {x: 802, y: 308, width: 798, height: 264},
                'view-2': {x: 802, y: 576, width: 798, height: 264},
            });
            expect(getLayout().gutters).toContainEqual({path: [1], index: 0, direction: 'v', bounds: {x: 802, y: 304, width: 798, height: 4}, start: 42, length: 528});
        });

        it('should add the view below a displayed modal', () => {
            ModalManager.isModalDisplayed.mockReturnValue(true);

            const view = createTile('view-1');

            expect(browserWindow.contentView.addChildView).toHaveBeenCalledWith(view.getWebContentsView(), 1);
        });

        it('should only set the bounds that changed', () => {
            const view1 = createTile('view-1');
            const view2 = createTile('view-2');
            expect(view1.setBounds).toHaveBeenCalledTimes(2);
            expect(view2.setBounds).toHaveBeenCalledTimes(1);
            const updates = MainWindow.sendToRenderer.mock.calls.length;

            MainWindow.emit(MAIN_WINDOW_RESIZED, windowBounds);

            expect(browserWindow.contentView.addChildView).toHaveBeenCalledTimes(2);
            expect(view1.setBounds).toHaveBeenCalledTimes(2);
            expect(view2.setBounds).toHaveBeenCalledTimes(1);
            expect(MainWindow.sendToRenderer).toHaveBeenCalledTimes(updates);
        });

        it('should only attach the tiles of the current server', () => {
            const view1 = createTile('view-1');
            const view2 = createTile('view-2', 'server-2');
            expect(browserWindow.contentView.addChildView).toHaveBeenCalledTimes(1);
            expect(view2.focus).not.toHaveBeenCalled();

            currentServerId = 'server-2';
            ServerManager.emit(SERVER_SWITCHED, 'server-2');

            expect(view1.nativeView.visible).toBe(false);
            expect(browserWindow.contentView.removeChildView).not.toHaveBeenCalled();
            expect(browserWindow.contentView.addChildView).toHaveBeenCalledWith(view2.getWebContentsView());
            expect(Object.keys(getPanes())).toEqual(['view-2']);
        });

        it('should switch to the server of a view that becomes a tile or is shown', () => {
            const view1 = createTile('view-1');
            const view2 = createWebContentsView('view-2');
            webContentsViews.set('view-2', view2);
            views.set('view-2', {id: 'view-2', serverId: 'server-2', type: ViewType.TILE} as MattermostView);

            ViewManager.emit(VIEW_TYPE_ADDED, 'view-2', ViewType.TILE);

            expect(currentServerId).toBe('server-2');
            expect(Object.keys(getPanes())).toEqual(['view-2']);
            expect(view2.focus).toHaveBeenCalled();

            tileManager.show('view-1');

            expect(currentServerId).toBe('server-1');
            expect(Object.keys(getPanes())).toEqual(['view-1']);
            expect(view1.focus).toHaveBeenCalledTimes(2);
        });

        it('should give a view that has loaded its bounds back', () => {
            const view = createTile('view-1');

            view.emit(LOAD_SUCCESS, 'view-1', 'http://url');

            expect(view.setBounds).toHaveBeenCalledTimes(2);
            expect(view.setBounds).toHaveBeenLastCalledWith({x: 804, y: 68, width: 794, height: 770});

            tileManager.minimize('view-1');
            view.emit(LOAD_SUCCESS, 'view-1', 'http://url');

            expect(view.setBounds).toHaveBeenCalledTimes(2);
        });

        it('should take over a view that becomes a tile, and let go of one that no longer is', () => {
            const view = createWebContentsView('view-1');
            webContentsViews.set('view-1', view);
            views.set('view-1', {id: 'view-1', serverId: 'server-1', type: ViewType.TILE} as MattermostView);

            ViewManager.emit(VIEW_TYPE_ADDED, 'view-1', ViewType.TILE);

            expect(view.updateParentWindow).toHaveBeenCalledWith(browserWindow);
            expect(browserWindow.contentView.addChildView).toHaveBeenCalledWith(view.getWebContentsView());
            view.emit(UPDATE_TARGET_URL, 'http://link');
            expect(mainWindow.showURLView).toHaveBeenCalledWith('http://link');

            ViewManager.emit(VIEW_TYPE_REMOVED, 'view-1', ViewType.TILE);

            expect(browserWindow.contentView.removeChildView).toHaveBeenCalledWith(view.getWebContentsView());
            expect(WebContentsManager.removeView).not.toHaveBeenCalled();
            expect(getTabBounds()).toEqual(windowBounds);
            expect(getLayout()).toEqual({tiles: [], gutters: []});
            expect(view.eventNames()).toEqual([]);
            expect(view.webContents.eventNames()).toEqual([]);
        });

        it('should compact the header of the thread page while it is a tile, after every load of the page', async () => {
            const view = createTile('view-1');
            expect(view.webContents.insertCSS).toHaveBeenCalledWith(expect.stringContaining('.ThreadPane___header'));

            view.webContents.emit('dom-ready');
            expect(view.webContents.insertCSS).toHaveBeenCalledTimes(2);

            ViewManager.emit(VIEW_TYPE_REMOVED, 'view-1', ViewType.TILE);
            await Promise.resolve();
            await Promise.resolve();
            expect(view.webContents.removeInsertedCSS).toHaveBeenCalledWith('css-view-1');
        });

        it('should leave the frame of a view that failed to load empty until it is reloaded', () => {
            const view = createTile('view-1');

            view.emit(LOAD_FAILED, 'view-1', 'error', 'http://url');
            view.isErrored.mockReturnValue(true);
            MainWindow.emit(MAIN_WINDOW_RESIZED, windowBounds);

            expect(view.nativeView.visible).toBe(false);
            expect(Object.keys(getPanes())).toEqual(['view-1']);

            view.isErrored.mockReturnValue(false);
            view.emit(RELOAD_VIEW, 'view-1');

            expect(view.nativeView.visible).toBe(true);
            expect(browserWindow.contentView.addChildView).toHaveBeenCalledTimes(1);
        });

        it('should keep the frame of a pane too small for its view, without the view', () => {
            const view = createTile('view-1');
            getWindowBoundaries.mockReturnValue({x: 0, y: 40, width: 1600, height: 25});
            MainWindow.emit(MAIN_WINDOW_RESIZED, windowBounds);

            expect(view.nativeView.visible).toBe(false);
            expect(Object.keys(getPanes())).toEqual(['view-1']);
            expect(view.setBounds.mock.calls.every(([bounds]) => bounds.width > 0 && bounds.height > 0)).toBe(true);

            getWindowBoundaries.mockReturnValue(windowBounds);
            MainWindow.emit(MAIN_WINDOW_RESIZED, windowBounds);
            expect(view.nativeView.visible).toBe(true);
        });

        it('should attach a view again when a retry in the background loads it', () => {
            const view = createTile('view-1');
            view.emit(LOAD_FAILED, 'view-1', 'error', 'http://url');
            view.isErrored.mockReturnValue(true);
            MainWindow.emit(MAIN_WINDOW_RESIZED, windowBounds);
            expect(view.nativeView.visible).toBe(false);

            view.isErrored.mockReturnValue(false);
            view.emit(LOAD_SUCCESS, 'view-1', 'http://url');

            expect(view.nativeView.visible).toBe(true);
            expect(view.setBounds).toHaveBeenLastCalledWith({x: tileBounds.x + 2, y: tileBounds.y + 28, width: tileBounds.width - 4, height: tileBounds.height - 30});
        });
    });

    describe('renderer state', () => {
        it('should send the title, pin and focus of the tiles when they change', () => {
            const view = createTile('view-1');
            ThreadManager.getThreadByViewId.mockReturnValue({title: 'Root post', pinned: true} as Thread);

            ThreadManager.emit(THREADS_UPDATED, 'server-1');

            expect(getLayout().tiles[0]).toMatchObject({title: 'Root post', pinned: true, focused: true});

            focusedViewId = undefined;
            view.webContents.emit('blur');

            expect(getLayout().tiles[0].focused).toBe(false);
        });

        it('should send the thread count of the current server', () => {
            ThreadManager.getThreads.mockReturnValue([{}, {}] as Thread[]);

            ThreadManager.emit(THREADS_UPDATED, 'server-2');
            expect(MainWindow.sendToRenderer).not.toHaveBeenCalled();

            ThreadManager.emit(THREADS_UPDATED, 'server-1');
            expect(MainWindow.sendToRenderer).toHaveBeenCalledWith(THREADS_UPDATED, 2);

            ServerManager.emit(SERVER_SWITCHED, 'server-1');
            expect(MainWindow.sendToRenderer).toHaveBeenCalledTimes(3);
            expect(ThreadManager.getThreads).toHaveBeenCalledWith('server-1');
        });

        it('should send everything again when the main window renderer asks for it', () => {
            createTile('view-1');
            const layout = getLayout();
            MainWindow.sendToRenderer.mockClear();

            ipcMain.emit(REQUEST_THREADS);

            expect(MainWindow.sendToRenderer).toHaveBeenCalledWith(THREADS_UPDATED, 0);
            expect(MainWindow.sendToRenderer).toHaveBeenCalledWith(TILES_UPDATED, layout);
        });
    });

    describe('focus', () => {
        it('should focus the neighbor of the focused pane', () => {
            const view1 = createTile('view-1');
            const view2 = createTile('view-2');
            view1.focus.mockClear();

            tileManager.focus('up');
            expect(view1.focus).toHaveBeenCalled();

            focusView('view-1');
            tileManager.focus('left');
            expect(tabView.focus).toHaveBeenCalled();

            focusedViewId = 'tab-0';
            view2.focus.mockClear();
            tileManager.focus('left');
            tileManager.focus('right');
            expect(view1.focus).toHaveBeenCalledTimes(2);
            expect(view2.focus).not.toHaveBeenCalled();
        });

        it('should skip the hidden channel', () => {
            const view1 = createTile('view-1');
            createTile('view-2');
            tileManager.move('left');
            tileManager.move('left');
            tileManager.toggleChannel();
            view1.focus.mockClear();

            tileManager.focus('right');

            expect(tabView.focus).not.toHaveBeenCalled();
            expect(view1.focus).toHaveBeenCalled();
        });

        it('should give the focus to a tile when the hidden tab is asked to take it', () => {
            const view = createTile('view-1');
            TabManager.emit(TAB_FOCUSED);
            tileManager.toggleChannel();
            focusedViewId = undefined;
            view.focus.mockClear();

            expect(focusInPlaceOfTab()).toBe(true);
            expect(view.focus).toHaveBeenCalledTimes(1);
            expect(tabView.focus).not.toHaveBeenCalled();
        });

        it('should give the focus back to the tile used last when the window asks for the tab, until the channel is used', () => {
            createTile('view-1');
            const view2 = createTile('view-2');

            // A dropdown or another app took the focus from the tile
            focusedViewId = undefined;
            view2.focus.mockClear();
            expect(focusInPlaceOfTab()).toBe(true);
            expect(view2.focus).toHaveBeenCalledTimes(1);

            TabManager.emit(TAB_FOCUSED);
            expect(focusInPlaceOfTab()).toBe(false);

            focusView('view-2');
            expect(focusInPlaceOfTab()).toBe(true);
        });

        it('should leave the focus to the tab without tiles', () => {
            expect(focusInPlaceOfTab()).toBe(false);
        });

        it('should give the focus to a tile when switching to a server whose tab is hidden', () => {
            const view1 = createTile('view-1');
            tileManager.toggleChannel();
            createTile('view-2', 'server-2');
            currentServerId = 'server-2';
            ServerManager.emit(SERVER_SWITCHED, 'server-2');
            view1.focus.mockClear();

            // The tile of the other server still has the focus when the server is switched
            currentServerId = 'server-1';
            ServerManager.emit(SERVER_SWITCHED, 'server-1');
            expect(view1.focus).toHaveBeenCalledTimes(1);

            ModalManager.isModalDisplayed.mockReturnValue(true);
            ServerManager.emit(SERVER_SWITCHED, 'server-1');
            expect(view1.focus).toHaveBeenCalledTimes(1);
        });

        it('should not apply the commands issued from a thread in its own window to a pane', () => {
            createTile('view-1');
            tileManager.toggleChannel();
            views.set('view-2', {id: 'view-2', serverId: 'server-1', type: ViewType.WINDOW} as MattermostView);
            focusedViewId = 'view-2';
            const layout = getLayout();

            tileManager.close();
            tileManager.minimize();
            tileManager.toggleZoom();
            tileManager.toggleSplit();

            expect(ViewManager.removeView).not.toHaveBeenCalled();
            expect(tileManager.isMinimized('view-1')).toBe(false);
            expect(getLayout()).toBe(layout);
        });

        it('should return the focused view when it is a thread', () => {
            ThreadManager.getThreadByViewId.mockImplementation((viewId) => (viewId === 'view-1' ? {} as Thread : undefined));

            expect(tileManager.getFocusedThreadViewId()).toBeUndefined();

            focusedViewId = 'view-1';
            expect(tileManager.getFocusedThreadViewId()).toBe('view-1');

            focusedViewId = 'view-2';
            expect(tileManager.getFocusedThreadViewId()).toBeUndefined();
        });
    });

    describe('layout commands', () => {
        it('should move the focused pane', () => {
            createTile('view-1');

            tileManager.move('left');

            expect(getPanes()).toEqual({'view-1': {x: 0, y: 40, width: 798, height: 800}});
            expect(getTabBounds()).toEqual({x: 802, y: 40, width: 798, height: 800});
        });

        it('should toggle the orientation of the split of the focused pane', () => {
            createTile('view-1');

            tileManager.toggleSplit();

            expect(getTabBounds()).toEqual({x: 0, y: 40, width: 1600, height: 398});
            expect(getPanes()).toEqual({'view-1': {x: 0, y: 442, width: 1600, height: 398}});
        });

        it('should resize the focused pane in steps, down to the minimum size', () => {
            createTile('view-1');

            tileManager.resize('left');
            tileManager.resize('left');
            expect(getPanes()['view-1'].width).toBe(638);

            tileManager.resize('right');
            expect(getPanes()['view-1'].width).toBe(718);

            for (let i = 0; i < 10; i++) {
                tileManager.resize('left');
            }
            expect(getPanes()['view-1'].width).toBe(319);
        });

        it('should not resize a channel into its mobile layout, unless it is in it already', () => {
            createTile('view-1');

            tileManager.resize('right');
            expect(getTabBounds()!.width).toBe(782);

            ipcMain.emit(RESIZE_TILE_SPLIT, {}, [], 0, 0.75);
            ipcMain.emit(RESIZE_TILE_SPLIT, {}, [], 0, 0);
            expect(getTabBounds()!.width).toBe(782);

            getWindowBoundaries.mockReturnValue({...windowBounds, width: 1000});
            MainWindow.emit(MAIN_WINDOW_RESIZED);
            expect(getPanes()['view-1'].width).toBe(508);

            tileManager.resize('right');
            expect(getPanes()['view-1'].width).toBe(558);
        });

        it('should resize along the other axis', () => {
            createTile('view-1');
            createTile('view-2');

            tileManager.resize('down');
            expect(getPanes()['view-2'].height).toBe(438);

            tileManager.resize('up');
            tileManager.resize('up');
            expect(getPanes()['view-2'].height).toBe(358);
        });

        it('should move the boundary a gutter is dragged to, within the minimum sizes', () => {
            createTile('view-1');

            ipcMain.emit(RESIZE_TILE_SPLIT, {}, [], 0, 0.75);
            expect(getTabBounds()!.width).toBe(1197);

            ipcMain.emit(RESIZE_TILE_SPLIT, {}, [], 0, 1.5);
            expect(getPanes()['view-1'].width).toBe(319);
        });

        it('should ignore a gutter that does not exist or arguments that are not valid', () => {
            createTile('view-1');
            const layout = getLayout();

            ipcMain.emit(RESIZE_TILE_SPLIT, {}, [0], 0, 0.75);
            ipcMain.emit(RESIZE_TILE_SPLIT, {}, [], 1, 0.75);
            ipcMain.emit(RESIZE_TILE_SPLIT, {}, [], 0, NaN);
            ipcMain.emit(RESIZE_TILE_SPLIT, {}, 'path', 0, 0.75);

            expect(getLayout()).toBe(layout);
        });

        it('should zoom the focused tile and back', () => {
            const view1 = createTile('view-1');
            const view2 = createTile('view-2');

            tileManager.toggleZoom();

            expect(getTabBounds()).toBeUndefined();
            expect(getPanes()).toEqual({'view-2': windowBounds});
            expect(getLayout().gutters).toEqual([]);
            expect(view1.nativeView.visible).toBe(false);
            expect(view2.setBounds).toHaveBeenLastCalledWith({x: 2, y: 68, width: 1596, height: 770});

            tileManager.move('left');
            expect(getPanes()).toEqual({'view-2': windowBounds});

            tileManager.toggleZoom();

            expect(getTabBounds()).toEqual(tabBounds);
            expect(Object.keys(getPanes())).toEqual(['view-1', 'view-2']);
            expect(view1.nativeView.visible).toBe(true);

            // Shown again, not attached again: Electron can lose track of a view that is detached and attached again
            expect(browserWindow.contentView.removeChildView).not.toHaveBeenCalled();
            expect(browserWindow.contentView.addChildView).toHaveBeenCalledTimes(2);
        });

        it('should zoom the tab, hiding the tiles', () => {
            const view = createTile('view-1');
            focusedViewId = 'tab-0';

            tileManager.toggleZoom();

            expect(getTabBounds()).toEqual(windowBounds);
            expect(getLayout()).toEqual({tiles: [], gutters: []});
            expect(view.nativeView.visible).toBe(false);
        });

        it('should leave the zoom when the zoomed tile goes away or another one is shown', () => {
            createTile('view-1');
            createTile('view-2');
            tileManager.toggleZoom();

            tileManager.minimize('view-2');
            expect(getTabBounds()).toEqual(tabBounds);

            focusView('view-1');
            tileManager.toggleZoom();
            tileManager.show('view-2');
            expect(getTabBounds()).toEqual(tabBounds);
            expect(Object.keys(getPanes())).toEqual(['view-1', 'view-2']);
        });

        it('should hide the channel while there are tiles, and hand the focus to a tile', () => {
            const view = createTile('view-1');
            focusedViewId = 'tab-0';
            view.focus.mockClear();

            tileManager.toggleChannel();

            expect(getTabBounds()).toBeUndefined();
            expect(getPanes()).toEqual({'view-1': windowBounds});
            expect(view.focus).toHaveBeenCalled();

            tileManager.close('view-1');

            expect(getTabBounds()).toEqual(windowBounds);
        });

        it('should bring the channel back when a tab is asked for, on the server of that tab', () => {
            createTile('view-1');
            createTile('view-2', 'server-2');
            tileManager.toggleChannel();

            TabManager.emit(TAB_SWITCH_REQUESTED, 'server-2');
            expect(getTabBounds()).toBeUndefined();

            TabManager.emit(TAB_SWITCH_REQUESTED, 'server-1');
            expect(getTabBounds()).toEqual(tabBounds);
        });

        it('should bring the channel back when asked to show it', () => {
            createTile('view-1');
            tileManager.showChannel();
            expect(TabManager.applyTabBounds).toHaveBeenCalledTimes(1);

            tileManager.toggleChannel();
            tileManager.toggleZoom();
            tileManager.showChannel();

            expect(getTabBounds()).toEqual(tabBounds);
            expect(getPanes()).toEqual({'view-1': tileBounds});
        });

        it('should do nothing without tiles', () => {
            tileManager.toggleZoom();
            tileManager.toggleChannel();
            tileManager.move('left');
            tileManager.resize('left');
            tileManager.toggleSplit();
            tileManager.focus('left');
            tileManager.minimize();
            tileManager.close();
            tileManager.restoreLast();

            expect(getTabBounds()).toEqual(windowBounds);
            expect(TabManager.applyTabBounds).not.toHaveBeenCalled();
            expect(ViewManager.removeView).not.toHaveBeenCalled();
        });
    });

    describe('minimize', () => {
        it('should give a hidden tile its view back, visible, when it leaves the main window', () => {
            const view = createTile('view-1');
            tileManager.minimize('view-1');
            expect(view.nativeView.visible).toBe(false);

            ViewManager.emit(VIEW_TYPE_REMOVED, 'view-1', ViewType.TILE);

            expect(browserWindow.contentView.removeChildView).toHaveBeenCalledWith(view.getWebContentsView());
            expect(view.nativeView.visible).toBe(true);
        });

        it('should hide the focused tile but keep its view, and focus the previous pane', () => {
            const view1 = createTile('view-1');
            const view2 = createTile('view-2');
            view1.focus.mockClear();
            const onTilesUpdated = jest.fn();
            tileManager.on(TILES_UPDATED, onTilesUpdated);

            tileManager.minimize();

            expect(tileManager.isMinimized('view-2')).toBe(true);
            expect(tileManager.isMinimized('view-1')).toBe(false);
            expect(onTilesUpdated).toHaveBeenCalledTimes(1);
            expect(view2.nativeView.visible).toBe(false);
            expect(browserWindow.contentView.removeChildView).not.toHaveBeenCalled();
            expect(ViewManager.removeView).not.toHaveBeenCalled();
            expect(getPanes()).toEqual({'view-1': tileBounds});
            expect(view1.focus).toHaveBeenCalled();

            focusView('view-1');
            tileManager.minimize();

            expect(getTabBounds()).toEqual(windowBounds);
            expect(tabView.focus).toHaveBeenCalled();
        });

        it('should restore the most recently focused minimized tile of the current server', () => {
            createTile('view-1');
            createTile('view-2');
            createTile('view-3', 'server-2');
            tileManager.minimize('view-3');
            tileManager.minimize('view-2');
            tileManager.minimize('view-1');
            const view2 = webContentsViews.get('view-2')!;
            view2.focus.mockClear();
            const onTilesUpdated = jest.fn();
            tileManager.on(TILES_UPDATED, onTilesUpdated);

            tileManager.restoreLast();

            expect(tileManager.isMinimized('view-2')).toBe(false);
            expect(onTilesUpdated).toHaveBeenCalledTimes(1);
            expect(getPanes()).toEqual({'view-2': tileBounds});
            expect(view2.focus).toHaveBeenCalled();

            tileManager.restoreLast();
            tileManager.restoreLast();

            expect(Object.keys(getPanes())).toEqual(['view-2', 'view-1']);
            expect(tileManager.isMinimized('view-3')).toBe(true);
        });

        it('should not report other views as minimized', () => {
            views.set('view-1', {id: 'view-1', serverId: 'server-1', type: ViewType.WINDOW} as MattermostView);

            expect(tileManager.isMinimized('view-1')).toBe(false);
            expect(tileManager.isMinimized('unknown')).toBe(false);
        });

        it('should make room by destroying the least recently focused minimized tile', () => {
            createTile('view-1');
            createTile('view-2');
            createTile('view-3');
            expect(tileManager.makeRoom()).toBe(true);
            expect(ViewManager.removeView).not.toHaveBeenCalled();

            ViewManager.isViewLimitReached.mockImplementation(() => views.size >= 3);
            expect(tileManager.canMakeRoom()).toBe(false);
            expect(tileManager.makeRoom()).toBe(false);
            expect(ViewManager.removeView).not.toHaveBeenCalled();

            tileManager.minimize('view-2');
            tileManager.minimize('view-1');
            expect(tileManager.canMakeRoom()).toBe(true);
            expect(ViewManager.removeView).not.toHaveBeenCalled();

            expect(tileManager.makeRoom()).toBe(true);
            expect(ViewManager.removeView).toHaveBeenCalledTimes(1);
            expect(ViewManager.removeView).toHaveBeenCalledWith('view-1');
        });
    });

    describe('close', () => {
        it('should tell the parent view and remove the view', () => {
            const parentView = createWebContentsView('view-0');
            webContentsViews.set('view-0', parentView);
            const view = createTile('view-1', 'server-1', 'view-0');

            tileManager.close();

            expect(parentView.sendToRenderer).toHaveBeenCalledWith(POPOUT_CLOSED, 'view-1');
            expect(ViewManager.removeView).toHaveBeenCalledWith('view-1');
            expect(WebContentsManager.removeView).toHaveBeenCalledWith('view-1');
            expect(getTabBounds()).toEqual(windowBounds);
            expect(getLayout()).toEqual({tiles: [], gutters: []});
            expect(tabView.focus).toHaveBeenCalled();
            expect(view.eventNames()).toEqual([]);
            expect(view.webContents.eventNames()).toEqual([]);
        });

        it('should close the tile that asks for it', () => {
            const view = createTile('view-1');

            ipcMain.emit(WINDOW_CLOSE, {sender: {id: 999}});
            expect(ViewManager.removeView).not.toHaveBeenCalled();

            ipcMain.emit(WINDOW_CLOSE, {sender: view.webContents});
            expect(ViewManager.removeView).toHaveBeenCalledWith('view-1');
        });

        it('should not close views that are not tiles', () => {
            views.set('view-1', {id: 'view-1', serverId: 'server-1', type: ViewType.WINDOW} as MattermostView);

            tileManager.close('view-1');

            expect(ViewManager.removeView).not.toHaveBeenCalled();
        });

        it('should not take the focus from another pane', () => {
            createTile('view-1');
            focusedViewId = 'tab-0';

            tileManager.close('view-1');

            expect(tabView.focus).not.toHaveBeenCalled();
        });

        it('should remove the tiles of a server that is logged out, minimized ones included', () => {
            createTile('view-1');
            createTile('view-2');
            createTile('view-3', 'server-2');
            tileManager.minimize('view-2');

            ServerManager.emit(SERVER_LOGGED_IN_CHANGED, 'server-1', true);
            expect(ViewManager.removeView).not.toHaveBeenCalled();

            ServerManager.emit(SERVER_LOGGED_IN_CHANGED, 'server-1', false);

            expect(ViewManager.removeView).toHaveBeenCalledTimes(2);
            expect(views.has('view-3')).toBe(true);
            expect(getTabBounds()).toEqual(windowBounds);
        });
    });

    describe('toggleWindow', () => {
        it('should move a thread between a tile and a window', () => {
            createTile('view-1');
            views.set('view-2', {id: 'view-2', serverId: 'server-1', type: ViewType.WINDOW} as MattermostView);

            tileManager.toggleWindow();
            expect(ViewManager.updateViewType).toHaveBeenCalledWith('view-1', ViewType.WINDOW);

            tileManager.toggleWindow('view-2');
            expect(ViewManager.updateViewType).toHaveBeenCalledWith('view-2', ViewType.TILE);
        });

        it('should ignore views that are not threads', () => {
            views.set('view-2', {id: 'view-2', serverId: 'server-1', type: ViewType.WINDOW} as MattermostView);
            ThreadManager.getThreadByViewId.mockReturnValue(undefined);

            tileManager.toggleWindow('view-2');
            tileManager.toggleWindow();

            expect(ViewManager.updateViewType).not.toHaveBeenCalled();
        });
    });

    describe('tile actions', () => {
        it('should run the actions of the tile headers', () => {
            const view = createTile('view-1');
            focusedViewId = undefined;
            view.focus.mockClear();

            ipcMain.emit(TILE_ACTION, {}, 'view-1', 'focus');
            expect(view.focus).toHaveBeenCalled();

            view.focus.mockClear();
            ipcMain.emit(TILE_ACTION, {}, 'view-1', 'pin');
            expect(ThreadManager.togglePin).toHaveBeenCalledWith('server-1', '/path/view-1');
            expect(view.focus).toHaveBeenCalled();

            ipcMain.emit(TILE_ACTION, {}, 'view-1', 'window');
            expect(ViewManager.updateViewType).toHaveBeenCalledWith('view-1', ViewType.WINDOW);

            ipcMain.emit(TILE_ACTION, {}, 'view-1', 'minimize');
            expect(tileManager.isMinimized('view-1')).toBe(true);

            ipcMain.emit(TILE_ACTION, {}, 'view-1', 'close');
            expect(ViewManager.removeView).toHaveBeenCalledWith('view-1');
        });

        it('should ignore actions that are not valid', () => {
            createTile('view-1');

            ipcMain.emit(TILE_ACTION, {}, 'view-1', 'destroy');
            ipcMain.emit(TILE_ACTION, {}, 1, 'close');

            expect(ViewManager.removeView).not.toHaveBeenCalled();
        });
    });
});
