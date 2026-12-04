// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import classNames from 'classnames';
import React, {useEffect, useState} from 'react';
import {useIntl} from 'react-intl';

import type {TileAction, TileFrame, TileGutter, TileLayout} from 'types/threads';

import './TileFrames.scss';

function Tile({tile}: {tile: TileFrame}) {
    const intl = useIntl();

    const button = (action: TileAction, icon: string, label: string, pressed?: boolean) => (
        <button
            className='TileFrames__button'
            onClick={() => window.desktop.tileAction(tile.viewId, action)}
            aria-label={label}
            aria-pressed={pressed}
            title={label}
        >
            <i className={icon}/>
        </button>
    );

    return (
        <div
            className={classNames('TileFrames__tile', {focused: tile.focused})}
            style={{left: tile.bounds.x, top: tile.bounds.y, width: tile.bounds.width, height: tile.bounds.height}}
        >
            <div className='TileFrames__header'>
                <span
                    className='TileFrames__title'
                    title={tile.title}
                    onMouseDown={() => window.desktop.tileAction(tile.viewId, 'focus')}
                >
                    {tile.title}
                </span>
                {button('pin', tile.pinned ? 'icon-pin' : 'icon-pin-outline', intl.formatMessage({id: 'renderer.components.tileFrames.pin', defaultMessage: 'Pin thread'}), tile.pinned)}
                {button('minimize', 'icon-minus', intl.formatMessage({id: 'renderer.components.tileFrames.minimize', defaultMessage: 'Minimize thread'}))}
                {button('window', 'icon-dock-window', intl.formatMessage({id: 'renderer.components.tileFrames.window', defaultMessage: 'Move thread to its own window'}))}
                {button('close', 'icon-close', intl.formatMessage({id: 'renderer.components.tileFrames.close', defaultMessage: 'Close thread'}))}
            </div>
        </div>
    );
}

function Gutter({gutter}: {gutter: TileGutter}) {
    // Followed on the window: resizing the views under the pointer makes the gutter lose a pointer capture
    const handlePointerDown = () => {
        let fraction: number | undefined;
        const move = (event: PointerEvent) => {
            // The release can happen outside the window, as after switching to another app mid-drag
            if (!(event.buttons & 1)) {
                stop();
                return;
            }
            const pending = fraction !== undefined;
            fraction = ((gutter.direction === 'h' ? event.clientX : event.clientY) - gutter.start) / gutter.length;
            if (pending) {
                return;
            }
            requestAnimationFrame(() => {
                window.desktop.resizeTileSplit(gutter.path, gutter.index, fraction!);
                fraction = undefined;
            });
        };
        const stop = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', stop);
            window.removeEventListener('pointercancel', stop);
            window.removeEventListener('blur', stop);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', stop);
        window.addEventListener('pointercancel', stop);
        window.addEventListener('blur', stop);
    };

    return (
        <div
            className={classNames('TileFrames__gutter', gutter.direction)}
            style={{left: gutter.bounds.x, top: gutter.bounds.y, width: gutter.bounds.width, height: gutter.bounds.height}}
            onPointerDown={handlePointerDown}
            aria-hidden={true}
        />
    );
}

export default function TileFrames() {
    const [layout, setLayout] = useState<TileLayout>();

    // Subscribed here rather than in MainPage so a gutter drag does not re-render the top bar on every frame
    useEffect(() => {
        window.desktop.onTilesUpdated(setLayout);
    }, []);

    return (
        <>
            {layout?.tiles.map((tile) => (
                <Tile
                    key={tile.viewId}
                    tile={tile}
                />
            ))}
            {layout?.gutters.map((gutter) => (
                <Gutter
                    key={`${gutter.path.join('.')}:${gutter.index}`}
                    gutter={gutter}
                />
            ))}
        </>
    );
}
