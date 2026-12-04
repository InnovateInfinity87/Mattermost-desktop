// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {SERVER_LOGGED_IN_CHANGED, THREADS_UPDATED, VIEW_CREATED, VIEW_REMOVED, VIEW_TITLE_UPDATED} from 'common/communication';
import JsonFileManager from 'common/JsonFileManager';
import type {MattermostServer} from 'common/servers/MattermostServer';
import OriginalServerManager from 'common/servers/serverManager';
import type {MattermostView} from 'common/views/MattermostView';
import OriginalViewManager from 'common/views/viewManager';
import {getServerAPI as originalGetServerAPI} from 'main/server/serverAPI';

import {ThreadManager} from './threadManager';

jest.mock('electron', () => ({
    ipcMain: {
        on: jest.fn(),
    },
}));

jest.mock('common/JsonFileManager');

jest.mock('common/servers/serverManager', () => {
    const {EventEmitter} = jest.requireActual('events');
    const serverManager = new EventEmitter();
    serverManager.getServer = jest.fn();
    return {
        __esModule: true,
        default: serverManager,
    };
});

jest.mock('common/views/viewManager', () => {
    const {EventEmitter} = jest.requireActual('events');
    const viewManager = new EventEmitter();
    viewManager.getView = jest.fn();
    viewManager.getViewTitle = jest.fn();
    return {
        __esModule: true,
        default: viewManager,
    };
});

jest.mock('main/constants', () => ({
    threadsJson: '/path/to/threads.json',
}));

jest.mock('main/server/serverAPI', () => ({
    getServerAPI: jest.fn(() => Promise.resolve()),
}));

const ServerManager = jest.mocked(OriginalServerManager);
const ViewManager = jest.mocked(OriginalViewManager);
const getServerAPI = jest.mocked(originalGetServerAPI);

const serverId = 'server-1';
const serverURL = 'http://server-1.com/subpath';
const viewId = 'view-1';
const postId = 'abcdefghijklmnopqrstuvwx12';
const path = `/subpath/_popout/thread/team/${postId}`;
const pin = {path, title: 'Pinned title', channelId: 'channel-1', channelName: 'Channel'};

describe('app/threads/threadManager', () => {
    let pins: Record<string, unknown>;
    let threadManager: ThreadManager;
    let setValue: jest.Mock;
    let onUpdated: jest.Mock;
    let isLoggedIn: boolean;

    const createView = (id = viewId, initialPath = path) => {
        ViewManager.getView.mockImplementation((requestedId) => (requestedId === id ? {serverId, initialPath, title: {serverName: 'Server'}} as MattermostView : undefined));
        ViewManager.emit(VIEW_CREATED, id);
    };

    const respond = (post: unknown) => {
        getServerAPI.mock.calls[0][2]!(JSON.stringify(post));
    };

    beforeEach(() => {
        pins = {};
        setValue = jest.fn((key: string, value: unknown) => {
            pins[key] = value;
            return Promise.resolve();
        });
        jest.mocked(JsonFileManager).mockImplementation(() => ({
            getValue: (key: string) => pins[key],
            setValue,
        } as unknown as JsonFileManager<unknown>));
        isLoggedIn = true;
        ServerManager.getServer.mockImplementation((id) => (id === serverId ? {id, url: new URL(serverURL), isLoggedIn} as MattermostServer : undefined));
        ViewManager.getViewTitle.mockReturnValue('View title');

        threadManager = new ThreadManager();
        onUpdated = jest.fn();
        threadManager.on(THREADS_UPDATED, onUpdated);
    });

    afterEach(() => {
        ServerManager.removeAllListeners();
        ViewManager.removeAllListeners();
        jest.clearAllMocks();
    });

    it('should track a view opened on a thread', () => {
        createView();

        expect(threadManager.getThreads(serverId)).toEqual([{
            serverId,
            path,
            postId,
            teamName: 'team',
            title: 'View title',
            pinned: false,
            viewId,
        }]);
        expect(threadManager.getThreadByViewId(viewId)).toBe(threadManager.getThreads(serverId)[0]);
        expect(onUpdated).toHaveBeenCalledTimes(1);
        expect(onUpdated).toHaveBeenCalledWith(serverId);
    });

    it('should ignore views that are not threads', () => {
        createView(viewId, '/subpath/_popout/rhs/team/channel');
        createView('view-2', '');

        expect(threadManager.getThreads(serverId)).toEqual([]);
        expect(getServerAPI).not.toHaveBeenCalled();
        expect(onUpdated).not.toHaveBeenCalled();
    });

    it('should title the thread after the first line of its root post', () => {
        createView();
        expect(getServerAPI.mock.calls[0][0].toString()).toBe(`${serverURL}/api/v4/posts/${postId}`);
        expect(getServerAPI.mock.calls[0][1]).toBe(true);

        respond({channel_id: 'channel-1', message: `\n  **Hello**   world \nsecond line ${'x'.repeat(100)}`});

        expect(threadManager.getThreadByViewId(viewId)).toMatchObject({title: '**Hello** world', channelId: 'channel-1'});
        expect(onUpdated).toHaveBeenCalledTimes(2);
    });

    it('should truncate long titles', () => {
        createView();
        respond({channel_id: 'channel-1', message: 'x'.repeat(100)});

        expect(threadManager.getThreadByViewId(viewId)?.title).toBe(`${'x'.repeat(59)}…`);
    });

    it('should follow the view title until the root post provides one', () => {
        createView();

        ViewManager.getViewTitle.mockReturnValue('Thread - Channel');
        ViewManager.getView.mockReturnValue({serverId, title: {serverName: 'Server', channelName: 'Channel', teamName: 'Team'}} as MattermostView);
        ViewManager.emit(VIEW_TITLE_UPDATED, viewId);
        expect(threadManager.getThreadByViewId(viewId)).toMatchObject({title: 'Thread - Channel', channelName: 'Channel'});
        expect(onUpdated).toHaveBeenCalledTimes(2);

        ViewManager.emit(VIEW_TITLE_UPDATED, viewId);
        expect(onUpdated).toHaveBeenCalledTimes(2);

        respond({channel_id: 'channel-1', message: 'Root post'});
        ViewManager.getViewTitle.mockReturnValue('Thread - Renamed');
        ViewManager.emit(VIEW_TITLE_UPDATED, viewId);
        expect(threadManager.getThreadByViewId(viewId)?.title).toBe('Root post');
        expect(onUpdated).toHaveBeenCalledTimes(3);
    });

    it('should keep following the view title when the root post has no message', () => {
        createView();
        respond({channel_id: 'channel-1', message: ''});
        expect(threadManager.getThreadByViewId(viewId)).toMatchObject({title: 'View title', channelId: 'channel-1'});

        ViewManager.getViewTitle.mockReturnValue('Thread - Channel');
        ViewManager.emit(VIEW_TITLE_UPDATED, viewId);
        expect(threadManager.getThreadByViewId(viewId)?.title).toBe('Thread - Channel');
    });

    it('should ignore a root post that is not one', () => {
        createView();
        respond({channel_id: {}, message: 'Root post'});
        respond({channel_id: 'channel-1'});
        respond(null);

        expect(threadManager.getThreadByViewId(viewId)).toMatchObject({title: 'View title', channelId: undefined});
        expect(onUpdated).toHaveBeenCalledTimes(1);
    });

    it('should ignore a root post that arrives after the view is removed', () => {
        createView();
        ViewManager.emit(VIEW_REMOVED, viewId, serverId);
        respond({channel_id: 'channel-1', message: 'Root post'});

        expect(threadManager.getThreads(serverId)).toEqual([]);
        expect(onUpdated).toHaveBeenCalledTimes(2);
    });

    it('should drop an unpinned thread when its view is removed', () => {
        createView();
        ViewManager.emit(VIEW_REMOVED, viewId, serverId);
        ViewManager.emit(VIEW_REMOVED, 'view-2', serverId);

        expect(threadManager.getThreads(serverId)).toEqual([]);
        expect(threadManager.getThreadByViewId(viewId)).toBeUndefined();
        expect(onUpdated).toHaveBeenCalledTimes(2);
    });

    it('should pin and unpin a thread under its server URL', () => {
        createView();
        respond({channel_id: 'channel-1', message: 'Root post'});

        threadManager.togglePin(serverId, path);
        expect(threadManager.getThreadByViewId(viewId)?.pinned).toBe(true);
        expect(setValue).toHaveBeenLastCalledWith(serverURL, [{path, title: 'Root post', channelId: 'channel-1', channelName: undefined}]);
        expect(onUpdated).toHaveBeenCalledTimes(3);

        threadManager.togglePin(serverId, path);
        expect(threadManager.getThreadByViewId(viewId)?.pinned).toBe(false);
        expect(setValue).toHaveBeenLastCalledWith(serverURL, []);
        expect(onUpdated).toHaveBeenCalledTimes(4);
    });

    it('should not pin an unknown thread', () => {
        threadManager.togglePin(serverId, path);
        threadManager.togglePin('server-2', path);

        expect(setValue).not.toHaveBeenCalled();
        expect(onUpdated).not.toHaveBeenCalled();
    });

    it('should keep a pinned thread without a view when its view is removed', () => {
        createView();
        threadManager.togglePin(serverId, path);
        ViewManager.emit(VIEW_REMOVED, viewId, serverId);

        expect(threadManager.getThreads(serverId)).toEqual([{
            serverId,
            path,
            postId,
            teamName: 'team',
            title: 'View title',
            pinned: true,
        }]);

        threadManager.togglePin(serverId, path);
        expect(threadManager.getThreads(serverId)).toEqual([]);
    });

    it('should save changes to a pinned thread only when something changed', () => {
        createView();
        threadManager.togglePin(serverId, path);
        expect(setValue).toHaveBeenCalledTimes(1);

        respond({channel_id: 'channel-1', message: 'Root post'});
        expect(setValue).toHaveBeenCalledTimes(2);
        expect(pins[serverURL]).toEqual([{path, title: 'Root post', channelId: 'channel-1', channelName: undefined}]);

        ViewManager.emit(VIEW_TITLE_UPDATED, viewId);
        expect(setValue).toHaveBeenCalledTimes(2);
    });

    it('should list pinned threads of a server before any view exists', () => {
        pins[serverURL] = [pin];
        pins['http://server-2.com/'] = [{...pin, title: 'Other server'}];

        expect(threadManager.getThreads(serverId)).toEqual([{
            serverId,
            postId,
            teamName: 'team',
            pinned: true,
            ...pin,
        }]);
        expect(threadManager.getThreads('server-2')).toEqual([]);
    });

    it('should not list the pinned threads of a server that is logged out', () => {
        pins[serverURL] = [pin];
        isLoggedIn = false;
        expect(threadManager.getThreads(serverId)).toEqual([]);

        isLoggedIn = true;
        ServerManager.emit(SERVER_LOGGED_IN_CHANGED, serverId, true);
        expect(threadManager.getThreads(serverId)).toHaveLength(1);
        expect(onUpdated).toHaveBeenCalledWith(serverId);
    });

    it.each([
        null,
        'pins',
        {[serverURL]: {}},
        {[serverURL]: [null]},
        {[serverURL]: [{path: 1, title: 'Title'}]},
        {[serverURL]: [{path}]},
        {[serverURL]: [{...pin, channelId: {}}]},
    ])('should start without pins when threads.json is not valid: %j', (json) => {
        jest.mocked(JsonFileManager).mockImplementation(() => {
            const manager = {json, getValue: (key: string) => (manager.json as Record<string, unknown>)[key]};
            return manager as unknown as JsonFileManager<unknown>;
        });

        expect(new ThreadManager().getThreads(serverId)).toEqual([]);
    });

    it('should keep the valid pins when another entry of threads.json is not valid', () => {
        jest.mocked(JsonFileManager).mockImplementation(() => {
            const manager = {json: {[serverURL]: [{path: 1}, pin, null], other: 'pins'}, getValue: (key: string) => (manager.json as Record<string, unknown>)[key]};
            return manager as unknown as JsonFileManager<unknown>;
        });

        expect(new ThreadManager().getThreads(serverId)).toEqual([{serverId, ...pin, postId, teamName: 'team', pinned: true}]);
    });

    it('should reuse the saved details when a pinned thread is opened', () => {
        pins[serverURL] = [pin];
        createView();

        expect(threadManager.getThreads(serverId)).toEqual([{
            serverId,
            postId,
            teamName: 'team',
            pinned: true,
            viewId,
            ...pin,
        }]);
        expect(getServerAPI).not.toHaveBeenCalled();

        ViewManager.emit(VIEW_TITLE_UPDATED, viewId);
        expect(threadManager.getThreadByViewId(viewId)?.title).toBe('Pinned title');
        expect(setValue).not.toHaveBeenCalled();
    });

    it('should fetch the root post of a pinned thread that was saved without one', () => {
        pins[serverURL] = [{path, title: 'Thread - Channel'}];
        createView();
        respond({channel_id: 'channel-1', message: 'Root post'});

        expect(pins[serverURL]).toEqual([{path, title: 'Root post', channelId: 'channel-1', channelName: undefined}]);
    });
});
