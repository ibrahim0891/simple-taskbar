// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2026 sultech

import Shell from 'gi://Shell';

import * as AppDisplay from 'resource:///org/gnome/shell/ui/appDisplay.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {SafeInjectionManager} from '../injectionManager.js';
import {V_SHELL_UUID, extensionIsActive} from './extensionState.js';

const compareItems = (a, b) =>
    (b instanceof AppDisplay.FolderIcon) - (a instanceof AppDisplay.FolderIcon) || a.name.localeCompare(b.name);

function iconsWithoutFolders(view, icons) {
    const folderIcons = icons.filter(icon => icon instanceof AppDisplay.FolderIcon);
    const shownIds = new Set(icons.map(icon => icon.id));
    const isDraggable = global.settings.is_writable('favorite-apps') ||
        global.settings.is_writable('app-picker-layout');
    const appSystem = Shell.AppSystem.get_default();
    const folderAppIcons = [];
    for (const folderIcon of folderIcons) {
        for (const appId of folderIcon.getAppIds()) {
            if (shownIds.has(appId))
                continue;
            shownIds.add(appId);
            folderAppIcons.push(view._items.get(appId) ??
                new AppDisplay.AppIcon(appSystem.lookup_app(appId), {isDraggable}));
        }
        if (!view._items.has(folderIcon.id))
            folderIcon.destroy();
    }
    view._folderIcons = [];
    return [...icons.filter(icon => !folderIcons.includes(icon)), ...folderAppIcons];
}

export class AppGridLayout {
    constructor(settings) {
        this._settings = settings;
        this._gridModesApplied = false;
        this._fixedSizeApplied = false;
        this._injectionManager = new SafeInjectionManager();
        this._contents = {sorted: false, folders: true, positions: new Map()};
        this._contentsInjected = false;
    }

    enable() {
        this._settings.connectObject(
            'changed::app-grid-layout', () => this._sync(),
            'changed::app-grid-columns', () => this._sync(),
            'changed::app-grid-rows', () => this._sync(),
            'changed::app-grid-sort-alphabetically', () => this._syncContents(),
            'changed::app-grid-folders-enabled', () => this._syncContents(),
            this
        );
        Main.extensionManager.connectObject(
            'extension-state-changed', (_manager, extension) => {
                if (extension.uuid === V_SHELL_UUID) {
                    this._sync();
                    this._syncContents();
                }
            },
            this
        );
        this._sync();
        this._syncContents();
    }

    destroy() {
        this._settings.disconnectObject(this);
        Main.extensionManager.disconnectObject(this);
        this._restore();
        this._removeContentInjections();
        this._settings = null;
    }

    _syncContents() {
        const managed = !extensionIsActive(V_SHELL_UUID);
        this._contents.sorted = managed && this._settings.get_boolean('app-grid-sort-alphabetically');
        this._contents.folders = !managed || this._settings.get_boolean('app-grid-folders-enabled');
        if (this._contents.sorted || !this._contents.folders)
            this._addContentInjections();
        else
            this._removeContentInjections();
    }

    _addContentInjections() {
        if (this._contentsInjected) {
            this._appDisplay()._redisplay();
            return;
        }

        const contents = this._contents;
        const appDisplay = AppDisplay.AppDisplay.prototype;
        this._injectionManager.overrideMethod(appDisplay, '_loadApps', original => function () {
            const loaded = original.call(this);
            const icons = contents.folders ? loaded : iconsWithoutFolders(this, loaded);
            contents.positions.clear();
            icons.filter(icon => icon !== this._placeholder).sort(compareItems)
                .forEach((icon, index) => contents.positions.set(icon.id, index));
            return icons;
        });
        this._injectionManager.overrideMethod(appDisplay, '_compareItems', original => function (a, b) {
            return contents.sorted ? compareItems(a, b) : original.call(this, a, b);
        });
        this._injectionManager.overrideMethod(appDisplay, '_getItemPosition', original => function (item) {
            if (!contents.sorted || item === this._placeholder)
                return original.call(this, item);

            const index = contents.positions.get(item.id);
            const {itemsPerPage} = this._grid;
            return [Math.floor(index / itemsPerPage), index % itemsPerPage];
        });
        this._injectionManager.overrideMethod(appDisplay, '_savePages', original => function () {
            if (!contents.sorted)
                original.call(this);
        });
        this._injectionManager.overrideMethod(appDisplay, '_maybeMoveItem', original => function (dragEvent) {
            if (!contents.sorted)
                original.call(this, dragEvent);
        });
        this._injectionManager.overrideMethod(AppDisplay.AppIcon.prototype, '_canAccept', original => function (source) {
            return contents.folders && original.call(this, source);
        });
        this._contentsInjected = true;
        this._appDisplay()._redisplay();
    }

    _removeContentInjections() {
        if (!this._contentsInjected)
            return;

        this._injectionManager.clear();
        this._contents.positions.clear();
        this._contentsInjected = false;
        this._appDisplay()._redisplay();
    }

    _sync() {
        if (this._settings.get_string('app-grid-layout') !== 'custom' ||
            extensionIsActive(V_SHELL_UUID)) {
            this._restore();
            return;
        }

        this._apply({
            columns: this._settings.get_int('app-grid-columns'),
            rows: this._settings.get_int('app-grid-rows'),
        });
    }

    _apply(mode) {
        const grid = this._grid();
        // Ubuntu patches iconGrid.js to replace GNOME's fixed grid modes with
        // an adaptive solver, so setGridModes() is present only on a stock
        // Shell and _fixedCols only on a patched one.
        if (grid.setGridModes) {
            this._gridModesApplied = true;
            this._writeGridModes(grid, [mode]);
        } else {
            this._fixedSizeApplied = true;
            this._writeFixedSize(grid, mode.columns, mode.rows);
        }
        grid.queue_relayout();
    }

    _restore() {
        if (!this._gridModesApplied && !this._fixedSizeApplied)
            return;

        const grid = this._grid();
        if (this._gridModesApplied)
            this._writeGridModes(grid, null);
        if (this._fixedSizeApplied)
            this._writeFixedSize(grid, 0, 0);
        this._gridModesApplied = false;
        this._fixedSizeApplied = false;
        grid.queue_relayout();
    }

    _appDisplay() {
        return Main.overview._overview.controls._appDisplay;
    }

    _grid() {
        return this._appDisplay()._grid;
    }

    _writeGridModes(grid, modes) {
        grid.setGridModes(modes);
        // _setGridMode() returns early on an unchanged index, and a single
        // mode always resolves to index 0.
        grid._currentMode = -1;
    }

    _writeFixedSize(grid, columns, rows) {
        const layout = grid.layout_manager;
        layout._fixedCols = columns;
        layout._fixedRows = rows;
        // adaptToSize() returns early while the page size is unchanged.
        layout._pageWidth = 0;
        layout._pageHeight = 0;
    }
}
