// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2026 sultech

import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

const PREVIEW_HEIGHT = 200;
const MAX_THUMB_WIDTH = 440;
const MIN_CARD_WIDTH = 130;
const HORIZONTAL_PADDING = 160;
const CARD_GAP = 22;

function getWindowThumbnailSize(window) {
    const source = window.get_compositor_private();
    if (!source)
        return {source: null, width: 240, height: PREVIEW_HEIGHT};

    const [sw, sh] = source.get_size();
    if (sw <= 0 || sh <= 0)
        return {source, width: 240, height: PREVIEW_HEIGHT};

    const scale = Math.min(MAX_THUMB_WIDTH / sw, PREVIEW_HEIGHT / sh);
    return {
        source,
        width: Math.max(1, Math.round(sw * scale)),
        height: Math.max(1, Math.round(sh * scale)),
    };
}

export class Windows10TimelineOverlay {
    constructor({onVisibilityChanged = null} = {}) {
        this._onVisibilityChanged = onVisibilityChanged;
        this._overlay = null;
        this._modalGrab = null;
        this._scrollView = null;
        this._windowsBox = null;
        this._desktopsBar = null;
        this._availableWidth = 960;
        this._trackedWindows = [];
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
        const workArea = Main.layoutManager.getWorkAreaForMonitor(monitor.index) ?? monitor;
        this._availableWidth = Math.max(320, workArea.width - HORIZONTAL_PADDING);

        this._overlay = new St.Widget({
            style_class: 'simple-taskbar-win10-timeline-backdrop',
            reactive: true,
            can_focus: true,
            layout_manager: new Clutter.BinLayout(),
            x: workArea.x,
            y: workArea.y,
            width: workArea.width,
            height: workArea.height,
        });

        this._overlay.connect('button-press-event', (_actor, event) => {
            const [px, py] = event.get_coords();
            const outsideOverlay =
                px < workArea.x ||
                px > workArea.x + workArea.width ||
                py < workArea.y ||
                py > workArea.y + workArea.height;

            if (outsideOverlay || event.get_source() === this._overlay) {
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
        this._windowsBox = new St.BoxLayout({
            style_class: 'simple-taskbar-win10-timeline-grid',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this._scrollView.set_child(this._windowsBox);

        body.add_child(this._scrollView);
        body.add_child(this._createInactiveProgressRail());
        shell.add_child(body);
        this._overlay.add_child(shell);

        Main.layoutManager.uiGroup.add_child(this._overlay);
        this._modalGrab = Main.pushModal(this._overlay, {
            actionMode: Shell.ActionMode.SYSTEM_MODAL,
        });
        this._overlay.grab_key_focus();

        this._renderDesktops();
        this._renderWindows();
        this._onVisibilityChanged?.(true);
    }

    close() {
        if (!this._overlay)
            return;

        this._clearTrackedWindows();
        if (this._modalGrab) {
            Main.popModal(this._modalGrab);
            this._modalGrab = null;
        }
        this._overlay.destroy();
        this._overlay = null;
        this._scrollView = null;
        this._windowsBox = null;
        this._desktopsBar = null;
        this._onVisibilityChanged?.(false);
    }

    destroy() {
        this.close();
        this._onVisibilityChanged = null;
    }

    _clearTrackedWindows() {
        for (const window of this._trackedWindows)
            window.disconnectObject(this);
        this._trackedWindows = [];
    }

    _createInactiveProgressRail() {
        const rail = new St.BoxLayout({
            style_class: 'simple-taskbar-win10-timeline-rail',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: false,
            y_expand: true,
        });

        const topRow = new St.BoxLayout({
            style_class: 'simple-taskbar-win10-timeline-rail-top',
            y_align: Clutter.ActorAlign.CENTER,
            reactive: false,
        });
        topRow.add_child(new St.Label({
            style_class: 'simple-taskbar-win10-timeline-rail-now',
            text: _('Now'),
            y_align: Clutter.ActorAlign.CENTER,
        }));
        topRow.add_child(new St.Widget({
            style_class: 'simple-taskbar-win10-timeline-rail-node',
            y_align: Clutter.ActorAlign.CENTER,
        }));

        const trackWrap = new St.BoxLayout({
            style_class: 'simple-taskbar-win10-timeline-rail-track-wrap',
            x_align: Clutter.ActorAlign.END,
            y_expand: true,
            reactive: false,
        });
        trackWrap.add_child(new St.Widget({
            style_class: 'simple-taskbar-win10-timeline-rail-track',
            y_expand: true,
        }));

        rail.add_child(topRow);
        rail.add_child(trackWrap);
        return rail;
    }

    _renderDesktops() {
        if (!this._desktopsBar)
            return;
        this._desktopsBar.destroy_all_children();

        const workspaceManager = global.workspace_manager;
        const activeIndex = workspaceManager.get_active_workspace_index();
        const count = workspaceManager.get_n_workspaces();

        if (count > 1) {
            for (let i = 0; i < count; i++) {
                const workspace = workspaceManager.get_workspace_by_index(i);
                const isActive = i === activeIndex;

                const pill = new St.BoxLayout({
                    style_class: isActive
                        ? 'simple-taskbar-win10-desktop-pill active'
                        : 'simple-taskbar-win10-desktop-pill',
                    y_align: Clutter.ActorAlign.CENTER,
                });

                const switchBtn = new St.Button({
                    style_class: 'simple-taskbar-win10-desktop-label-btn',
                    label: _('Desktop %d').format(i + 1),
                    reactive: true,
                    can_focus: true,
                    track_hover: true,
                });
                switchBtn.connect('clicked', () => {
                    workspace.activate(global.get_current_time());
                    this._renderDesktops();
                    this._renderWindows();
                });

                const closeBtn = new St.Button({
                    style_class: 'simple-taskbar-win10-desktop-close',
                    child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 12}),
                    reactive: true,
                    can_focus: false,
                    track_hover: true,
                });
                closeBtn.connect('clicked', () => {
                    workspaceManager.remove_workspace(workspace, global.get_current_time());
                    this._renderDesktops();
                    this._renderWindows();
                });

                pill.add_child(switchBtn);
                pill.add_child(closeBtn);
                this._desktopsBar.add_child(pill);
            }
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
            this._renderWindows();
        });
        this._desktopsBar.add_child(addButton);
    }

    _renderWindows() {
        if (!this._windowsBox)
            return;

        this._clearTrackedWindows();
        this._windowsBox.destroy_all_children();

        const activeWorkspace = global.workspace_manager.get_active_workspace();
        const openWindows = global.display
            .get_tab_list(Meta.TabList.NORMAL_ALL, activeWorkspace)
            .filter(w => !w.skip_taskbar);

        if (openWindows.length === 0) {
            this._windowsBox.add_child(new St.Label({
                style_class: 'simple-taskbar-win10-timeline-empty',
                text: _('No open windows on this desktop'),
            }));
            return;
        }

        let currentRow = new St.BoxLayout({
            style_class: 'simple-taskbar-win10-timeline-row',
        });
        let currentRowWidth = 0;

        for (const window of openWindows) {
            window.connectObject('unmanaged', () => this._renderWindows(), this);
            this._trackedWindows.push(window);

            const {card, width} = this._createWindowCard(window);
            if (currentRowWidth > 0 && currentRowWidth + CARD_GAP + width > this._availableWidth) {
                this._windowsBox.add_child(currentRow);
                currentRow = new St.BoxLayout({
                    style_class: 'simple-taskbar-win10-timeline-row',
                });
                currentRowWidth = 0;
            }
            if (currentRowWidth > 0)
                currentRowWidth += CARD_GAP;
            currentRowWidth += width;
            currentRow.add_child(card);
        }

        if (currentRow.get_n_children() > 0)
            this._windowsBox.add_child(currentRow);
    }

    _createWindowCard(window) {
        const tracker = Shell.WindowTracker.get_default();
        const app = tracker.get_window_app(window);
        const title = window.get_title() || app?.get_name() || _('Window');
        const thumb = getWindowThumbnailSize(window);
        const cardWidth = Math.max(MIN_CARD_WIDTH, thumb.width);

        const card = new St.Button({
            style_class: 'simple-taskbar-win10-timeline-card',
            reactive: true,
            can_focus: true,
            track_hover: true,
            width: cardWidth,
        });

        const box = new St.BoxLayout({
            style_class: 'simple-taskbar-win10-timeline-card-inner',
            orientation: Clutter.Orientation.VERTICAL,
            width: cardWidth,
        });

        const header = new St.BoxLayout({
            style_class: 'simple-taskbar-win10-timeline-card-header',
            y_align: Clutter.ActorAlign.CENTER,
            width: cardWidth,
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
            opacity: 0,
        });
        closeBtn.connect('clicked', () => {
            if (window.can_close())
                window.delete(global.get_current_time());
        });

        const syncCloseVisibility = () => {
            closeBtn.opacity = (card.hover || card.has_key_focus() || closeBtn.hover) ? 255 : 0;
        };
        card.connect('notify::hover', syncCloseVisibility);
        card.connect('key-focus-in', syncCloseVisibility);
        card.connect('key-focus-out', syncCloseVisibility);
        closeBtn.connect('notify::hover', syncCloseVisibility);

        header.add_child(icon);
        header.add_child(titleLabel);
        header.add_child(closeBtn);

        const preview = new St.Widget({
            style_class: 'simple-taskbar-win10-timeline-preview',
            layout_manager: new Clutter.BinLayout(),
            clip_to_allocation: true,
            width: thumb.width,
            height: thumb.height,
            x_align: Clutter.ActorAlign.CENTER,
        });
        if (thumb.source) {
            preview.add_child(new Clutter.Clone({
                source: thumb.source,
                width: thumb.width,
                height: thumb.height,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }

        box.add_child(header);
        box.add_child(preview);
        card.set_child(box);
        card.connect('clicked', () => {
            this.close();
            Main.activateWindow(window);
        });
        return {card, width: cardWidth};
    }
}
