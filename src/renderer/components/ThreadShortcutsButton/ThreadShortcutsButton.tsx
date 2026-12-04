// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import React from 'react';
import {useIntl} from 'react-intl';

import {useConfig} from 'renderer/hooks/useConfig';

import '../ThreadsButton/ThreadsButton.scss';

// Pops up the tiling commands with their keyboard shortcuts, the same items as in the Threads menu
export default function ThreadShortcutsButton() {
    const intl = useIntl();
    const {config} = useConfig();
    if (!config?.openThreadsAsTiles) {
        return null;
    }

    const label = intl.formatMessage({id: 'renderer.components.threadShortcutsButton.label', defaultMessage: 'Thread shortcuts'});

    return (
        <button
            className='ThreadsButton'
            onClick={window.desktop.openThreadShortcutsMenu}
            onDoubleClick={(event) => {
                event.stopPropagation();
            }}
            aria-label={label}
            title={label}
        >
            <i className='icon-help-circle-outline'/>
        </button>
    );
}
