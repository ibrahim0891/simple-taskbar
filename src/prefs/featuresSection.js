// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2026 sultech

import Adw from 'gi://Adw';

import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {addAppGridGroup} from './appGridGroup.js';
import {addBottomHotEdgeGroup} from './bottomHotEdgeGroup.js';
import {addFileManagerGroup} from './fileManagerGroup.js';
import {addIconThemesGroups} from './iconThemesPage.js';
import {addProfileTransferGroup} from './profileTransfer.js';
import {addResetGroup} from './preferencesDialogs.js';
import {addSettingsSubpages} from './settingsSubpage.js';
import {addWallpapersGroup} from './wallpapersGroup.js';
import {addWindowSwitchingGroup} from './windowSwitchingGroup.js';

export function addFeaturesSection({window, settings, connectSettings, extensionPath}) {
    const section = window._preferencesLayout.addSection({
        title: _('Features'),
        iconName: 'application-x-addon-symbolic',
    });

    const subpages = addSettingsSubpages(window, section, [
        {
            id: 'iconThemes',
            title: _('Icon Themes'),
            subtitle: _('Download icon packs or choose an installed theme'),
            iconName: 'preferences-desktop-theme-symbolic',
        },
        {
            id: 'wallpapers',
            title: _('Wallpapers'),
            subtitle: _('Choose or download desktop wallpapers'),
            iconName: 'preferences-desktop-wallpaper-symbolic',
        },
        {
            id: 'windowSwitching',
            title: _('Window Switching'),
            subtitle: _('Switch directly between open windows using live previews'),
            iconName: 'focus-windows-symbolic',
        },
        {
            id: 'hotEdge',
            title: _('Bottom Hot Edge'),
            subtitle: _('Push the pointer against the bottom screen edge to toggle Overview'),
            iconName: 'go-bottom-symbolic',
        },
        {
            id: 'appGrid',
            title: _('App Grid'),
            subtitle: _('Columns and rows of the GNOME app grid'),
            iconName: 'view-app-grid-symbolic',
        },
        {
            id: 'fileManager',
            title: _('File Manager'),
            subtitle: _('Folder shortcuts and the Super+E shortcut'),
            iconName: 'system-file-manager-symbolic',
        },
    ]);
    addIconThemesGroups({window, page: subpages.iconThemes.page, settings, extensionPath});
    addWallpapersGroup({window, page: subpages.wallpapers.page, settings, extensionPath});
    addAppGridGroup(subpages.appGrid, settings, connectSettings);
    addBottomHotEdgeGroup(subpages.hotEdge, settings, connectSettings);
    addFileManagerGroup(subpages.fileManager, settings, connectSettings);
    addWindowSwitchingGroup(subpages.windowSwitching, settings, connectSettings);
}

export function addProfilesPage({window, settings, createSettings, connectSettings}) {
    const page = new Adw.PreferencesPage({title: _('Profiles and Reset')});
    const {header} = window._preferencesLayout.addSection({
        title: page.title,
        iconName: 'document-revert-symbolic',
        page,
    });
    header.tooltip_text = _('Export, import, or reset all settings');
    addProfileTransferGroup(page, window, settings, createSettings, connectSettings);
    addResetGroup(page, window, settings, createSettings, connectSettings);
    return page;
}
