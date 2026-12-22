// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2026 sultech

import Gio from 'gi://Gio';

import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {fillRoundedRectangle, setColor} from './choiceCards.js';
import {PREVIEW_SEARCH_BAR, addFeaturePreview} from './featurePreview.js';
import {addCardGroup, addIcon} from './panelShapeRows.js';
import {addSpinRow, addToggleChoiceRow, createSwitchRow} from './preferencesWidgets.js';
import {extensionEnabled} from '../shared/settingsUtils.js';
import {addPageBanner, setUnavailableReason} from './availabilityNotices.js';

const V_SHELL_UUID = 'vertical-workspaces@G-dH.github.com';
const AUTOMATIC_GRID = {columns: 8, rows: 3};
const PAGE_DOT = [0.45, 0.45, 0.47];
const FOLDER_TILE = [1, 1, 1];
const FOLDER_CELLS = [3, 10];
const FOLDER_SAMPLE_OFFSET = 20;

function drawFolder(cr, cell, x, y, size, icons) {
    fillRoundedRectangle(cr, x, y, size, size, size * 0.22, FOLDER_TILE, 0.14);
    const gap = size * 0.08;
    const mini = (size - gap * 3) / 2;
    for (let index = 0; index < 4; index++) {
        icons(cr, FOLDER_SAMPLE_OFFSET + cell * 4 + index, x + gap + (index % 2) * (mini + gap),
            y + gap + Math.floor(index / 2) * (mini + gap), mini);
    }
}

export function drawAppGrid(cr, {x, y, width, height}, {columns, rows, folders}, icons) {
    const scale = height / 200;
    const centerX = x + width / 2;
    const searchWidth = Math.min(width * 0.36, 220 * scale);
    fillRoundedRectangle(cr, centerX - searchWidth / 2, y + 14 * scale, searchWidth, 18 * scale, 9 * scale, PREVIEW_SEARCH_BAR);
    const top = y + 44 * scale;
    const bottom = y + height - 26 * scale;
    const cell = Math.min(width * 0.84 / columns, (bottom - top) / rows);
    const icon = cell * 0.62;
    const left = centerX - cell * columns / 2;
    const gridTop = top + (bottom - top - cell * rows) / 2;
    for (let row = 0; row < rows; row++) {
        for (let column = 0; column < columns; column++) {
            const index = row * columns + column;
            const iconX = left + column * cell + (cell - icon) / 2;
            const iconY = gridTop + row * cell + (cell - icon) / 2;
            if (folders && FOLDER_CELLS.includes(index))
                drawFolder(cr, index, iconX, iconY, icon, icons);
            else
                icons(cr, index, iconX, iconY, icon);
        }
    }
    for (let dot = 0; dot < 3; dot++) {
        cr.arc(centerX + (dot - 1) * 14 * scale, y + height - 13 * scale, (dot === 0 ? 4 : 3) * scale, 0, 2 * Math.PI);
        setColor(cr, PAGE_DOT, dot === 0 ? 1 : 0.5);
        cr.fill();
    }
}

function addAppGridPreview(page, settings, connectSettings) {
    return addFeaturePreview(page, settings, connectSettings, {
        label: _('Preview of the app grid'),
        keys: ['app-grid-layout', 'app-grid-columns', 'app-grid-rows', 'app-grid-folders-enabled'],
        draw: (cr, _screen, width, height, _pointer, icons) => drawAppGrid(cr, {x: 0, y: 0, width, height}, appGridSize(settings), icons),
    });
}

export function appGridSize(settings) {
    const size = settings.get_string('app-grid-layout') === 'custom'
        ? {columns: settings.get_int('app-grid-columns'), rows: settings.get_int('app-grid-rows')}
        : AUTOMATIC_GRID;
    return {...size, folders: settings.get_boolean('app-grid-folders-enabled')};
}

export function addAppGridGroup(page, settings, connectSettings) {
    const preview = addAppGridPreview(page, settings, connectSettings);
    const banner = addPageBanner(page.page);
    const card = addCardGroup(page, {title: _('Grid')});
    const layoutRow = addToggleChoiceRow(card, settings, {
        key: 'app-grid-layout',
        title: _('Layout'),
        choices: [
            {value: 'auto', label: _('Automatic')},
            {value: 'custom', label: _('Custom')},
        ],
    }, connectSettings);
    layoutRow.tooltip_text = _('Columns and rows of the GNOME app grid in every mode');
    addIcon(layoutRow, 'view-app-grid-symbolic');
    const columnsRow = addSpinRow(card, settings, {
        key: 'app-grid-columns',
        title: _('Columns'),
        lower: 2,
        upper: 12,
    }, connectSettings);
    columnsRow.tooltip_text = _('Applications across each page');
    addIcon(columnsRow, 'view-dual-symbolic');
    const rowsRow = addSpinRow(card, settings, {
        key: 'app-grid-rows',
        title: _('Rows'),
        lower: 2,
        upper: 10,
    }, connectSettings);
    rowsRow.tooltip_text = _('Applications down each page');
    addIcon(rowsRow, 'view-continuous-symbolic');
    const sortRow = createSwitchRow(settings, {
        key: 'app-grid-sort-alphabetically',
        title: _('Sort Alphabetically'),
    }, connectSettings);
    sortRow.tooltip_text = _('Keep apps in alphabetical order; your own arrangement returns when this is turned off');
    card.add(addIcon(sortRow, 'view-sort-ascending-symbolic'));
    const foldersRow = createSwitchRow(settings, {
        key: 'app-grid-folders-enabled',
        title: _('Folders'),
    }, connectSettings);
    foldersRow.tooltip_text = _('Group apps into folders; when off, apps from folders show as normal icons and the folders are kept');
    card.add(addIcon(foldersRow, 'folder-symbolic'));
    const shellSettings = new Gio.Settings({schema_id: 'org.gnome.shell'});
    const syncRows = () => {
        const available = !extensionEnabled(shellSettings, V_SHELL_UUID);
        const custom = settings.get_string('app-grid-layout') === 'custom';
        banner.show(available ? '' : _('Managed by V-Shell'));
        preview.opacity = available ? 1 : 0.5;
        setUnavailableReason(card.group, available ? '' : _('Turn V-Shell off to use these settings'));
        columnsRow.visible = custom;
        rowsRow.visible = custom;
    };
    connectSettings(settings, 'changed::app-grid-layout', syncRows);
    connectSettings(shellSettings, 'changed::enabled-extensions', syncRows);
    connectSettings(shellSettings, 'changed::disabled-extensions', syncRows);
    syncRows();
}
