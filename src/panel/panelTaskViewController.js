// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2026 sultech

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as OverviewControls from 'resource:///org/gnome/shell/ui/overviewControls.js';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {
    computeTaskbarIconButtonMetrics,
    layoutTaskbarButtonHighlight,
    syncTaskbarButtonHighlight,
} from './taskbarIconButtonLayout.js';
import {applyIconRenderScale, iconRenderScale} from '../shared/applicationAnimations.js';
import {
    HIGHLIGHT_LENGTH_SETTING_KEYS,
    HIGHLIGHT_SIZE_SETTING_KEYS,
    TASKBAR_HIGHLIGHT_SETTING_KEYS,
} from '../shared/classicHighlightSettings.js';
import {panelIsVertical} from '../shared/panelPositionUtils.js';
import {RUNNING_INDICATOR_RESERVE_SETTING_KEYS} from '../shared/runningIndicatorSettings.js';
import {TaskbarItemContainer} from '../taskbar/taskbarItemContainer.js';
import {panelUsesLightTheme} from '../themeUtils.js';
import {Windows10TimelineOverlay} from './windows10TimelineOverlay.js';

/**
 * Controller for the Windows 11 Task View button placed next to the Start
 * button / Search bar, toggling GNOME's window overview.
 */
export class PanelTaskViewController {
    constructor({settings, extensionDir, getIconSize, onActivate = null}) {
        this._settings = settings;
        this._getIconSize = getIconSize;
        this._onActivate = onActivate;
        this._highlightRenderScale = 1;
        this._timelineOverlay = new Windows10TimelineOverlay({
            onVisibilityChanged: () => this._syncOverviewState(),
        });

        const taskbarIconsDir = extensionDir.get_child('icons').get_child('taskbar');
        const win11IconsDir = taskbarIconsDir.get_child('win11');
        const win10IconsDir = taskbarIconsDir.get_child('win10');
        this._lightGIcon = new Gio.FileIcon({file: win11IconsDir.get_child('task-view-light.svg')});
        this._darkGIcon = new Gio.FileIcon({file: win11IconsDir.get_child('task-view-dark.svg')});
        this._win11BackLightGIcon = new Gio.FileIcon({file: win11IconsDir.get_child('task-view-back-light.svg')});
        this._win11FrontLightGIcon = new Gio.FileIcon({file: win11IconsDir.get_child('task-view-front-light.svg')});
        this._win11BackDarkGIcon = new Gio.FileIcon({file: win11IconsDir.get_child('task-view-back-dark.svg')});
        this._win11FrontDarkGIcon = new Gio.FileIcon({file: win11IconsDir.get_child('task-view-front-dark.svg')});
        this._win10LightGIcon = new Gio.FileIcon({file: win10IconsDir.get_child('task-view-light.svg')});
        this._win10DarkGIcon = new Gio.FileIcon({file: win10IconsDir.get_child('task-view-dark.svg')});

        this._icon = new St.Icon({
            gicon: this._darkGIcon,
            icon_size: getIconSize(),
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._win11BackIcon = new St.Icon({
            gicon: this._win11BackDarkGIcon,
            icon_size: getIconSize(),
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._win11BackIcon.set_pivot_point(0.5, 0.5);
        this._win11FrontIcon = new St.Icon({
            gicon: this._win11FrontDarkGIcon,
            icon_size: getIconSize(),
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._win11FrontIcon.set_pivot_point(0.5, 0.5);
        this._win11IconGroup = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            reactive: false,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._win11IconGroup.set_pivot_point(0.5, 0.5);
        this._win11IconGroup.add_child(this._win11BackIcon);
        this._win11IconGroup.add_child(this._win11FrontIcon);
        this._hover = new St.Widget({
            style_class: 'simple-taskbar-start-hover',
            reactive: false,
        });
        this._classicHover = new St.Widget({
            style_class: 'simple-taskbar-start-classic-hover',
            reactive: false,
            visible: false,
        });
        this._highlightHost = new St.Widget({
            layout_manager: new Clutter.FixedLayout(),
            reactive: false,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._highlightHost.add_child(this._hover);
        this._highlightHost.add_child(this._classicHover);

        this._content = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.FILL,
            y_expand: true,
        });
        this._content.add_child(this._highlightHost);
        this._content.add_child(this._icon);
        this._content.add_child(this._win11IconGroup);

        this._contentContainer = new TaskbarItemContainer();
        this._contentContainer.setSnapChildAllocation(true);
        this._contentContainer.x_align = Clutter.ActorAlign.FILL;
        this._contentContainer.y_align = Clutter.ActorAlign.FILL;
        this._contentContainer.x_expand = true;
        this._contentContainer.y_expand = true;
        this._contentContainer.scale_x = 1;
        this._contentContainer.scale_y = 1;
        this._contentContainer.opacity = 255;
        this._contentContainer.setChild(this._content);

        this.actor = new St.Button({
            style_class: 'simple-taskbar-win11-task-view',
            reactive: true,
            can_focus: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.FILL,
            accessible_name: _('Task View'),
            child: this._contentContainer,
        });
        this.actor.connectObject(
            'clicked', () => this._toggleTaskView(),
            'notify::hover', () => this.syncHighlight(),
            'notify::pressed', () => {
                this.syncHighlight();
                this._syncWin11PressedAnimation();
            },
            'notify::checked', () => this.syncHighlight(),
            'notify::pseudo-class', () => this.syncHighlight(),
            this
        );
    }

    enable() {
        for (const key of [
            'windows-10-theme-enabled',
            'windows-11-theme-enabled',
            'windows-xp-theme-enabled',
            'windows-11-task-view-visible',
            'panel-position',
        ])
            this._settings.connectObject(`changed::${key}`, () => this.sync(), this);

        for (const key of [
            'panel-theme-follow-system',
            'panel-theme',
            'windows-10-theme-enabled',
            'windows-11-theme-enabled',
        ])
            this._settings.connectObject(`changed::${key}`, () => this.syncTheme(), this);

        for (const key of [
            'icon-size',
            'icon-spacing',
            'panel-height',
            'panel-height-follow-icon-size',
            'icon-edge-padding',
            'running-indicator-position',
            'animate-appicon-hover-animation-type',
            'application-click-animation',
            ...RUNNING_INDICATOR_RESERVE_SETTING_KEYS,
            ...HIGHLIGHT_SIZE_SETTING_KEYS,
            ...HIGHLIGHT_LENGTH_SETTING_KEYS,
        ])
            this._settings.connectObject(`changed::${key}`, () => this.syncAppearance(), this);

        for (const key of TASKBAR_HIGHLIGHT_SETTING_KEYS)
            this._settings.connectObject(`changed::${key}`, () => this.syncHighlight(), this);

        Main.panel.connectObject('notify::style-class', () => this.syncTheme(), this);
        St.ThemeContext.get_for_stage(global.stage).connectObject('changed', () => this.syncTheme(), this);
        St.Settings.get().connectObject('notify::color-scheme', () => this.syncTheme(), this);

        Main.overview.connectObject(
            'showing', () => this._syncOverviewState(),
            'hiding', () => this._syncOverviewState(),
            'shown', () => this._syncOverviewState(),
            'hidden', () => this._syncOverviewState(),
            this
        );
        Main.overview.dash.showAppsButton.connectObject(
            'notify::checked', () => this._syncOverviewState(),
            this
        );

        this.syncTheme();
        this.syncAppearance();
        this._syncOverviewState();
        this.sync();
    }

    sync() {
        if (!this.actor)
            return;

        const isWin10 = this._settings.get_boolean('windows-10-theme-enabled');
        const isWin11 = this._settings.get_boolean('windows-11-theme-enabled');
        const visible = !panelIsVertical(this._settings) &&
            !this._settings.get_boolean('windows-xp-theme-enabled') &&
            (isWin10 || isWin11) &&
            this._settings.get_boolean('windows-11-task-view-visible');
        if (!visible || !isWin10)
            this._timelineOverlay?.close();
        this.actor.visible = visible;
        if (visible)
            this.syncAppearance();
    }

    syncTheme() {
        if (!this._icon || !this._win11IconGroup)
            return;

        const win10 = this._settings?.get_boolean('windows-10-theme-enabled');
        const light = panelUsesLightTheme(this._settings);
        this._icon.visible = Boolean(win10);
        this._win11IconGroup.visible = !win10;
        if (win10) {
            this._icon.gicon = light
                ? this._win10LightGIcon
                : this._win10DarkGIcon;
        } else {
            this._icon.gicon = light
                ? this._lightGIcon
                : this._darkGIcon;
            this._win11BackIcon.gicon = light
                ? this._win11BackLightGIcon
                : this._win11BackDarkGIcon;
            this._win11FrontIcon.gicon = light
                ? this._win11FrontLightGIcon
                : this._win11FrontDarkGIcon;
        }
    }

    syncAppearance() {
        if (!this.actor)
            return;

        const iconSize = this._getIconSize();
        const renderScale = iconRenderScale(this._settings);
        applyIconRenderScale(this._icon, iconSize, renderScale);
        applyIconRenderScale(this._win11BackIcon, iconSize, renderScale);
        applyIconRenderScale(this._win11FrontIcon, iconSize, renderScale);
        const metrics = computeTaskbarIconButtonMetrics(this._settings, iconSize);
        this._highlightRenderScale = metrics.highlightRenderScale;
        layoutTaskbarButtonHighlight(this._highlightHost, this._hover, this._classicHover, metrics);
        this.syncHighlight();
        this._content.translation_x = metrics.parityOffset;
        this._icon.translation_x = metrics.iconOffsetX;
        this._icon.translation_y = metrics.iconOffsetY;
        this._win11IconGroup.translation_x = metrics.iconOffsetX;
        this._win11IconGroup.translation_y = metrics.iconOffsetY;
        this._content.set_height(metrics.visualPanelHeight);
        this.actor.set_height(metrics.visualPanelHeight);
        this._content.set_width(metrics.width);
        this.actor.set_width(metrics.width);
    }

    syncHighlight() {
        if (!this.actor)
            return;

        syncTaskbarButtonHighlight({
            settings: this._settings,
            button: this.actor,
            hover: this._hover,
            classicHover: this._classicHover,
            renderScale: this._highlightRenderScale,
        });
    }

    _syncOverviewState() {
        if (!this.actor)
            return;

        if (this._settings?.get_boolean('windows-10-theme-enabled')) {
            this.actor.checked = Boolean(this._timelineOverlay?.visible);
        } else {
            this.actor.checked = Boolean(
                Main.overview.visibleTarget &&
                !Main.overview.dash.showAppsButton.checked
            );
        }
        this.syncHighlight();
    }

    _canAnimateWin11Icon() {
        return St.Settings.get().enable_animations &&
            !this._settings?.get_boolean('windows-10-theme-enabled') &&
            this._win11IconGroup?.visible &&
            this._win11IconGroup.get_stage() &&
            this._win11IconGroup.has_allocation();
    }

    _stopWin11Animations() {
        this._win11IconGroup?.remove_all_transitions();
        this._win11BackIcon?.remove_all_transitions();
        this._win11FrontIcon?.remove_all_transitions();
    }

    _resetWin11IconTransforms() {
        if (this._win11IconGroup) {
            this._win11IconGroup.scale_x = 1;
            this._win11IconGroup.scale_y = 1;
        }
        for (const layer of [this._win11BackIcon, this._win11FrontIcon]) {
            if (!layer)
                continue;
            layer.translation_x = 0;
            layer.translation_y = 0;
            layer.scale_x = 1;
            layer.scale_y = 1;
        }
    }

    _syncWin11PressedAnimation() {
        if (!this._canAnimateWin11Icon()) {
            this._stopWin11Animations();
            this._resetWin11IconTransforms();
            return;
        }

        const iconSize = this._getIconSize();
        const nudge = Math.max(1, iconSize * 0.045);
        this._stopWin11Animations();

        if (this.actor.pressed) {
            this._win11IconGroup.ease({
                scale_x: 0.86,
                scale_y: 0.86,
                duration: 90,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
            this._win11FrontIcon.ease({
                translation_x: nudge,
                translation_y: -nudge,
                duration: 90,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
            this._win11BackIcon.ease({
                translation_x: -nudge,
                translation_y: nudge,
                duration: 90,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        } else {
            this._win11IconGroup.ease({
                scale_x: 1,
                scale_y: 1,
                duration: 150,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
            this._win11FrontIcon.ease({
                translation_x: 0,
                translation_y: 0,
                scale_x: 1,
                scale_y: 1,
                duration: 150,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
            this._win11BackIcon.ease({
                translation_x: 0,
                translation_y: 0,
                scale_x: 1,
                scale_y: 1,
                duration: 150,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }
    }

    _animateWin11Click() {
        if (!this._canAnimateWin11Icon())
            return;

        const iconSize = this._getIconSize();
        const spread = Math.max(2, iconSize * 0.11);
        this._stopWin11Animations();

        this._win11IconGroup.ease({
            scale_x: 1.04,
            scale_y: 1.04,
            duration: 115,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                this._win11IconGroup?.ease({
                    scale_x: 1,
                    scale_y: 1,
                    duration: 150,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            },
        });
        this._win11FrontIcon.ease({
            translation_x: -spread,
            translation_y: spread,
            scale_x: 0.94,
            scale_y: 0.94,
            duration: 110,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                this._win11FrontIcon?.ease({
                    translation_x: 0,
                    translation_y: 0,
                    scale_x: 1,
                    scale_y: 1,
                    duration: 190,
                    mode: Clutter.AnimationMode.EASE_OUT_BACK,
                });
            },
        });
        this._win11BackIcon.ease({
            translation_x: spread,
            translation_y: -spread,
            scale_x: 1.06,
            scale_y: 1.06,
            duration: 110,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                this._win11BackIcon?.ease({
                    translation_x: 0,
                    translation_y: 0,
                    scale_x: 1,
                    scale_y: 1,
                    duration: 190,
                    mode: Clutter.AnimationMode.EASE_OUT_BACK,
                });
            },
        });
    }

    _toggleTaskView() {
        this._onActivate?.();
        if (this._settings?.get_boolean('windows-10-theme-enabled')) {
            if (Main.overview.visible)
                Main.overview.hide();
            this._timelineOverlay?.toggle();
            return;
        }
        this._animateWin11Click();
        if (Main.overview.visible) {
            if (Main.overview.dash.showAppsButton.checked)
                Main.overview.dash.showAppsButton.checked = false;
            else
                Main.overview.hide();
            return;
        }
        Main.overview.show(OverviewControls.ControlsState.WINDOW_PICKER);
    }

    destroy() {
        this._timelineOverlay?.destroy();
        this._timelineOverlay = null;
        Main.overview.dash.showAppsButton.disconnectObject(this);
        Main.overview.disconnectObject(this);
        Main.panel.disconnectObject(this);
        St.ThemeContext.get_for_stage(global.stage).disconnectObject(this);
        St.Settings.get().disconnectObject(this);
        this._settings?.disconnectObject(this);
        this.actor?.disconnectObject(this);

        this._stopWin11Animations();
        this.actor?.get_parent()?.remove_child(this.actor);
        this.actor?.destroy();
        this.actor = null;
        this._contentContainer = null;
        this._content = null;
        this._highlightHost = null;
        this._hover = null;
        this._classicHover = null;
        this._icon = null;
        this._win11IconGroup = null;
        this._win11BackIcon = null;
        this._win11FrontIcon = null;
        this._lightGIcon = null;
        this._darkGIcon = null;
        this._win11BackLightGIcon = null;
        this._win11FrontLightGIcon = null;
        this._win11BackDarkGIcon = null;
        this._win11FrontDarkGIcon = null;
        this._win10LightGIcon = null;
        this._win10DarkGIcon = null;
        this._getIconSize = null;
        this._onActivate = null;
        this._settings = null;
    }
}
