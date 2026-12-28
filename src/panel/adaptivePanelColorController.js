// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2026 sultech

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {panelPosition} from '../shared/panelPositionUtils.js';

const ADAPTIVE_DARK_FG_CLASS = 'simple-taskbar-adaptive-dark-fg';
const ADAPTIVE_LIGHT_FG_CLASS = 'simple-taskbar-adaptive-light-fg';
const STRUCTURAL_DEBOUNCE_MS = 100;
const CONTENT_DEBOUNCE_MS = 450;
const MIN_COLOR_DELTA = 24;
const SAMPLE_FRACTIONS = [0.15, 0.32, 0.5, 0.68, 0.85];
const THEME_RELOAD_DELAY_MS = 750;
const TRANSITION_DURATION_MS = 260;

const CaptureEffect = GObject.registerClass(
class SimpleTaskbarAdaptiveCaptureEffect extends Clutter.OffscreenEffect {
    vfunc_paint_target(node) {
        const pipeline = this.get_pipeline();
        pipeline.set_color(new Cogl.Color({red: 0, green: 0, blue: 0, alpha: 0}));
        const target = Clutter.PipelineNode.new(pipeline);
        target.add_rectangle(new Clutter.ActorBox({x1: 0, y1: 0, x2: 1, y2: 1}));
        node.add_child(target);
    }
});

function topmostMaximized(windows, workspace, monitorIndex) {
    return [...windows].reverse().find(window =>
        window.maximized_horizontally &&
        window.maximized_vertically &&
        !window.minimized &&
        !window.fullscreen &&
        window.located_on_workspace(workspace) &&
        window.get_monitor() === monitorIndex
    ) ?? null;
}

function luminance(c) {
    return 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
}

function isDarkText(c) {
    return luminance(c) > 128;
}

function pickRepresentativeColor(colors) {
    if (colors.length === 1)
        return colors[0];
    const sorted = [...colors].sort((a, b) => luminance(a) - luminance(b));
    return sorted[Math.floor(sorted.length / 2)];
}

function colorChangedSignificantly(prev, next) {
    if (!prev)
        return true;
    if (isDarkText(prev) !== isDarkText(next))
        return true;
    const delta =
        Math.abs(prev.r - next.r) +
        Math.abs(prev.g - next.g) +
        Math.abs(prev.b - next.b);
    return delta >= MIN_COLOR_DELTA;
}

function adjustChannel(value, darkText) {
    return Math.round(value * 0.95 + (darkText ? 255 : 0) * 0.05);
}

function separatorColor(color, darkText) {
    return `rgb(${[color.r, color.g, color.b].map(value =>
        Math.round(value * 0.95 + (darkText ? 0 : 255) * 0.05)).join(', ')})`;
}

function edgeSeparatorShadow(position, separator) {
    switch (position) {
    case 'bottom':
        return `inset 0 0.5px 0 0 ${separator}`;
    case 'left':
        return `inset -0.5px 0 0 0 ${separator}`;
    case 'right':
        return `inset 0.5px 0 0 0 ${separator}`;
    default:
        return `inset 0 -0.5px 0 0 ${separator}`;
    }
}

export function syncAdaptiveForegroundClass(actor, adaptiveState) {
    if (!actor)
        return;

    const wantDark = Boolean(adaptiveState?.darkText);
    const wantLight = Boolean(adaptiveState && !adaptiveState.darkText);
    if (actor.has_style_class_name(ADAPTIVE_DARK_FG_CLASS) !== wantDark) {
        if (wantDark)
            actor.add_style_class_name(ADAPTIVE_DARK_FG_CLASS);
        else
            actor.remove_style_class_name(ADAPTIVE_DARK_FG_CLASS);
    }
    if (actor.has_style_class_name(ADAPTIVE_LIGHT_FG_CLASS) !== wantLight) {
        if (wantLight)
            actor.add_style_class_name(ADAPTIVE_LIGHT_FG_CLASS);
        else
            actor.remove_style_class_name(ADAPTIVE_LIGHT_FG_CLASS);
    }
}

export function adaptivePanelBackgroundStyle(
    settings,
    adaptiveState,
    {baseStyle = '', floating = false, radius = 0, opacity = 0.88} = {}
) {
    const {color, maximized, darkText} = adaptiveState;
    const adjusted = maximized
        ? color
        : {
            r: adjustChannel(color.r, darkText),
            g: adjustChannel(color.g, darkText),
            b: adjustChannel(color.b, darkText),
        };
    const {r, g, b} = adjusted;
    const position = panelPosition(settings);

    let surfaceStyle;
    if (floating) {
        const bgOpacity = Math.max(0.55, opacity);
        const borderAlpha = darkText ? 0.16 : 0.22;
        const borderRgb = darkText ? '0, 0, 0' : '255, 255, 255';
        surfaceStyle =
            `background-color: rgba(${r}, ${g}, ${b}, ${bgOpacity.toFixed(2)}) !important; ` +
            'background-gradient-direction: none !important; ' +
            `border-radius: ${radius}px; ` +
            `border: 1px solid rgba(${borderRgb}, ${borderAlpha}); ` +
            `transition-duration: ${TRANSITION_DURATION_MS}ms; ` +
            'box-shadow: none;';
    } else {
        const bg = `rgb(${r}, ${g}, ${b})`;
        const shadow = maximized
            ? edgeSeparatorShadow(position, separatorColor(color, darkText))
            : 'none';
        surfaceStyle =
            `background-color: ${bg} !important; ` +
            'background-gradient-direction: none !important; ' +
            'border: none; ' +
            `transition-duration: ${TRANSITION_DURATION_MS}ms; ` +
            `box-shadow: ${shadow};`;
    }

    return baseStyle ? `${baseStyle}; ${surfaceStyle}` : surfaceStyle;
}

export class AdaptivePanelColorController {
    constructor({settings, getMonitor, getGeometry, onColorChanged}) {
        this._settings = settings;
        this._getMonitor = getMonitor;
        this._getGeometry = getGeometry;
        this._onColorChanged = onColorChanged;

        this._revision = 0;
        this._updateTimeout = 0;
        this._themeTimeout = 0;
        this._sampling = null;
        this._updatePending = false;
        this._sourceWindow = null;
        this._captureActor = null;
        this._color = null;
        this._windows = new Set();

        this._connectSignals();
        for (const actor of global.get_window_actors()) {
            this._watchWindow(actor.meta_window);
            this._watchActor(actor);
        }
        this._queueUpdate();
    }

    getAdaptiveState() {
        if (!this._settings?.get_boolean('adaptive-panel-color-enabled'))
            return null;
        if (Main.overview.visible || !this._color)
            return null;

        const {r, g, b} = this._color;
        const darkText = 0.299 * r + 0.587 * g + 0.114 * b > 128;
        return {
            color: this._color,
            maximized: Boolean(this._sourceWindow),
            darkText,
        };
    }

    queueUpdate() {
        this._queueUpdate();
    }

    _connectSignals() {
        this._settings.connectObject(
            'changed::adaptive-panel-color-enabled', () => {
                if (!this._settings.get_boolean('adaptive-panel-color-enabled')) {
                    this._color = null;
                    this._sourceWindow = null;
                    this._onColorChanged?.();
                    return;
                }
                this._queueUpdate();
            },
            'changed::panel-position', () => this._queueUpdate(),
            this
        );
        global.display.connectObject(
            'notify::focus-window', () => this._queueUpdate(),
            'restacked', () => this._queueUpdate(),
            'window-entered-monitor', () => this._queueUpdate(),
            'window-left-monitor', () => this._queueUpdate(),
            'window-created', (_display, window) => this._watchWindow(window),
            this
        );
        global.window_manager.connectObject(
            'map', (_manager, actor) => this._watchActor(actor),
            'destroy', () => this._queueUpdate(),
            'minimize', () => this._queueUpdate(),
            'size-changed', () => this._queueUpdate(),
            'switch-workspace', () => this._queueUpdate(),
            'unminimize', () => this._queueUpdate(),
            this
        );
        global.workspace_manager.connectObject(
            'active-workspace-changed', () => this._queueUpdate(),
            this
        );
        Main.layoutManager.connectObject(
            'monitors-changed', () => this._queueUpdate(),
            this
        );
        St.Settings.get().connectObject('notify::color-scheme', () => {
            if (this._themeTimeout)
                GLib.source_remove(this._themeTimeout);
            this._themeTimeout = GLib.timeout_add(
                GLib.PRIORITY_DEFAULT,
                THEME_RELOAD_DELAY_MS,
                () => {
                    this._themeTimeout = 0;
                    this._queueUpdate();
                    return GLib.SOURCE_REMOVE;
                }
            );
        }, this);
        Main.layoutManager._backgroundGroup.connectObject(
            'child-removed', () => this._queueUpdate(),
            this
        );
        Main.overview.connectObject(
            'showing', () => this._onColorChanged?.(),
            'hidden', () => {
                this._onColorChanged?.();
                this._queueUpdate();
            },
            this
        );
    }

    _watchWindow(window) {
        if (!window || this._windows.has(window))
            return;
        this._windows.add(window);
        window.connectObject(
            'notify::maximized-horizontally', () => this._queueUpdate(),
            'notify::maximized-vertically', () => this._queueUpdate(),
            'notify::minimized', () => this._queueUpdate(),
            'workspace-changed', () => this._queueUpdate(),
            'unmanaged', () => {
                window.disconnectObject(this);
                this._windows.delete(window);
                this._queueUpdate();
            },
            this
        );
        this._queueUpdate();
    }

    _watchActor(actor) {
        if (!actor)
            return;
        actor.disconnectObject(this);
        actor.connectObject(
            'transitions-completed', () => this._queueUpdate(),
            'effects-completed', () => this._queueUpdate(),
            'first-frame', () => this._queueUpdate(),
            'damaged', () => {
                if (actor.meta_window === this._sourceWindow)
                    this._queueUpdate(true);
            },
            this
        );
        this._queueUpdate();
    }

    _maximizedWindow(monitorIndex) {
        if (monitorIndex < 0)
            return null;
        const workspace = global.workspace_manager.get_active_workspace();
        const windows = global.display.sort_windows_by_stacking(workspace.list_windows())
            .filter(window => window.get_window_type() === Meta.WindowType.NORMAL);
        return topmostMaximized(windows, workspace, monitorIndex);
    }

    _queueUpdate(contentOnly = false) {
        if (!this._settings?.get_boolean('adaptive-panel-color-enabled'))
            return;

        const monitor = this._getMonitor?.();
        const monitorIndex = monitor?.index ?? Main.layoutManager.primaryIndex;
        if (!contentOnly) {
            this._revision++;
            this._captureActor?.destroy();
            this._captureActor = null;
            this._sourceWindow = this._maximizedWindow(monitorIndex);
            if (this._color)
                this._onColorChanged?.();
        }
        if (this._sampling) {
            this._updatePending = true;
            return;
        }
        if (this._updateTimeout) {
            if (!contentOnly && !this._pendingContentOnly)
                return;
            GLib.source_remove(this._updateTimeout);
            this._updateTimeout = 0;
        }
        this._pendingContentOnly = contentOnly;
        const delay = contentOnly ? CONTENT_DEBOUNCE_MS : STRUCTURAL_DEBOUNCE_MS;
        this._updateTimeout = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            delay,
            () => {
                this._updateTimeout = 0;
                this._updatePending = false;
                const revision = this._revision;
                const pending = this._update().catch(error => {
                    if (revision === this._revision)
                        console.error('Simple Taskbar adaptive color sampling failed:', error);
                }).finally(() => {
                    if (this._sampling !== pending)
                        return;
                    this._sampling = null;
                    if (this._updatePending)
                        this._queueUpdate(true);
                });
                this._sampling = pending;
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _samplePoints(monitor) {
        const position = panelPosition(this._settings);
        const geom = this._getGeometry?.() ?? {
            x: monitor.x,
            y: monitor.y,
            width: monitor.width,
            height: Main.panel.height,
        };
        if (position === 'bottom') {
            const y = Math.max(monitor.y, Math.min(monitor.y + monitor.height - 1, geom.y - 3));
            return SAMPLE_FRACTIONS.map(f => ({
                x: monitor.x + Math.floor(monitor.width * f),
                y,
            }));
        }
        if (position === 'left') {
            const x = Math.min(monitor.x + monitor.width - 1, geom.x + geom.width + 3);
            return SAMPLE_FRACTIONS.map(f => ({
                x,
                y: monitor.y + Math.floor(monitor.height * f),
            }));
        }
        if (position === 'right') {
            const x = Math.max(monitor.x, Math.min(monitor.x + monitor.width - 1, geom.x - 3));
            return SAMPLE_FRACTIONS.map(f => ({
                x,
                y: monitor.y + Math.floor(monitor.height * f),
            }));
        }
        const y = Math.min(monitor.y + monitor.height - 1, geom.y + geom.height + 3);
        return SAMPLE_FRACTIONS.map(f => ({
            x: monitor.x + Math.floor(monitor.width * f),
            y,
        }));
    }

    async _sampleColor(x, y, texture) {
        const stream = Gio.MemoryOutputStream.new_resizable();
        try {
            const pixbuf = await Shell.Screenshot.composite_to_stream(
                texture,
                Math.floor(x),
                Math.floor(y),
                1,
                1,
                1,
                null,
                0,
                0,
                1,
                stream
            );
            const pixels = pixbuf.get_pixels();
            return {r: pixels[0], g: pixels[1], b: pixels[2]};
        } finally {
            stream.close(null);
        }
    }

    async _sampleWindow(window, monitor) {
        const actor = window.get_compositor_private();
        if (!actor || actor.is_destroyed())
            return null;
        const content = actor.get_texture();
        if (!content)
            return null;

        const points = this._samplePoints(monitor);
        const xs = points.map(p => p.x);
        const ys = points.map(p => p.y);
        const minX = Math.min(...xs);
        const maxX = Math.max(...xs);
        const minY = Math.min(...ys);
        const maxY = Math.max(...ys);
        const bounds = window.get_buffer_rect();
        const strip = new Clutter.Actor({
            width: maxX - minX + 1,
            height: maxY - minY + 1,
            clip_to_allocation: true,
            color_state: global.stage.get_color_state(),
        });
        strip.add_child(new Clutter.Actor({
            content,
            width: bounds.width,
            height: bounds.height,
            x: bounds.x - minX,
            y: bounds.y - minY,
            color_state: actor.get_color_state(),
        }));
        const localPoints = points.map(p => ({x: p.x - minX, y: p.y - minY}));
        return this._sampleActor(strip, localPoints, monitor);
    }

    async _sampleBackground(monitor) {
        const source = Main.layoutManager._bgManagers
            .find(manager => manager._monitorIndex === monitor.index)?.backgroundActor;
        if (!source)
            return null;

        const background = new Meta.BackgroundActor({
            meta_display: global.display,
            monitor: monitor.index,
        });
        background.content.set({
            background: source.content.background,
            brightness: source.content.brightness,
            vignette: source.content.vignette,
            vignette_sharpness: source.content.vignette_sharpness,
        });
        background.set_size(monitor.width, monitor.height);
        const localPoints = this._samplePoints(monitor).map(p => ({
            x: p.x - monitor.x,
            y: p.y - monitor.y,
        }));
        return this._sampleActor(background, localPoints, monitor);
    }

    async _sampleActor(source, points, monitor) {
        const actor = new Clutter.Actor({
            width: source.width,
            height: source.height,
            x: monitor.x + 1,
            y: monitor.y + 1,
            color_state: global.stage.get_color_state(),
        });
        actor.add_child(source);
        const effect = new CaptureEffect();
        actor.add_effect(effect);
        this._captureActor = actor;
        let destroyed = false;
        try {
            const texture = await new Promise(resolve => {
                actor.connect('destroy', () => {
                    destroyed = true;
                    resolve(null);
                });
                global.stage.connectObject('after-paint', () => {
                    const painted = effect.get_texture();
                    if (!painted)
                        return;
                    global.stage.disconnectObject(actor);
                    resolve(painted);
                }, actor);
                Main.uiGroup.add_child(actor);
            });
            if (!texture)
                return null;
            const scale = Math.ceil(actor.get_resource_scale());
            return await Promise.all(points.map(point =>
                this._sampleColor((point.x + 2) * scale, (point.y + 2) * scale, texture)
            ));
        } finally {
            if (this._captureActor === actor)
                this._captureActor = null;
            if (!destroyed)
                actor.destroy();
        }
    }

    async _update() {
        const monitor = this._getMonitor?.();
        if (!monitor || monitor.index < 0 || Main.overview.visible)
            return;
        if (Main.wm._switchInProgress) {
            this._queueUpdate();
            return;
        }
        const revision = this._revision;
        const window = this._sourceWindow;
        const colors = await (window
            ? this._sampleWindow(window, monitor)
            : this._sampleBackground(monitor));
        if (!colors || revision !== this._revision)
            return;

        const nextColor = pickRepresentativeColor(colors);
        const maximized = Boolean(window);
        if (!colorChangedSignificantly(this._color, nextColor) &&
            this._lastMaximized === maximized)
            return;

        this._color = nextColor;
        this._lastMaximized = maximized;
        this._onColorChanged?.();
    }

    destroy() {
        this._revision++;
        this._sampling = null;
        this._updatePending = false;
        this._sourceWindow = null;
        this._captureActor?.destroy();
        this._captureActor = null;
        if (this._updateTimeout)
            GLib.source_remove(this._updateTimeout);
        if (this._themeTimeout)
            GLib.source_remove(this._themeTimeout);
        this._updateTimeout = 0;
        this._themeTimeout = 0;
        for (const actor of global.get_window_actors())
            actor.disconnectObject(this);
        for (const window of this._windows)
            window.disconnectObject(this);
        this._windows.clear();
        for (const object of [
            this._settings,
            global.display,
            global.window_manager,
            global.workspace_manager,
            Main.layoutManager,
            Main.layoutManager._backgroundGroup,
            Main.overview,
            St.Settings.get(),
        ])
            object?.disconnectObject(this);
        this._settings = null;
        this._getMonitor = null;
        this._getGeometry = null;
        this._onColorChanged = null;
        this._color = null;
    }
}
