// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import React from 'react';
import {useIntl} from 'react-intl';

import {useConfig} from 'renderer/hooks/useConfig';

import './ThreadsButton.scss';

export default function ThreadsButton({count}: {count: number}) {
    const intl = useIntl();
    const {config} = useConfig();

    if (!count || !config?.openThreadsAsTiles) {
        return null;
    }

    const label = intl.formatMessage({
        id: 'renderer.components.threadsButton.label',
        defaultMessage: '{count, plural, one {# thread} other {# threads}}',
    }, {count});

    return (
        <button
            className='ThreadsButton'
            onClick={window.desktop.openThreadsMenu}
            onDoubleClick={(event) => {
                event.stopPropagation();
            }}
            aria-label={label}
            title={label}
        >
            <i className='icon-message-text-outline'/>
            <span className='ThreadsButton__count'>{count}</span>
        </button>
    );
}
