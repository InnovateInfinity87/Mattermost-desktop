// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {IpcMainEvent} from 'electron';
import {ipcMain} from 'electron';
import {EventEmitter} from 'events';
import Joi from 'joi';

import MainWindow from 'app/mainWindow/mainWindow';
import ModalManager from 'app/mainWindow/modals/modalManager';
import TabManager from 'app/tabs/tabManager';
import ThreadManager from 'app/threads/threadManager';
import type {MattermostWebContentsView} from 'app/views/MattermostWebContentsView';
import WebContentsManager from 'app/views/webContentsManager';
import type BaseWindow from 'app/windows/baseWindow';
import {
    LOAD_FAILED,
    LOAD_SUCCESS,
    MAIN_WINDOW_RESIZED,
    POPOUT_CLOSED,
    RELOAD_VIEW,
    REQUEST_THREADS,
    RESIZE_TILE_SPLIT,
    SERVER_LOGGED_IN_CHANGED,
    SERVER_SWITCHED,
    SERVER_URL_CHANGED,
    TAB_FOCUSED,
    TAB_SWITCH_REQUESTED,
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
import {Logger} from 'common/log';
import ServerManager from 'common/servers/serverManager';
import type {Direction, LayoutNode, MinSize, Split} from 'common/tiling/layout';
import {TAB_LEAF, insert, leaves, move, neighbor, nodeAt, rects, remove, resize, setSplit, toggleSplit} from 'common/tiling/layout';
import {DEFAULT_RHS_WINDOW_WIDTH, TILE_BORDER_WIDTH, TILE_HEADER_HEIGHT} from 'common/utils/constants';
import {ipcValidate} from 'common/Validator';
import type {MattermostView} from 'common/views/MattermostView';
import {ViewType} from 'common/views/MattermostView';
import ViewManager from 'common/views/viewManager';
import {getWindowBoundaries} from 'main/utils';

import type {TileAction, TileLayout} from 'types/threads';

type Tiles = {
    root: LayoutNode;

    // The only pane on screen, if any: a tile or TAB_LEAF
    zoomed?: string;
    channelHidden?: boolean;
};

const TILE_GAP = 4;
const TILE_MIN_WIDTH = 320;
const TILE_MIN_HEIGHT = 160;

// The web app shows a channel that is not wider than this in its mobile layout
const MOBILE_WIDTH = 768;

// What a resize leaves to a channel that is wider: the margin makes up for the gaps, which the sizes of a layout ignore
const CHANNEL_MIN_WIDTH = MOBILE_WIDTH + (4 * TILE_GAP);
const RESIZE_STEP = 0.05;

// The header of the web app's thread page, compacted below the frame of a tile. Its pop out button is hidden:
// it asks for the thread that the tile already shows, and the frame has its own button for a window.
const THREAD_HEADER = '#thread-pane-container > .ThreadPane___header';
const THREAD_HEADER_CSS = `
#thread-pane-container {grid-template-rows: 28px 1fr !important;}
${THREAD_HEADER} {height: 28px !important; padding: 2px 8px !important;}
${THREAD_HEADER} h3, ${THREAD_HEADER} h3 .separated {font-size: 13px !important; line-height: 24px !important;}
${THREAD_HEADER} .Button {padding: 2px 6px !important;}
${THREAD_HEADER} .btn-icon {width: 24px !important; height: 24px !important; min-width: 24px !important;}
${THREAD_HEADER} .btn-icon i {font-size: 16px !important;}
${THREAD_HEADER} .PopoutButton {display: none !important;}
`;

const log = new Logger('TileManager');

const isSameRectangle = (a: Electron.Rectangle, b: Electron.Rectangle) => {
    return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
};

export class TileManager extends EventEmitter {
    // The layouts that have tiles, by server id
    private layouts: Map<string, Tiles>;

    // Every tile, minimized ones included, with the function that unwires its view
    private tileListeners: Map<string, () => void>;

    // Every tile, the most recently focused last
    private recent: string[];

    // Whether the channel was focused after the last tile, so that it keeps the focus when the window gets it back
    private channelFocusedLast: boolean;

    // The views of the tiles attached to the main window. A view is attached once and then hidden and shown,
    // as Electron can lose track of a view that is detached and attached again, and crash reordering it.
    private attached: Set<string>;

    // The tiles on screen, with the bounds of their views
    private shown: Map<string, Electron.Rectangle>;
    private sentLayout?: string;

    constructor() {
        super();

        this.layouts = new Map();
        this.tileListeners = new Map();
        this.recent = [];
        this.channelFocusedLast = false;
        this.attached = new Set();
        this.shown = new Map();

        MainWindow.on(MAIN_WINDOW_RESIZED, this.applyTiles);

        ipcMain.on(WINDOW_CLOSE, this.handleWindowClose);
        ipcMain.on(REQUEST_THREADS, this.handleRequestThreads);
        ipcMain.on(TILE_ACTION, ipcValidate(
            this.handleTileAction,
            [Joi.string().required(), Joi.string().valid('focus', 'pin', 'minimize', 'window', 'close').required()],
        ));
        ipcMain.on(RESIZE_TILE_SPLIT, ipcValidate(
            this.handleResizeTileSplit,
            [Joi.array().items(Joi.number().integer().min(0)).required(), Joi.number().integer().min(0).required(), Joi.number().required()],
        ));

        ViewManager.on(VIEW_CREATED, this.handleViewCreated);
        ViewManager.on(VIEW_REMOVED, this.handleViewRemoved);
        ViewManager.on(VIEW_TYPE_REMOVED, this.handleViewTypeRemoved);
        ViewManager.on(VIEW_TYPE_ADDED, this.handleViewTypeAdded);

        ThreadManager.on(THREADS_UPDATED, this.handleThreadsUpdated);

        ServerManager.on(SERVER_SWITCHED, this.handleServerSwitched);
        ServerManager.on(SERVER_URL_CHANGED, this.sendThreadCount);
        ServerManager.on(SERVER_LOGGED_IN_CHANGED, this.handleServerLoggedInChanged);
    }

    // Not in the constructor: TabManager imports its way to this module, which is evaluated first
    init = () => {
        TabManager.setTabBoundsProvider((windowBounds) => this.computeRectangles(this.getTiles(), windowBounds).panes.get(TAB_LEAF));
        TabManager.setTabFocusProvider(this.focusPane);
        TabManager.on(TAB_FOCUSED, this.handleTabFocused);
        TabManager.on(TAB_SWITCH_REQUESTED, this.showChannel);
    };

    show = (viewId: string) => {
        const view = ViewManager.getView(viewId);
        if (!view || !this.tileListeners.has(viewId)) {
            return;
        }

        ServerManager.updateCurrentServer(view.serverId);
        const tiles = this.getTiles(view.serverId);
        if (!leaves(tiles.root).includes(viewId)) {
            this.place(view);
            this.emit(TILES_UPDATED);
        } else if (tiles.zoomed !== viewId) {
            delete tiles.zoomed;
        }
        this.apply();
        this.focusLeaf(viewId);
    };

    isMinimized = (viewId: string) => {
        const view = ViewManager.getView(viewId);
        return Boolean(view && this.tileListeners.has(viewId) && !leaves(this.getTiles(view.serverId).root).includes(viewId));
    };

    minimize = (viewId = this.getTarget()) => {
        const view = ViewManager.getView(viewId);
        if (!view || !leaves(this.getTiles(view.serverId).root).includes(viewId)) {
            return;
        }

        log.debug('minimize', {viewId});

        this.unplace(viewId, view.serverId);
        this.refocus(viewId);
        this.emit(TILES_UPDATED);
    };

    restoreLast = () => {
        const serverId = ServerManager.getCurrentServerId();
        const viewId = this.recent.findLast((id) => this.isMinimized(id) && ViewManager.getView(id)?.serverId === serverId);
        if (viewId) {
            this.show(viewId);
        }
    };

    focus = (direction: Direction) => {
        const tiles = this.getTiles();
        if (tiles.zoomed) {
            return;
        }

        let leaf = neighbor(tiles.root, this.getTarget(), direction);
        if (leaf === TAB_LEAF && tiles.channelHidden) {
            leaf = neighbor(tiles.root, TAB_LEAF, direction);
        }
        if (leaf) {
            this.focusLeaf(leaf);
        }
    };

    move = (direction: Direction) => {
        this.change((root) => move(root, this.getTarget(), direction));
    };

    /**
     * Moves the right or bottom edge of the focused pane: 'left' makes it narrower, 'right' wider,
     * 'up' shorter and 'down' taller. A pane without a neighbor on that side moves its other edge instead.
     */
    resize = (direction: Direction) => {
        this.change((root) => {
            const horizontal = direction === 'left' || direction === 'right';
            const delta = direction === 'right' || direction === 'down' ? RESIZE_STEP : -RESIZE_STEP;
            const minSize = this.getMinSize(horizontal ? 'h' : 'v');
            const resized = resize(root, this.getTarget(), horizontal ? 'right' : 'down', delta, minSize);
            return resized === root ? resize(root, this.getTarget(), horizontal ? 'left' : 'up', delta, minSize) : resized;
        });
    };

    toggleSplit = () => {
        this.change((root) => toggleSplit(root, this.getTarget()));
    };

    toggleZoom = () => {
        const tiles = this.getCurrentLayout();
        const target = this.getTarget();
        if (!tiles || !leaves(tiles.root).includes(target)) {
            return;
        }

        tiles.zoomed = tiles.zoomed ? undefined : target;
        this.apply();
        this.focusTarget();
    };

    toggleChannel = () => {
        const tiles = this.getCurrentLayout();
        if (!tiles) {
            return;
        }

        tiles.channelHidden = !tiles.channelHidden;
        this.apply();
        this.focusTarget();
    };

    /**
     * Brings the channel back on screen when it is hidden or another pane is zoomed
     */
    showChannel = (serverId = ServerManager.getCurrentServerId()) => {
        const tiles = serverId ? this.layouts.get(serverId) : undefined;
        if (tiles && this.isTabHidden(tiles)) {
            delete tiles.zoomed;
            delete tiles.channelHidden;
            this.apply();
        }
    };

    toggleWindow = (viewId = this.getFocusedThreadViewId()) => {
        const view = viewId && ViewManager.getView(viewId);
        if (!view || !ThreadManager.getThreadByViewId(view.id)) {
            return;
        }
        ViewManager.updateViewType(view.id, view.type === ViewType.TILE ? ViewType.WINDOW : ViewType.TILE);
    };

    close = (viewId = this.getTarget()) => {
        const view = ViewManager.getView(viewId);
        if (!view || !this.tileListeners.has(viewId)) {
            return;
        }

        if (view.parentViewId) {
            WebContentsManager.getView(view.parentViewId)?.sendToRenderer(POPOUT_CLOSED, viewId);
        }
        ViewManager.removeView(viewId);
        this.refocus(viewId);
    };

    getFocusedThreadViewId = () => {
        const viewId = WebContentsManager.getFocusedView()?.id;
        return viewId && ThreadManager.getThreadByViewId(viewId) ? viewId : undefined;
    };

    /**
     * Whether a view can be created, possibly after makeRoom()
     */
    canMakeRoom = () => {
        return !ViewManager.isViewLimitReached() || this.recent.some(this.isMinimized);
    };

    /**
     * At the view limit, destroys the least recently focused minimized tile.
     * Returns whether a view can now be created.
     */
    makeRoom = () => {
        if (ViewManager.isViewLimitReached()) {
            const viewId = this.recent.find(this.isMinimized);
            if (viewId) {
                log.debug('makeRoom', {viewId});
                this.close(viewId);
            }
        }
        return !ViewManager.isViewLimitReached();
    };

    private getTiles = (serverId = ServerManager.getCurrentServerId()): Tiles => {
        return (serverId && this.layouts.get(serverId)) || {root: TAB_LEAF};
    };

    private getCurrentLayout = () => {
        const serverId = ServerManager.getCurrentServerId();
        return serverId ? this.layouts.get(serverId) : undefined;
    };

    private isTabHidden = (tiles: Tiles) => {
        return tiles.zoomed ? tiles.zoomed !== TAB_LEAF : Boolean(tiles.channelHidden);
    };

    // The most recently focused tile that is on screen
    private getRecentTile = (tiles: Tiles) => {
        if (tiles.zoomed) {
            return tiles.zoomed === TAB_LEAF ? undefined : tiles.zoomed;
        }
        const placed = leaves(tiles.root);
        return this.recent.findLast((viewId) => placed.includes(viewId));
    };

    // The pane a command applies to: the focused tile, else the channel, or the most recent tile while the channel is hidden.
    // A thread in its own window is not a pane: it is returned as is, for the commands issued from there to apply to none.
    private getTarget = () => {
        const tiles = this.getTiles();
        const focused = WebContentsManager.getFocusedView()?.id;
        if (focused && (leaves(tiles.root).includes(focused) || ViewManager.getView(focused)?.type === ViewType.WINDOW)) {
            return focused;
        }
        return (this.isTabHidden(tiles) && this.getRecentTile(tiles)) || TAB_LEAF;
    };

    private getMinSize = (direction: Split['dir']): MinSize => {
        const mainWindow = MainWindow.get();
        if (!mainWindow) {
            return () => 0;
        }
        const bounds = getWindowBoundaries(mainWindow);
        if (direction === 'v') {
            return () => TILE_MIN_HEIGHT / bounds.height;
        }

        // A channel that is in its mobile layout already can get as narrow as a tile
        const tab = this.computeRectangles(this.getTiles(), bounds).panes.get(TAB_LEAF);
        const channelMinWidth = tab && tab.width > MOBILE_WIDTH ? CHANNEL_MIN_WIDTH : TILE_MIN_WIDTH;
        return (child) => (leaves(child).includes(TAB_LEAF) ? channelMinWidth : TILE_MIN_WIDTH) / bounds.width;
    };

    private computeRectangles = (tiles: Tiles, bounds: Electron.Rectangle) => {
        return rects(tiles.root, bounds, {gap: TILE_GAP, hidden: tiles.channelHidden ? [TAB_LEAF] : undefined, zoomed: tiles.zoomed});
    };

    // In place of the tab, the tile used last takes the focus, unless the channel was used since and is on screen
    private focusPane = () => {
        const tiles = this.getTiles();
        const tile = this.getRecentTile(tiles);
        if (!tile || (this.channelFocusedLast && !this.isTabHidden(tiles))) {
            return false;
        }
        this.focusLeaf(tile);
        return true;
    };

    private handleTabFocused = () => {
        this.channelFocusedLast = true;
    };

    private focusTarget = () => {
        this.focusLeaf(this.getTarget());
    };

    private focusLeaf = (leaf: string) => {
        // Not TabManager.focusCurrentTab(), which leaves the focus on a tile that has it
        const view = leaf === TAB_LEAF ? TabManager.getCurrentActiveTabView() : WebContentsManager.getView(leaf);
        if (leaf === TAB_LEAF || this.shown.has(leaf)) {
            view?.focus();
        }
    };

    // Hands the focus on when the tile that had it, or the header of a tile, was used to send that tile away
    private refocus = (viewId: string) => {
        const focused = WebContentsManager.getFocusedView();
        if (!focused || focused.id === viewId) {
            this.focusLeaf(this.getRecentTile(this.getTiles()) ?? TAB_LEAF);
        }
    };

    // Runs a layout operation on the tree of the current server
    private change = (operation: (root: LayoutNode) => LayoutNode) => {
        const tiles = this.getCurrentLayout();
        if (!tiles || tiles.zoomed) {
            return;
        }

        const root = operation(tiles.root);
        if (root !== tiles.root) {
            tiles.root = root;
            this.apply();
        }
    };

    // The first tile goes right of the channel, which stays out of its mobile layout if the window has the room,
    // the next ones below the most recently focused tile
    private place = (view: MattermostView) => {
        const tiles = this.getTiles(view.serverId);
        delete tiles.zoomed;

        const beside = this.getRecentTile(tiles);
        if (beside) {
            tiles.root = insert(tiles.root, view.id, {beside, dir: 'v'});
        } else {
            const mainWindow = MainWindow.get();
            const width = mainWindow && getWindowBoundaries(mainWindow).width;
            const size = width && Math.max(TILE_MIN_WIDTH, Math.min(DEFAULT_RHS_WINDOW_WIDTH, width - CHANNEL_MIN_WIDTH)) / width;
            tiles.root = insert(tiles.root, view.id, {beside: TAB_LEAF, dir: 'h', size});
        }
        this.layouts.set(view.serverId, tiles);
    };

    private unplace = (viewId: string, serverId: string) => {
        const tiles = this.layouts.get(serverId);
        if (tiles) {
            tiles.root = remove(tiles.root, viewId);
            if (tiles.zoomed === viewId) {
                delete tiles.zoomed;
            }

            // Without tiles there is nothing to zoom out of, nor to show instead of the channel
            if (tiles.root === TAB_LEAF) {
                this.layouts.delete(serverId);
            }
        }
        this.apply();
    };

    private apply = () => {
        this.applyTiles();
        TabManager.applyTabBounds();
    };

    private applyTiles = () => {
        const mainWindow = MainWindow.get();
        if (!mainWindow) {
            return;
        }

        const tiles = this.getTiles();
        const {panes, gutters} = this.computeRectangles(tiles, getWindowBoundaries(mainWindow));
        for (const viewId of this.shown.keys()) {
            if (!panes.has(viewId)) {
                this.hide(viewId);
            }
        }

        const focused = WebContentsManager.getFocusedView()?.id;
        const layout: TileLayout = {tiles: [], gutters: []};
        panes.forEach((pane, viewId) => {
            if (viewId === TAB_LEAF) {
                return;
            }

            const thread = ThreadManager.getThreadByViewId(viewId);
            layout.tiles.push({
                viewId,
                title: thread?.title ?? '',
                pinned: Boolean(thread?.pinned),
                focused: viewId === focused,
                bounds: pane,
            });

            // A view that failed to load leaves its frame empty
            const view = WebContentsManager.getView(viewId);
            if (!view || view.isErrored()) {
                this.hide(viewId);
                return;
            }

            const bounds = {
                x: pane.x + TILE_BORDER_WIDTH,
                y: pane.y + TILE_HEADER_HEIGHT,
                width: pane.width - (2 * TILE_BORDER_WIDTH),
                height: pane.height - TILE_HEADER_HEIGHT - TILE_BORDER_WIDTH,
            };

            // A pane with no room below its header keeps its frame, without the view until it has some
            if (bounds.width < 1 || bounds.height < 1) {
                this.hide(viewId);
                return;
            }
            const current = this.shown.get(viewId);
            if (!current && this.attached.has(viewId)) {
                view.getWebContentsView().setVisible(true);
            } else if (!current) {
                if (ModalManager.isModalDisplayed()) {
                    mainWindow.contentView.addChildView(view.getWebContentsView(), 1);
                } else {
                    mainWindow.contentView.addChildView(view.getWebContentsView());
                }
                this.attached.add(viewId);
            }
            if (!current || !isSameRectangle(current, bounds)) {
                view.setBounds(bounds);
                this.shown.set(viewId, bounds);
            }
        });

        layout.gutters = gutters.map((gutter) => {
            const split = nodeAt(tiles.root, gutter.path) as Split;
            const [position, size] = gutter.direction === 'h' ? ['x', 'width'] as const : ['y', 'height'] as const;
            const paneRectangles = (index: number) => leaves(split.children[index]).flatMap((leaf) => panes.get(leaf) ?? []);
            const start = Math.min(...paneRectangles(gutter.index).map((pane) => pane[position]));
            const end = Math.max(...paneRectangles(gutter.index + 1).map((pane) => pane[position] + pane[size]));

            // The gap is left out, so that the middle of the gutter is where the boundary is
            return {...gutter, start: start + (TILE_GAP / 2), length: end - start - TILE_GAP};
        });

        const serialized = JSON.stringify(layout);
        if (serialized !== this.sentLayout) {
            this.sentLayout = serialized;
            MainWindow.sendToRenderer(TILES_UPDATED, layout);
        }
    };

    private hide = (viewId: string) => {
        if (this.shown.delete(viewId)) {
            WebContentsManager.getView(viewId)?.getWebContentsView().setVisible(false);
        }
    };

    // A tile that leaves the main window takes its view along, visible for whatever shows it next
    private release = (viewId: string) => {
        this.shown.delete(viewId);
        if (this.attached.delete(viewId)) {
            const view = WebContentsManager.getView(viewId)?.getWebContentsView();
            if (view) {
                MainWindow.get()?.contentView.removeChildView(view);
                view.setVisible(true);
            }
        }
    };

    private sendThreadCount = () => {
        const serverId = ServerManager.getCurrentServerId();
        MainWindow.sendToRenderer(THREADS_UPDATED, serverId ? ThreadManager.getThreads(serverId).length : 0);
    };

    private setupTile = (view: MattermostView, webContentsView: MattermostWebContentsView, mainWindow: BaseWindow) => {
        const webContents = webContentsView.getWebContentsView().webContents;
        const focus = () => {
            this.recent = [...this.recent.filter((viewId) => viewId !== view.id), view.id];
            this.channelFocusedLast = false;
            this.applyTiles();
        };
        const updateTargetURL = (url: string) => mainWindow.showURLView(url);

        // Inserted styles do not survive a load of the page, hence on every dom-ready
        let headerCSS: Promise<string> | undefined;
        const compactHeader = () => {
            headerCSS = webContents.insertCSS(THREAD_HEADER_CSS);
            headerCSS.catch((error) => log.warn('compactHeader', {viewId: view.id, error}));
        };

        // A view that has loaded is given the whole window by MattermostWebContentsView, and one that had failed to load is attached again
        const loadSuccess = () => {
            const bounds = this.shown.get(view.id);
            if (bounds) {
                webContentsView.setBounds(bounds);
            } else {
                this.applyTiles();
            }
        };

        webContentsView.on(LOAD_FAILED, this.hide);
        webContentsView.on(LOAD_SUCCESS, loadSuccess);
        webContentsView.on(RELOAD_VIEW, this.applyTiles);
        webContentsView.on(UPDATE_TARGET_URL, updateTargetURL);
        webContents.on('focus', focus);
        webContents.on('blur', this.applyTiles);
        webContents.on('dom-ready', compactHeader);
        compactHeader();
        if (process.platform !== 'darwin') {
            // @ts-expect-error: The type is wrong on Electrons side
            webContents.on('before-input-event', mainWindow.handleAltKeyPressed);
        }

        this.tileListeners.set(view.id, () => {
            webContentsView.off(LOAD_FAILED, this.hide);
            webContentsView.off(LOAD_SUCCESS, loadSuccess);
            webContentsView.off(RELOAD_VIEW, this.applyTiles);
            webContentsView.off(UPDATE_TARGET_URL, updateTargetURL);
            webContents.off('focus', focus);
            webContents.off('blur', this.applyTiles);
            webContents.off('dom-ready', compactHeader);

            // A thread moving to its own window gets its header back at full size
            headerCSS?.then((key) => (webContents.isDestroyed() ? undefined : webContents.removeInsertedCSS(key))).catch(() => {});

            // @ts-expect-error: The type is wrong on Electrons side
            webContents.off('before-input-event', mainWindow.handleAltKeyPressed);
        });

        this.recent.push(view.id);
        this.place(view);
        this.apply();
        this.focusLeaf(view.id);
    };

    private removeTile = (viewId: string, serverId: string) => {
        this.tileListeners.get(viewId)?.();
        this.tileListeners.delete(viewId);
        this.recent = this.recent.filter((id) => id !== viewId);
        this.unplace(viewId, serverId);
        this.release(viewId);
    };

    private handleViewCreated = (viewId: string) => {
        const view = ViewManager.getView(viewId);
        if (view && view.type === ViewType.TILE) {
            const mainWindow = MainWindow.window;
            if (!mainWindow) {
                log.error('handleViewCreated: No main window found');
                return;
            }
            this.setupTile(view, WebContentsManager.createView(view, mainWindow), mainWindow);
        }
    };

    private handleViewRemoved = (viewId: string, serverId: string) => {
        if (this.tileListeners.has(viewId)) {
            this.removeTile(viewId, serverId);
            WebContentsManager.removeView(viewId);
        }
    };

    private handleViewTypeRemoved = (viewId: string, type: ViewType) => {
        if (type === ViewType.TILE) {
            const view = ViewManager.getView(viewId);
            if (view) {
                this.removeTile(viewId, view.serverId);
            }
        }
    };

    private handleViewTypeAdded = (viewId: string, type: ViewType) => {
        if (type === ViewType.TILE) {
            const view = ViewManager.getView(viewId);
            const webContentsView = WebContentsManager.getView(viewId);
            const mainWindow = MainWindow.window;
            if (view && webContentsView && mainWindow) {
                webContentsView.updateParentWindow(mainWindow.browserWindow);
                ServerManager.updateCurrentServer(view.serverId);
                this.setupTile(view, webContentsView, mainWindow);
            }
        }
    };

    private handleThreadsUpdated = (serverId: string) => {
        if (serverId === ServerManager.getCurrentServerId()) {
            this.sendThreadCount();
            this.applyTiles();
        }
    };

    private handleServerSwitched = () => {
        this.sendThreadCount();
        this.applyTiles();

        // TabManager focuses the tab it shows, unless it is hidden
        if (this.isTabHidden(this.getTiles()) && !ModalManager.isModalDisplayed()) {
            this.focusTarget();
        }
    };

    private handleServerLoggedInChanged = (serverId: string, loggedIn: boolean) => {
        if (!loggedIn) {
            [...this.tileListeners.keys()].forEach((viewId) => {
                if (ViewManager.getView(viewId)?.serverId === serverId) {
                    ViewManager.removeView(viewId);
                }
            });
        }
    };

    // The renderer of the main window starts without the state and asks for it once it listens
    private handleRequestThreads = () => {
        delete this.sentLayout;
        this.sendThreadCount();
        this.applyTiles();
    };

    private handleWindowClose = (event: IpcMainEvent) => {
        const webContentsView = WebContentsManager.getViewByWebContentsId(event.sender.id);
        if (webContentsView) {
            this.close(webContentsView.id);
        }
    };

    private handleTileAction = (_: IpcMainEvent, viewId: string, action: TileAction) => {
        log.debug('handleTileAction', {viewId, action});

        switch (action) {
        case 'focus':
            this.show(viewId);
            break;
        case 'pin': {
            const thread = ThreadManager.getThreadByViewId(viewId);
            if (thread) {
                ThreadManager.togglePin(thread.serverId, thread.path);
            }

            // The click took the focus to the main window
            this.focusLeaf(viewId);
            break;
        }
        case 'minimize':
            this.minimize(viewId);
            break;
        case 'window':
            this.toggleWindow(viewId);
            break;
        case 'close':
            this.close(viewId);
            break;
        }
    };

    private handleResizeTileSplit = (_: IpcMainEvent, path: number[], index: number, fraction: number) => {
        this.change((root) => {
            const split = nodeAt(root, path);
            return typeof split === 'object' ? setSplit(root, path, index, fraction, this.getMinSize(split.dir)) : root;
        });
    };
}

const tileManager = new TileManager();
export default tileManager;
