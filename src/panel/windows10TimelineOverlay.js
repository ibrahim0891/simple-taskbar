// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2026 sultech

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

const MAX_RECENT_ITEMS = 36;
const MAX_COLUMNS = 4;
const CARD_WIDTH = 248;
const PREVIEW_HEIGHT = 140;
const CARD_GAP = 16;

function formatRelativeTime(timestampSec) {
    const dt = GLib.DateTime.new_from_unix_local(timestampSec);
    return dt ? dt.format('%H:%M') : '';
}

function timelineBucketForTimestamp(timestampSec, nowSec) {
    const dt = GLib.DateTime.new_from_unix_local(timestampSec);
    const now = GLib.DateTime.new_from_unix_local(nowSec);
    if (!dt || !now)
        return _('Earlier');

    const [y, m, d] = [dt.get_year(), dt.get_month(), dt.get_day_of_month()];
    const [ny, nm, nd] = [now.get_year(), now.get_month(), now.get_day_of_month()];
    if (y === ny && m === nm && d === nd)
        return _('Earlier Today');

    const yesterday = now.add_days(-1);
    if (
        yesterday &&
        y === yesterday.get_year() &&
        m === yesterday.get_month() &&
        d === yesterday.get_day_of_month()
    )
        return _('Yesterday');

    return _('Earlier');
}

function readRecentActivityGroups() {
    const path = GLib.build_filenamev([GLib.get_user_data_dir(), 'recently-used.xbel']);
    const bookmarkFile = new GLib.BookmarkFile();
    try {
        bookmarkFile.load_from_file(path);
    } catch {
        return [];
    }

    const uris = bookmarkFile.get_uris();
    const entries = [];
    for (const uri of uris) {
        try {
            const modified = bookmarkFile.get_modified_date_time(uri);
            const timestampSec = modified ? modified.to_unix() : 0;
            const mimeType = bookmarkFile.get_mime_type(uri) || 'application/octet-stream';
            const apps = bookmarkFile.get_applications(uri);
            const appName = apps?.length ? apps[0] : '';
            const basename = GLib.path_get_basename(
                GLib.filename_from_uri(uri)[0] || uri
            );
            entries.push({
                uri,
                title: basename || uri,
                mimeType,
                appName,
                timestampSec,
            });
        } catch {
            // Skip malformed bookmark entries.
        }
    }

    entries.sort((a, b) => b.timestampSec - a.timestampSec);
    const trimmed = entries.slice(0, MAX_RECENT_ITEMS);
    const nowSec = Math.floor(Date.now() / 1000);
    const groups = new Map();
    for (const entry of trimmed) {
        const label = timelineBucketForTimestamp(entry.timestampSec, nowSec);
        if (!groups.has(label))
            groups.set(label, []);
        groups.get(label).push(entry);
    }

    return [...groups.entries()].map(([label, items]) => ({label, items}));
}

function buildGridRows(widgets, columns = MAX_COLUMNS) {
    const container = new St.BoxLayout({
        style_class: 'simple-taskbar-win10-timeline-grid',
        orientation: Clutter.Orientation.VERTICAL,
    });
    for (let i = 0; i < widgets.length; i += columns) {
        const row = new St.BoxLayout({
            style_class: 'simple-taskbar-win10-timeline-row',
        });
        for (const widget of widgets.slice(i, i + columns))
            row.add_child(widget);
        container.add_child(row);
    }
    return container;
}

export class Windows10TimelineOverlay {
    constructor({onVisibilityChanged = null} = {}) {
        this._onVisibilityChanged = onVisibilityChanged;
        this._overlay = null;
        this._modalGrab = null;
        this._scrollView = null;
        this._sectionsBox = null;
        this._desktopsBar = null;
        this._railBox = null;
        this._sectionActors = new Map();
    }

    get visible() {
        return this._overlay !== null;
    }

    toggle() {
        if (this.visible)
            this.close();
        else
            this.open();
    }

    open() {
        if (this.visible)
            return;

        const monitor = Main.layoutManager.currentMonitor ?? Main.layoutManager.primaryMonitor;
        this._overlay = new St.Widget({
            style_class: 'simple-taskbar-win10-timeline-backdrop',
            reactive: true,
            can_focus: true,
            layout_manager: new Clutter.BinLayout(),
            x: monitor.x,
            y: monitor.y,
            width: monitor.width,
            height: monitor.height,
        });

        this._overlay.connect('button-press-event', (_actor, event) => {
            if (event.get_source() === this._overlay) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._overlay.connect('key-press-event', (_actor, event) => {
            if (event.get_key_symbol() === Clutter.KEY_Escape) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        const shell = new St.BoxLayout({
            style_class: 'simple-taskbar-win10-timeline-shell',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
        });

        this._desktopsBar = new St.BoxLayout({
            style_class: 'simple-taskbar-win10-timeline-desktops',
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER,
        });
        shell.add_child(this._desktopsBar);

        const body = new St.BoxLayout({
            style_class: 'simple-taskbar-win10-timeline-body',
            x_expand: true,
            y_expand: true,
        });

        this._scrollView = new St.ScrollView({
            style_class: 'simple-taskbar-win10-timeline-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            x_expand: true,
            y_expand: true,
        });
        this._sectionsBox = new St.BoxLayout({
            style_class: 'simple-taskbar-win10-timeline-sections',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this._scrollView.set_child(this._sectionsBox);

        this._railBox = new St.BoxLayout({
            style_class: 'simple-taskbar-win10-timeline-rail',
            orientation: Clutter.Orientation.VERTICAL,
            y_align: Clutter.ActorAlign.START,
        });

        body.add_child(this._scrollView);
        body.add_child(this._railBox);
        shell.add_child(body);
        this._overlay.add_child(shell);

        Main.layoutManager.uiGroup.add_child(this._overlay);
        this._modalGrab = Main.pushModal(this._overlay, {
            actionMode: Shell.ActionMode.SYSTEM_MODAL,
        });
        this._overlay.grab_key_focus();

        this._renderDesktops();
        this._renderTimeline();
        this._onVisibilityChanged?.(true);
    }

    close() {
        if (!this._overlay)
            return;

        if (this._modalGrab) {
            Main.popModal(this._modalGrab);
            this._modalGrab = null;
        }
        this._sectionActors.clear();
        this._overlay.destroy();
        this._overlay = null;
        this._scrollView = null;
        this._sectionsBox = null;
        this._desktopsBar = null;
        this._railBox = null;
        this._onVisibilityChanged?.(false);
    }

    destroy() {
        this.close();
        this._onVisibilityChanged = null;
    }

    _renderDesktops() {
        if (!this._desktopsBar)
            return;
        this._desktopsBar.destroy_all_children();

        const workspaceManager = global.workspace_manager;
        const activeIndex = workspaceManager.get_active_workspace_index();
        const count = workspaceManager.get_n_workspaces();

        for (let i = 0; i < count; i++) {
            const workspace = workspaceManager.get_workspace_by_index(i);
            const isActive = i === activeIndex;
            const button = new St.Button({
                style_class: isActive
                    ? 'simple-taskbar-win10-desktop-pill active'
                    : 'simple-taskbar-win10-desktop-pill',
                label: _('Desktop %d').format(i + 1),
                reactive: true,
                can_focus: true,
                track_hover: true,
            });
            button.connect('clicked', () => {
                workspace.activate(global.get_current_time());
                this._renderDesktops();
                this._renderTimeline();
            });
            this._desktopsBar.add_child(button);
        }

        const addButton = new St.Button({
            style_class: 'simple-taskbar-win10-desktop-add',
            label: _('+ New desktop'),
            reactive: true,
            can_focus: true,
            track_hover: true,
        });
        addButton.connect('clicked', () => {
            workspaceManager.append_new_workspace(true, global.get_current_time());
            this._renderDesktops();
            this._renderTimeline();
        });
        this._desktopsBar.add_child(addButton);
    }

    _renderTimeline() {
        if (!this._sectionsBox || !this._railBox)
            return;
        this._sectionsBox.destroy_all_children();
        this._railBox.destroy_all_children();
        this._sectionActors.clear();

        const sections = [];
        const activeWorkspace = global.workspace_manager.get_active_workspace();
        const openWindows = global.display
            .get_tab_list(Meta.TabList.NORMAL_ALL, activeWorkspace)
            .filter(w => !w.skip_taskbar);

        const nowLabel = _('Now');
        const nowCards = openWindows.map(w => this._createWindowCard(w));
        sections.push({
            label: nowLabel,
            content: nowCards.length > 0
                ? buildGridRows(nowCards)
                : new St.Label({
                    style_class: 'simple-taskbar-win10-timeline-empty',
                    text: _('No open windows on this desktop'),
                }),
        });

        for (const group of readRecentActivityGroups()) {
            const cards = group.items.map(item => this._createRecentCard(item));
            sections.push({
                label: group.label,
                content: buildGridRows(cards),
            });
        }

        for (const section of sections) {
            const sectionBox = new St.BoxLayout({
                style_class: 'simple-taskbar-win10-timeline-section',
                orientation: Clutter.Orientation.VERTICAL,
            });
            const heading = new St.Label({
                style_class: 'simple-taskbar-win10-timeline-heading',
                text: section.label,
            });
            sectionBox.add_child(heading);
            sectionBox.add_child(section.content);
            this._sectionsBox.add_child(sectionBox);
            this._sectionActors.set(section.label, sectionBox);

            const railItem = new St.Button({
                style_class: 'simple-taskbar-win10-timeline-rail-item',
                label: section.label,
                reactive: true,
                can_focus: true,
                track_hover: true,
                x_align: Clutter.ActorAlign.START,
            });
            railItem.connect('clicked', () => this._scrollToSection(section.label));
            this._railBox.add_child(railItem);
        }
    }

    _scrollToSection(label) {
        const actor = this._sectionActors.get(label);
        const adjustment = this._scrollView?.vadjustment;
        if (!actor || !adjustment)
            return;
        adjustment.value = Math.max(0, actor.y);
    }

    _createWindowCard(window) {
        const tracker = Shell.WindowTracker.get_default();
        const app = tracker.get_window_app(window);
        const title = window.get_title() || app?.get_name() || _('Window');

        const card = new St.Button({
            style_class: 'simple-taskbar-win10-timeline-card',
            reactive: true,
            can_focus: true,
            track_hover: true,
            width: CARD_WIDTH,
        });

        const box = new St.BoxLayout({
            style_class: 'simple-taskbar-win10-timeline-card-inner',
            orientation: Clutter.Orientation.VERTICAL,
        });

        const header = new St.BoxLayout({
            style_class: 'simple-taskbar-win10-timeline-card-header',
            y_align: Clutter.ActorAlign.CENTER,
        });
        const icon = app
            ? app.create_icon_texture(16)
            : new St.Icon({icon_name: 'application-x-executable-symbolic', icon_size: 16});
        const titleLabel = new St.Label({
            style_class: 'simple-taskbar-win10-timeline-card-title',
            text: title,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        titleLabel.clutter_text.single_line_mode = true;

        const closeBtn = new St.Button({
            style_class: 'simple-taskbar-win10-timeline-close',
            child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 14}),
            reactive: true,
            can_focus: false,
            track_hover: true,
        });
        closeBtn.connect('clicked', () => {
            if (window.can_close())
                window.delete(global.get_current_time());
            this._renderTimeline();
        });

        header.add_child(icon);
        header.add_child(titleLabel);
        header.add_child(closeBtn);

        const preview = new St.Widget({
            style_class: 'simple-taskbar-win10-timeline-preview',
            layout_manager: new Clutter.BinLayout(),
            clip_to_allocation: true,
            width: CARD_WIDTH - 16,
            height: PREVIEW_HEIGHT,
        });
        const source = window.get_compositor_private();
        if (source) {
            const [sw, sh] = source.get_size();
            if (sw > 0 && sh > 0) {
                const scale = Math.min((CARD_WIDTH - 16) / sw, PREVIEW_HEIGHT / sh);
                preview.add_child(new Clutter.Clone({
                    source,
                    width: Math.max(1, Math.round(sw * scale)),
                    height: Math.max(1, Math.round(sh * scale)),
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                    x_expand: true,
                    y_expand: true,
                }));
            }
        }

        box.add_child(header);
        box.add_child(preview);
        card.set_child(box);
        card.connect('clicked', () => {
            this.close();
            Main.activateWindow(window);
        });
        return card;
    }

    _createRecentCard(item) {
        const card = new St.Button({
            style_class: 'simple-taskbar-win10-timeline-card recent',
            reactive: true,
            can_focus: true,
            track_hover: true,
            width: CARD_WIDTH,
        });

        const box = new St.BoxLayout({
            style_class: 'simple-taskbar-win10-timeline-card-inner',
            orientation: Clutter.Orientation.VERTICAL,
        });

        const header = new St.BoxLayout({
            style_class: 'simple-taskbar-win10-timeline-card-header',
            y_align: Clutter.ActorAlign.CENTER,
        });
        const gicon = Gio.content_type_get_icon(item.mimeType);
        const icon = new St.Icon({gicon, icon_size: 16});
        const subtext = item.appName
            ? `${item.appName} · ${formatRelativeTime(item.timestampSec)}`
            : formatRelativeTime(item.timestampSec);
        const metaLabel = new St.Label({
            style_class: 'simple-taskbar-win10-timeline-card-meta',
            text: subtext,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        metaLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        metaLabel.clutter_text.single_line_mode = true;
        header.add_child(icon);
        header.add_child(metaLabel);

        const body = new St.BoxLayout({
            style_class: 'simple-taskbar-win10-timeline-recent-body',
            y_align: Clutter.ActorAlign.CENTER,
            height: 76,
        });
        const bigIcon = new St.Icon({
            gicon,
            icon_size: 36,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const nameLabel = new St.Label({
            style_class: 'simple-taskbar-win10-timeline-recent-title',
            text: item.title,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        nameLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        nameLabel.clutter_text.line_wrap = true;

        body.add_child(bigIcon);
        body.add_child(nameLabel);
        box.add_child(header);
        box.add_child(body);
        card.set_child(box);

        card.connect('clicked', () => {
            this.close();
            try {
                Gio.AppInfo.launch_default_for_uri(item.uri, null);
            } catch {
                // Ignore unlaunchable URIs.
            }
        });
        return card;
    }
}
