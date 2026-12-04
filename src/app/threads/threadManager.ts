// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {ipcMain} from 'electron';
import {EventEmitter} from 'events';

import {SERVER_LOGGED_IN_CHANGED, THREADS_UPDATED, UPDATE_PATHS, VIEW_CREATED, VIEW_REMOVED, VIEW_TITLE_UPDATED} from 'common/communication';
import JsonFileManager from 'common/JsonFileManager';
import {Logger} from 'common/log';
import ServerManager from 'common/servers/serverManager';
import {parseThreadPopoutPath, parseURL} from 'common/utils/url';
import {validatePinnedThread} from 'common/Validator';
import ViewManager from 'common/views/viewManager';
import {threadsJson} from 'main/constants';
import {getServerAPI} from 'main/server/serverAPI';

import type {PinnedThread, PinnedThreads, Thread} from 'types/threads';

const TITLE_MAX_LENGTH = 60;

const log = new Logger('ThreadManager');

const getPostTitle = (message: string) => {
    const firstLine = message.trim().split('\n', 1)[0].replace(/\s+/g, ' ').trim();
    return firstLine.length > TITLE_MAX_LENGTH ? `${firstLine.slice(0, TITLE_MAX_LENGTH - 1)}…` : firstLine;
};

export class ThreadManager extends EventEmitter {
    private json: JsonFileManager<PinnedThreads>;

    // Threads that have a view, by view id
    private threads: Map<string, Thread>;

    // Views whose thread is titled after its root post, and so no longer follows the view title
    private postTitled: Set<string>;

    constructor() {
        super();

        this.json = this.readPins();
        this.threads = new Map();
        this.postTitled = new Set();

        ViewManager.on(VIEW_CREATED, this.handleViewCreated);
        ViewManager.on(VIEW_REMOVED, this.handleViewRemoved);
        ViewManager.on(VIEW_TITLE_UPDATED, this.handleViewTitleUpdated);
        ServerManager.on(SERVER_LOGGED_IN_CHANGED, (serverId: string) => this.emit(THREADS_UPDATED, serverId));
        ipcMain.on(UPDATE_PATHS, () => {
            this.json = this.readPins();
        });
    }

    getThreads = (serverId: string): Thread[] => {
        const threads = [...this.threads.values()].filter((thread) => thread.serverId === serverId);
        if (!ServerManager.getServer(serverId)?.isLoggedIn) {
            return threads;
        }

        const openPaths = new Set(threads.map((thread) => thread.path));
        for (const pin of this.getPins(serverId)) {
            const parsed = parseThreadPopoutPath(pin.path);
            if (parsed && !openPaths.has(pin.path)) {
                threads.push({serverId, ...pin, ...parsed, pinned: true});
            }
        }
        return threads;
    };

    getThreadByViewId = (viewId: string) => {
        return this.threads.get(viewId);
    };

    togglePin = (serverId: string, path: string) => {
        log.debug('togglePin', {serverId});

        // A thread that has a view is the tracked object itself, so its flag is updated in place
        const thread = this.getThreads(serverId).find((t) => t.path === path);
        if (!thread) {
            return;
        }

        thread.pinned = !thread.pinned;
        if (thread.pinned) {
            this.savePin(thread);
        } else {
            this.setPins(serverId, this.getPins(serverId).filter((pin) => pin.path !== path));
        }
        this.emit(THREADS_UPDATED, serverId);
    };

    // An invalid entry drops only itself, so a bad edit of threads.json does not lose the other pins
    private readPins = () => {
        const json = new JsonFileManager<PinnedThreads>(threadsJson);
        const pins: unknown = json.json;
        const entries = pins && typeof pins === 'object' && !Array.isArray(pins) ? Object.entries(pins) : [];
        json.json = Object.fromEntries(entries.map(([url, list]) => [url, Array.isArray(list) ? list.flatMap((pin) => validatePinnedThread(pin) ?? []) : []]));
        return json;
    };

    private getPins = (serverId: string) => {
        const server = ServerManager.getServer(serverId);
        return (server && this.json.getValue(server.url.toString())) ?? [];
    };

    private setPins = (serverId: string, pins: PinnedThread[]) => {
        const server = ServerManager.getServer(serverId);
        if (server) {
            this.json.setValue(server.url.toString(), pins).catch((error) => log.error('Could not save the pinned threads', {error}));
        }
    };

    private savePin = ({serverId, path, title, channelId, channelName}: Thread) => {
        const pin = {path, title, channelId, channelName};
        const pins = this.getPins(serverId);
        const index = pins.findIndex((p) => p.path === path);
        if (index === -1) {
            pins.push(pin);
        } else {
            pins[index] = pin;
        }
        this.setPins(serverId, pins);
    };

    private update = (thread: Thread, changes: Partial<Thread>) => {
        const keys = Object.keys(changes) as Array<keyof Thread>;
        if (keys.every((key) => thread[key] === changes[key])) {
            return;
        }

        Object.assign(thread, changes);
        if (thread.pinned) {
            this.savePin(thread);
        }
        this.emit(THREADS_UPDATED, thread.serverId);
    };

    private fetchPost = (viewId: string, thread: Thread) => {
        const server = ServerManager.getServer(thread.serverId);
        const url = server && parseURL(`${server.url}/api/v4/posts/${thread.postId}`);
        if (!url) {
            return;
        }

        getServerAPI(
            url,
            true,
            (raw: string) => {
                if (this.threads.get(viewId) !== thread) {
                    return;
                }

                const post = JSON.parse(raw);
                if (typeof post?.message !== 'string' || typeof post.channel_id !== 'string') {
                    return;
                }

                const title = getPostTitle(post.message);
                if (title) {
                    this.postTitled.add(viewId);
                }
                this.update(thread, {channelId: post.channel_id, title: title || thread.title});
            },
            undefined,
            (error: Error) => log.warn('Could not fetch the root post', {viewId, error}),
        ).catch((error) => log.warn('Could not fetch the root post', {viewId, error}));
    };

    private handleViewCreated = (viewId: string) => {
        const view = ViewManager.getView(viewId);
        if (!view?.initialPath) {
            return;
        }
        const parsed = parseThreadPopoutPath(view.initialPath);
        if (!parsed) {
            return;
        }

        log.debug('handleViewCreated', {viewId});

        const pin = this.getPins(view.serverId).find((pin) => pin.path === view.initialPath);
        const thread: Thread = {
            serverId: view.serverId,
            path: view.initialPath,
            ...parsed,
            channelId: pin?.channelId,
            channelName: pin?.channelName,
            title: pin?.title ?? ViewManager.getViewTitle(viewId),
            pinned: Boolean(pin),
            viewId,
        };
        this.threads.set(viewId, thread);
        this.emit(THREADS_UPDATED, view.serverId);

        // A pin that has a channel id was saved after its root post had been fetched
        if (pin?.channelId) {
            this.postTitled.add(viewId);
        } else {
            this.fetchPost(viewId, thread);
        }
    };

    private handleViewRemoved = (viewId: string, serverId: string) => {
        this.postTitled.delete(viewId);
        if (this.threads.delete(viewId)) {
            log.debug('handleViewRemoved', {viewId});
            this.emit(THREADS_UPDATED, serverId);
        }
    };

    private handleViewTitleUpdated = (viewId: string) => {
        const thread = this.threads.get(viewId);
        const view = ViewManager.getView(viewId);
        if (!thread || !view) {
            return;
        }

        this.update(thread, {
            channelName: view.title.channelName ?? thread.channelName,
            title: this.postTitled.has(viewId) ? thread.title : ViewManager.getViewTitle(viewId),
        });
    };
}

const threadManager = new ThreadManager();
export default threadManager;
