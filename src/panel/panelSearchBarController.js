// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2026 sultech

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as ShellEntry from 'resource:///org/gnome/shell/ui/shellEntry.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import {showScreenshotUI} from 'resource:///org/gnome/shell/ui/screenshot.js';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {panelArrowSide, syncMenuArrowSide} from './panelMenuPositioner.js';
import {closePopupMenu, openPopupMenu} from '../popupMenuUtils.js';
import {panelIsVertical} from '../shared/panelPositionUtils.js';
import {panelUsesLightTheme} from '../themeUtils.js';
import {appShouldShow} from '../startMenu/startMenuAppModel.js';
import {StartMenuSearchController} from '../startMenu/startMenuSearchController.js';
import {GoogleWebSearch, openGoogleSearch} from '../startMenu/googleWebSearch.js';

const WIN11_MENU_WIDTH = 640;
const WIN11_MENU_HEIGHT = 610;
const WIN10_MENU_WIDTH = 688;
const WIN10_MENU_HEIGHT = 640;
const MENU_MIN_WIDTH = 420;
const WIN10_MIN_WIDTH = 480;
const MENU_MIN_HEIGHT = 420;
const MENU_MONITOR_MARGIN = 96;
const MAX_TOP_APPS = 10;
const MAX_DESKTOP_ACTIONS = 4;

const SEARCH_FILTERS = [
    {id: 'all', label: () => _('All')},
    {id: 'apps', label: () => _('Apps')},
    {id: 'documents', label: () => _('Documents')},
    {id: 'web', label: () => _('Web')},
    {id: 'settings', label: () => _('Settings')},
    {id: 'folders', label: () => _('Folders')},
    {id: 'photos', label: () => _('Photos')},
];

const PHOTO_EXTENSIONS = /\.(png|jpe?g|webp|gif|svg|bmp|avif|tiff?|heic)$/i;
const DOCUMENT_EXTENSIONS = /\.(txt|md|pdf|docx?|odt|rtf|xlsx?|ods|csv|pptx?|odp|json|xml|html?|js|ts|py|sh|c|cpp|h|rs|go|java)$/i;

function classifyResult(result) {
    const providerId = result.provider?.id ?? '';
    const lowerId = (result.id ?? '').toLowerCase();
    const lowerName = (result.name ?? '').toLowerCase();
    const lowerDesc = (result.description ?? '').toLowerCase();

    if (providerId === 'applications' || result.app)
        return {category: 'apps', subtitle: _('App')};
    if (providerId.includes('settings') || providerId.includes('control-center') ||
        lowerId.includes('gnome-control-center') || lowerDesc.includes('settings'))
        return {category: 'settings', subtitle: _('Setting')};
    if (PHOTO_EXTENSIONS.test(lowerName) || PHOTO_EXTENSIONS.test(lowerId))
        return {category: 'photos', subtitle: _('Photo')};
    if (lowerDesc.includes('folder') || lowerId.endsWith('/'))
        return {category: 'folders', subtitle: _('Folder')};
    if (DOCUMENT_EXTENSIONS.test(lowerName) || DOCUMENT_EXTENSIONS.test(lowerId) ||
        providerId.includes('nautilus') || providerId.includes('files'))
        return {category: 'documents', subtitle: _('Document')};

    return {category: 'documents', subtitle: result.provider?.appInfo?.get_name?.() ?? _('Result')};
}

export class PanelSearchBarController {
    constructor(settings) {
        this._settings = settings;
        this._searchController = new StartMenuSearchController();
        this._googleSearch = new GoogleWebSearch();
        this._menuManager = null;
        this._firstLocalResult = null;
        this._activeFilter = 'all';
        this._lastQuery = '';
        this._lastGroups = [];
        this._lastComplete = true;
        this._lastWebSuggestions = [];
        this._lastWebLoading = false;
        this._lastInstantAnswer = null;
        this._selectedKey = null;
        this._rowButtons = new Map();
        this._filterButtons = new Map();

        const win10IconsDir = Gio.File.new_for_uri(import.meta.url)
            .get_parent()
            .get_parent()
            .get_parent()
            .get_child('icons')
            .get_child('taskbar')
            .get_child('win10');
        this._win10SearchDarkGIcon = new Gio.FileIcon({
            file: win10IconsDir.get_child('search-dark.svg'),
        });
        this._win10SearchLightGIcon = new Gio.FileIcon({
            file: win10IconsDir.get_child('search-light.svg'),
        });

        this._pillContent = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-search-pill-content',
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._pillIcon = new St.Icon({
            style_class: 'simple-taskbar-win11-search-pill-icon',
            icon_name: 'system-search-symbolic',
            icon_size: 15,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._pillLabel = new St.Label({
            style_class: 'simple-taskbar-win11-search-pill-label',
            text: _('Search'),
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._taskbarEntry = new St.Entry({
            style_class: 'simple-taskbar-win10-taskbar-entry',
            hint_text: _('Type here to search'),
            can_focus: true,
            track_hover: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._wireSearchEntry(this._taskbarEntry);
        this._taskbarEntry.clutter_text.connect('button-press-event', () => {
            if (!this._menu?.isOpen) {
                this.open();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._pillContent.add_child(this._pillIcon);
        this._pillContent.add_child(this._pillLabel);
        this._pillContent.add_child(this._taskbarEntry);

        this.actor = new St.Button({
            style_class: 'simple-taskbar-win11-search-pill',
            reactive: true,
            can_focus: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
            accessible_name: _('Search'),
            child: this._pillContent,
        });
        this.actor.connect('clicked', () => this.toggle());

        this._createMenu();
    }

    enable() {
        for (const key of [
            'windows-10-theme-enabled',
            'windows-11-theme-enabled',
            'windows-xp-theme-enabled',
            'windows-11-search-bar-visible',
            'panel-position',
        ]) {
            this._settings.connectObject(
                `changed::${key}`,
                () => this.sync(),
                this
            );
        }
        for (const key of [
            'start-menu-theme',
            'start-menu-follow-panel-theme',
            'panel-theme-follow-system',
            'panel-theme',
            'windows-10-theme-enabled',
            'windows-11-theme-enabled',
        ]) {
            this._settings.connectObject(
                `changed::${key}`,
                () => this.syncTheme(),
                this
            );
        }
        Main.panel.connectObject(
            'notify::style-class',
            () => this.syncTheme(),
            this
        );
        St.ThemeContext.get_for_stage(global.stage).connectObject(
            'changed',
            () => this.syncTheme(),
            this
        );
        St.Settings.get().connectObject(
            'notify::color-scheme',
            () => this.syncTheme(),
            this
        );
        this.syncTheme();
        this.sync();
    }

    sync() {
        if (!this.actor)
            return;

        const win10 = this._settings.get_boolean('windows-10-theme-enabled');
        const win11 = this._settings.get_boolean('windows-11-theme-enabled');
        const winXp = this._settings.get_boolean('windows-xp-theme-enabled');
        const visible = !panelIsVertical(this._settings) &&
            !winXp &&
            (win10 || win11) &&
            this._settings.get_boolean('windows-11-search-bar-visible');
        this.actor.visible = visible;

        if (win10) {
            this.actor.add_style_class_name('simple-taskbar-win10-search-box');
            this._menu?.actor.add_style_class_name('simple-taskbar-win10-layout');
            this.actor.y_align = Clutter.ActorAlign.FILL;
            this.actor.y_expand = true;
            this._pillIcon.icon_size = 18;
        } else {
            this.actor.remove_style_class_name('simple-taskbar-win10-search-box');
            this._menu?.actor.remove_style_class_name('simple-taskbar-win10-layout');
            this.actor.y_align = Clutter.ActorAlign.CENTER;
            this.actor.y_expand = false;
            this._pillIcon.icon_size = 15;
        }
        this._pillLabel.visible = !win10;
        this._taskbarEntry.visible = win10;
        if (this._entry)
            this._entry.visible = !win10;
        this.syncTheme();

        if (!visible)
            this.close(false);
    }

    syncTheme() {
        if (!this._menu)
            return;

        const panelLight = panelUsesLightTheme(this._settings);
        const win10 = this._settings.get_boolean('windows-10-theme-enabled');
        if (this._pillIcon) {
            if (win10) {
                this._pillIcon.icon_name = null;
                this._pillIcon.gicon = panelLight
                    ? this._win10SearchLightGIcon
                    : this._win10SearchDarkGIcon;
            } else {
                this._pillIcon.gicon = null;
                this._pillIcon.icon_name = 'system-search-symbolic';
            }
        }
        if (panelLight) {
            this.actor.add_style_class_name('simple-taskbar-win11-search-pill-light');
            this.actor.remove_style_class_name('simple-taskbar-win11-search-pill-dark');
        } else {
            this.actor.add_style_class_name('simple-taskbar-win11-search-pill-dark');
            this.actor.remove_style_class_name('simple-taskbar-win11-search-pill-light');
        }

        const theme = this._effectiveTheme();
        const actor = this._menu.actor;
        actor.remove_style_class_name('simple-taskbar-windows-start-dark');
        actor.remove_style_class_name('simple-taskbar-windows-start-light');
        actor.remove_style_class_name('simple-taskbar-windows-start-shell');
        if (theme === 'dark')
            actor.add_style_class_name('simple-taskbar-windows-start-dark');
        else if (theme === 'light')
            actor.add_style_class_name('simple-taskbar-windows-start-light');
        else
            actor.add_style_class_name('simple-taskbar-windows-start-shell');

        const entryStyle = theme === 'light'
            ? 'color: #18191b;'
            : theme === 'dark'
                ? 'color: #f6f6f6;'
                : null;
        this._entry?.set_style(entryStyle);
        this._taskbarEntry?.set_style(
            panelLight ? 'color: #18191b;' : 'color: #f4f4f4;'
        );
    }

    _activeEntry() {
        return this._settings?.get_boolean('windows-10-theme-enabled')
            ? this._taskbarEntry
            : this._entry;
    }

    _wireSearchEntry(entry, clearIcon = null) {
        ShellEntry.addContextMenu(entry);
        entry.clutter_text.connect('text-changed', () => {
            const text = entry.get_text();
            if (clearIcon)
                entry.set_secondary_icon(text ? clearIcon : null);
            if (entry === this._activeEntry())
                this._onQueryChanged(text);
        });
        if (clearIcon) {
            entry.connect('secondary-icon-clicked', () => {
                entry.set_text('');
                entry.grab_key_focus();
            });
        }
        entry.clutter_text.connect('activate', () => {
            if (this._firstLocalResult) {
                this._activateLocalResult(this._firstLocalResult);
                return;
            }
            const query = entry.get_text().trim();
            if (query) {
                this.close();
                openGoogleSearch(query);
            }
        });
        entry.connect('key-press-event', (_actor, event) => {
            if (event.get_key_symbol() === Clutter.KEY_Escape) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    toggle() {
        if (this._menu.isOpen)
            this.close();
        else
            this.open();
    }

    open() {
        const entry = this._activeEntry();
        entry.set_text('');
        this._activeFilter = 'all';
        this._syncFilterButtons();
        this._showIdleView();
        this._updateSize();
        syncMenuArrowSide(this._menu, this._settings);
        this._syncPositionSource();
        openPopupMenu(this._menu);
        this._syncPositionSource();
        if (this._menu.isOpen)
            entry.grab_key_focus();
    }

    _syncPositionSource() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || !this._menu)
            return;

        const win10 = this._settings.get_boolean('windows-10-theme-enabled');
        const panelBox = Main.layoutManager.panelBox;
        const panelY = panelBox?.y ?? monitor.y;
        const panelHeight = Math.max(1, Math.round(Main.panel.height));
        const sourceX = win10
            ? monitor.x
            : Math.round(monitor.x + monitor.width / 2);
        const alignment = win10 ? 0.0 : 0.5;

        Main.layoutManager.setDummyCursorGeometry(
            sourceX,
            Math.round(panelY),
            1,
            panelHeight
        );
        const dummy = Main.layoutManager.dummyCursor;
        this._menu.sourceActor = dummy;
        this._menu.focusActor = dummy;
        this._menu._arrowAlignment = alignment;
        this._menu._boxPointer.setSourceAlignment(alignment);
        this._menu._boxPointer.setPosition(dummy, alignment);
    }

    close(animate = true) {
        this._searchController.cancel();
        this._googleSearch.cancel();
        if (this._menu?.isOpen)
            closePopupMenu(this._menu, animate);
    }

    destroy() {
        this.close(false);
        Main.panel.disconnectObject(this);
        St.ThemeContext.get_for_stage(global.stage).disconnectObject(this);
        St.Settings.get().disconnectObject(this);
        this._settings?.disconnectObject(this);
        this._settings = null;
        this._searchController?.destroy();
        this._searchController = null;
        this._googleSearch?.destroy();
        this._googleSearch = null;
        this._menu?.destroy();
        this._menu = null;
        this._menuManager = null;
        this.actor?.get_parent()?.remove_child(this.actor);
        this.actor?.destroy();
        this.actor = null;
        this._root = null;
        this._entry = null;
        this._taskbarEntry = null;
        this._filterBar = null;
        this._filterScroll = null;
        this._body = null;
        this._resultsScroll = null;
        this._resultsColumn = null;
        this._previewPane = null;
        this._firstLocalResult = null;
        this._rowButtons.clear();
        this._filterButtons.clear();
    }

    _effectiveTheme() {
        if (!this._settings.get_boolean('start-menu-follow-panel-theme'))
            return this._settings.get_string('start-menu-theme');

        return panelUsesLightTheme(this._settings) ? 'light' : 'dark';
    }

    _createMenu() {
        this._menu = new PopupMenu.PopupMenu(
            this.actor,
            0.5,
            panelArrowSide(this._settings)
        );
        this._menu.actor.add_style_class_name(
            'simple-taskbar-windows-start-menu simple-taskbar-win11-search-panel'
        );
        this._menu.actor.hide();
        this._menu.connect('open-state-changed', (_menu, isOpen) => {
            if (!isOpen)
                this._taskbarEntry?.set_text('');
        });
        Main.uiGroup.add_child(this._menu.actor);
        this._menuManager = new PopupMenu.PopupMenuManager(this.actor);
        this._menuManager.addMenu(this._menu);

        const section = new PopupMenu.PopupMenuSection();
        this._menu.addMenuItem(section);

        this._root = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-search-root',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
        });
        section.actor.add_child(this._root);

        this._entry = new St.Entry({
            style_class: 'simple-taskbar-windows-start-search simple-taskbar-win11-search-entry',
            hint_text: _('Type here to search apps, files, or web'),
            can_focus: true,
            track_hover: true,
            x_expand: true,
        });
        this._entry.set_primary_icon(new St.Icon({
            icon_name: 'system-search-symbolic',
            style_class: 'simple-taskbar-windows-start-search-icon',
        }));
        const clearIcon = new St.Icon({
            icon_name: 'edit-clear-symbolic',
            style_class: 'simple-taskbar-windows-start-search-icon',
        });
        this._wireSearchEntry(this._entry, clearIcon);
        this._root.add_child(this._entry);

        this._filterBar = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-search-filters',
            y_align: Clutter.ActorAlign.CENTER,
        });
        for (const filter of SEARCH_FILTERS) {
            const btn = new St.Button({
                style_class: 'simple-taskbar-win11-search-filter-pill',
                label: filter.label(),
                reactive: true,
                can_focus: true,
                track_hover: true,
            });
            btn.connect('clicked', () => {
                if (this._activeFilter === filter.id)
                    return;
                this._activeFilter = filter.id;
                this._syncFilterButtons();
                if (this._lastQuery)
                    this._renderFilteredResults();
                else
                    this._showIdleView();
            });
            this._filterButtons.set(filter.id, btn);
            this._filterBar.add_child(btn);
        }
        this._filterScroll = new St.ScrollView({
            style_class: 'simple-taskbar-win11-search-filters-scroll',
            hscrollbar_policy: St.PolicyType.EXTERNAL,
            vscrollbar_policy: St.PolicyType.NEVER,
            overlay_scrollbars: true,
            x_expand: true,
        });
        this._filterScroll.add_child(this._filterBar);
        this._root.add_child(this._filterScroll);

        this._body = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-search-columns',
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.FILL,
        });

        this._resultsScroll = new St.ScrollView({
            style_class: 'simple-taskbar-win11-search-scroll simple-taskbar-win11-search-results-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            x_expand: false,
            y_expand: true,
        });
        this._resultsColumn = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-search-column',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
        });
        this._resultsScroll.add_child(this._resultsColumn);

        this._previewPane = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-search-preview',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.FILL,
        });

        this._body.add_child(this._resultsScroll);
        this._body.add_child(this._previewPane);
        this._root.add_child(this._body);
        this._syncFilterButtons();
    }

    _syncFilterButtons() {
        for (const [id, btn] of this._filterButtons) {
            if (id === this._activeFilter)
                btn.add_style_class_name('simple-taskbar-win11-search-filter-pill-active');
            else
                btn.remove_style_class_name('simple-taskbar-win11-search-filter-pill-active');
        }
    }

    _updateSize() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;

        const win10 = this._settings.get_boolean('windows-10-theme-enabled');
        const targetWidth = win10 ? WIN10_MENU_WIDTH : WIN11_MENU_WIDTH;
        const minWidth = win10 ? WIN10_MIN_WIDTH : MENU_MIN_WIDTH;
        const targetHeight = win10 ? WIN10_MENU_HEIGHT : WIN11_MENU_HEIGHT;

        const width = Math.min(targetWidth, Math.max(minWidth, monitor.width - 32));
        const height = Math.min(targetHeight, Math.max(MENU_MIN_HEIGHT, monitor.height - MENU_MONITOR_MARGIN));
        const leftWidth = Math.round(width * 0.44);
        this._root.set_style(`width: ${width}px; height: ${height}px;`);
        this._resultsScroll.set_style(`width: ${leftWidth}px;`);
    }

    _clearResults() {
        this._rowButtons.clear();
        for (const child of this._resultsColumn.get_children())
            child.destroy();
    }

    _clearPreview() {
        for (const child of this._previewPane.get_children())
            child.destroy();
    }

    _showIdleView() {
        this._searchController.cancel();
        this._googleSearch.cancel();
        this._lastQuery = '';
        this._lastGroups = [];
        this._lastComplete = true;
        this._lastWebSuggestions = [];
        this._lastWebLoading = false;
        this._lastInstantAnswer = null;
        this._firstLocalResult = null;
        this._selectedKey = null;
        this._clearResults();

        const topApps = Shell.AppUsage.get_default()
            .get_most_used()
            .filter(appShouldShow)
            .slice(0, MAX_TOP_APPS);

        const entries = topApps.map(app => ({
            key: `app:${app.get_id()}`,
            name: app.get_name(),
            subtitle: _('App'),
            category: 'apps',
            createIcon: size => app.create_icon_texture(size),
            activate: () => {
                this.close();
                app.open_new_window(-1);
            },
            app,
        }));

        if (entries.length === 0) {
            this._resultsColumn.add_child(new St.Label({
                style_class: 'simple-taskbar-win11-search-hint',
                text: _('Start typing to search your apps, files, and web'),
            }));
            this._clearPreview();
            return;
        }

        const [best, ...rest] = entries;
        this._firstLocalResult = {app: best.app, provider: {id: 'applications'}, id: best.app.get_id()};
        this._resultsColumn.add_child(new St.Label({
            style_class: 'simple-taskbar-windows-start-section-heading',
            text: _('Top apps'),
            x_align: Clutter.ActorAlign.START,
        }));
        for (let i = 0; i < entries.length; i++)
            this._resultsColumn.add_child(this._createEntryButton(entries[i], i === 0));

        this._selectEntry(best);
        void rest;
    }

    _onQueryChanged(query) {
        const trimmed = query.trim();
        if (!trimmed) {
            this._showIdleView();
            return;
        }

        this._lastQuery = trimmed;
        this._firstLocalResult = null;
        this._lastWebSuggestions = [];
        this._lastWebLoading = true;
        this._lastInstantAnswer = null;
        this._googleSearch.cancel();

        this._searchController.search(trimmed, (groups, complete) => {
            this._lastGroups = groups;
            this._lastComplete = complete;
            this._renderFilteredResults();
        });
        this._googleSearch.search(trimmed, (suggestions, loading, instantAnswer = null) => {
            this._lastWebSuggestions = suggestions ?? [];
            this._lastWebLoading = loading;
            this._lastInstantAnswer = instantAnswer;
            this._renderFilteredResults();
        });
    }

    _buildLocalEntries() {
        const entries = [];
        for (const group of this._lastGroups) {
            for (const result of group.results) {
                const {category, subtitle} = classifyResult(result);
                entries.push({
                    key: `local:${result.provider?.id ?? ''}:${result.id}`,
                    name: result.name,
                    subtitle,
                    category,
                    groupName: group.name,
                    result,
                    app: result.app ?? null,
                    createIcon: size => result.meta.createIcon(size) ?? new St.Icon({
                        icon_name: 'system-search-symbolic',
                        icon_size: size,
                    }),
                    activate: () => this._activateLocalResult(result),
                });
            }
        }
        return entries;
    }

    _buildWebEntries() {
        const query = this._lastQuery;
        if (!query)
            return [];

        const entries = [];
        if (this._lastInstantAnswer) {
            const answer = this._lastInstantAnswer;
            entries.push({
                key: `web-answer:${answer.url}`,
                name: answer.heading,
                subtitle: _('Web'),
                body: answer.text,
                category: 'web',
                createIcon: size => new St.Icon({
                    icon_name: 'web-browser-symbolic',
                    icon_size: size,
                }),
                activate: () => {
                    this.close();
                    Gio.AppInfo.launch_default_for_uri(answer.url, null);
                },
            });
        }
        entries.push({
            key: `web-primary:${query}`,
            name: query,
            subtitle: _('Search the web'),
            category: 'web',
            createIcon: size => new St.Icon({
                icon_name: 'system-search-symbolic',
                icon_size: size,
            }),
            activate: () => {
                this.close();
                openGoogleSearch(query);
            },
        });
        for (const suggestion of this._lastWebSuggestions.slice(0, 5)) {
            if (suggestion.toLowerCase() === query.toLowerCase())
                continue;
            entries.push({
                key: `web:${suggestion}`,
                name: suggestion,
                subtitle: _('Search the web'),
                category: 'web',
                createIcon: size => new St.Icon({
                    icon_name: 'system-search-symbolic',
                    icon_size: size,
                }),
                activate: () => {
                    this.close();
                    openGoogleSearch(suggestion);
                },
            });
        }
        return entries;
    }

    _renderFilteredResults() {
        const filter = this._activeFilter;
        const localEntries = this._buildLocalEntries();
        const webEntries = this._buildWebEntries();

        const filteredLocal = filter === 'all'
            ? localEntries
            : filter === 'web'
                ? []
                : localEntries.filter(e => e.category === filter);
        const filteredWeb = filter === 'all' || filter === 'web'
            ? webEntries
            : [];

        const allVisible = [...filteredLocal, ...filteredWeb];
        this._clearResults();
        this._firstLocalResult = filteredLocal[0]?.result ?? null;

        if (allVisible.length === 0) {
            this._resultsColumn.add_child(new St.Label({
                style_class: 'simple-taskbar-win11-search-hint',
                text: this._lastComplete && !this._lastWebLoading
                    ? _('No matching results')
                    : _('Searching…'),
            }));
            this._clearPreview();
            return;
        }

        const best = allVisible[0];
        this._resultsColumn.add_child(new St.Label({
            style_class: 'simple-taskbar-windows-start-section-heading',
            text: _('Best match'),
            x_align: Clutter.ActorAlign.START,
        }));
        this._resultsColumn.add_child(this._createEntryButton(best, true));

        const sections = [
            {title: _('Apps'), items: filteredLocal.filter(e => e !== best && e.category === 'apps')},
            {title: _('Search the web'), items: filteredWeb.filter(e => e !== best)},
            {title: _('Settings'), items: filteredLocal.filter(e => e !== best && e.category === 'settings')},
            {title: _('Documents'), items: filteredLocal.filter(e => e !== best && e.category === 'documents')},
            {title: _('Folders'), items: filteredLocal.filter(e => e !== best && e.category === 'folders')},
            {title: _('Photos'), items: filteredLocal.filter(e => e !== best && e.category === 'photos')},
        ];

        for (const section of sections) {
            if (section.items.length === 0)
                continue;
            this._resultsColumn.add_child(new St.Label({
                style_class: 'simple-taskbar-windows-start-section-heading',
                text: section.title,
                x_align: Clutter.ActorAlign.START,
            }));
            for (const item of section.items)
                this._resultsColumn.add_child(this._createEntryButton(item, false));
        }

        const retained = allVisible.find(e => e.key === this._selectedKey) ?? best;
        this._selectEntry(retained);
    }

    _createEntryButton(entry, isBestMatch) {
        const icon = entry.createIcon(isBestMatch ? 28 : 20);
        const textBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const title = new St.Label({
            style_class: isBestMatch
                ? 'simple-taskbar-win11-search-item-title simple-taskbar-win11-search-best-title'
                : 'simple-taskbar-win11-search-item-title',
            text: entry.name,
            x_align: Clutter.ActorAlign.START,
        });
        title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        textBox.add_child(title);

        if (isBestMatch && entry.subtitle) {
            const sub = new St.Label({
                style_class: 'simple-taskbar-win11-search-item-subtitle',
                text: entry.subtitle,
                x_align: Clutter.ActorAlign.START,
            });
            sub.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            textBox.add_child(sub);
        }

        const row = new St.BoxLayout({
            style_class: isBestMatch
                ? 'simple-taskbar-win11-search-result-row simple-taskbar-win11-search-best-row'
                : 'simple-taskbar-win11-search-result-row',
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.CENTER,
        });
        if (isBestMatch) {
            row.add_child(new St.Widget({
                style_class: 'simple-taskbar-win11-search-best-indicator',
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }
        row.add_child(new St.Bin({
            child: icon,
            width: isBestMatch ? 32 : 24,
            height: isBestMatch ? 32 : 24,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        row.add_child(textBox);
        if (!isBestMatch) {
            row.add_child(new St.Icon({
                icon_name: 'go-next-symbolic',
                icon_size: 14,
                style_class: 'simple-taskbar-win11-search-chevron',
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }

        const btn = new St.Button({
            style_class: isBestMatch
                ? 'simple-taskbar-windows-start-app-list-button simple-taskbar-win11-search-best-btn'
                : 'simple-taskbar-windows-start-app-list-button simple-taskbar-win11-search-item-btn',
            reactive: true,
            can_focus: true,
            track_hover: true,
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            child: row,
        });
        btn.connect('clicked', () => entry.activate());
        btn.connect('notify::hover', () => {
            if (btn.hover)
                this._selectEntry(entry);
        });
        btn.connect('key-focus-in', () => this._selectEntry(entry));
        this._rowButtons.set(entry.key, btn);
        return btn;
    }

    _selectEntry(entry) {
        this._selectedKey = entry.key;
        for (const [key, btn] of this._rowButtons) {
            if (key === entry.key)
                btn.add_style_class_name('simple-taskbar-win11-search-item-selected');
            else
                btn.remove_style_class_name('simple-taskbar-win11-search-item-selected');
        }
        this._renderPreview(entry);
    }

    _renderPreview(entry) {
        this._clearPreview();

        const header = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-search-preview-header',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
        });
        header.add_child(new St.Bin({
            child: entry.createIcon(64),
            width: 72,
            height: 72,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        const title = new St.Label({
            style_class: 'simple-taskbar-win11-search-preview-title',
            text: entry.name,
            x_align: Clutter.ActorAlign.CENTER,
        });
        title.clutter_text.set({
            ellipsize: Pango.EllipsizeMode.END,
            line_wrap: true,
            line_wrap_mode: Pango.WrapMode.WORD_CHAR,
        });
        header.add_child(title);

        if (entry.subtitle) {
            header.add_child(new St.Label({
                style_class: 'simple-taskbar-win11-search-preview-subtitle',
                text: entry.subtitle,
                x_align: Clutter.ActorAlign.CENTER,
            }));
        }
        this._previewPane.add_child(header);

        this._previewPane.add_child(new St.Widget({
            style_class: 'simple-taskbar-win11-search-preview-divider',
            x_expand: true,
        }));

        if (entry.body) {
            const body = new St.Label({
                style_class: 'simple-taskbar-win11-search-answer-body',
                text: entry.body,
                x_expand: true,
            });
            body.clutter_text.set({
                line_wrap: true,
                line_wrap_mode: Pango.WrapMode.WORD_CHAR,
                ellipsize: Pango.EllipsizeMode.END,
            });
            this._previewPane.add_child(body);
        }

        const actions = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-search-preview-actions',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });

        actions.add_child(this._createPreviewActionButton(
            entry.category === 'web' ? 'web-browser-symbolic' : 'window-new-symbolic',
            entry.category === 'web' ? _('Open in browser') : _('Open'),
            () => entry.activate()
        ));

        const appInfo = entry.app?.get_app_info?.() ?? null;
        if (appInfo && typeof appInfo.list_actions === 'function') {
            for (const actionId of appInfo.list_actions().slice(0, MAX_DESKTOP_ACTIONS)) {
                const actionLabel = appInfo.get_action_name(actionId);
                if (!actionLabel)
                    continue;
                actions.add_child(this._createPreviewActionButton(
                    'application-x-executable-symbolic',
                    actionLabel,
                    () => {
                        this.close();
                        appInfo.launch_action(actionId, global.create_app_launch_context(0, -1));
                    }
                ));
            }
        }

        this._previewPane.add_child(actions);
    }

    _createPreviewActionButton(iconName, labelText, onClicked) {
        const box = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-search-preview-action-row',
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(new St.Icon({
            icon_name: iconName,
            icon_size: 16,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        const label = new St.Label({
            text: labelText,
            y_align: Clutter.ActorAlign.CENTER,
        });
        label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        box.add_child(label);

        const btn = new St.Button({
            style_class: 'simple-taskbar-win11-search-preview-action',
            reactive: true,
            can_focus: true,
            track_hover: true,
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            child: box,
        });
        btn.connect('clicked', onClicked);
        return btn;
    }

    _activateLocalResult(result) {
        const isScreenshot = result.id === 'open-screenshot-ui';
        const isSystemAction = result.provider.id === 'applications' &&
            !result.id.endsWith('.desktop');
        this.close(!isScreenshot);
        if (isScreenshot) {
            showScreenshotUI();
        } else if (isSystemAction) {
            SystemActions.getDefault().activateAction(result.id);
        } else if (result.provider.appInfo) {
            result.provider.activateResult(result.id, result.terms);
        } else if (result.app) {
            result.app.open_new_window(-1);
        }
    }
}
