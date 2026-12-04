// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {Rectangle} from 'electron';

export type Thread = {
    serverId: string;

    // The popout path the web app opens the thread with, unique per server
    path: string;
    postId: string;
    teamName: string;
    channelId?: string;
    channelName?: string;
    title: string;
    pinned: boolean;

    // Set while the thread has a live view (tile, minimized tile or window)
    viewId?: string;
};

// What threads.json keeps of a pinned thread
export type PinnedThread = Pick<Thread, 'path' | 'title' | 'channelId' | 'channelName'>;

// Keyed by server URL, as server ids do not survive a restart
export type PinnedThreads = Record<string, PinnedThread[]>;

export type TileAction = 'focus' | 'pin' | 'minimize' | 'window' | 'close';

export type TileFrame = {
    viewId: string;
    title: string;
    pinned: boolean;
    focused: boolean;

    // The whole pane, including the header drawn by the renderer
    bounds: Rectangle;
};

export type TileGutter = {

    // Child indexes from the layout root down to the split that owns the gutter
    path: number[];

    // The gutter sits between children `index` and `index + 1` of that split
    index: number;
    direction: 'h' | 'v';
    bounds: Rectangle;

    // A pointer at `start + (fraction * length)` on the split axis asks for the boundary at `fraction` of the two children
    start: number;
    length: number;
};

export type TileLayout = {
    tiles: TileFrame[];
    gutters: TileGutter[];
};
