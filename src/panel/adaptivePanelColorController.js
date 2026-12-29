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
import {appendStyle, setStyleClass} from '../shared/styleUtils.js';

const ADAPTIVE_DARK_FG_CLASS = 'simple-taskbar-adaptive-dark-fg';
const ADAPTIVE_LIGHT_FG_CLASS = 'simple-taskbar-adaptive-light-fg';
const SAMPLE_DEBOUNCE_MS = 100;
const CONTENT_THROTTLE_MS = 1000;
const SAMPLE_FRACTIONS = [0.15, 0.32, 0.5, 0.68, 0.85];
const THEME_RELOAD_DELAY_MS = 750;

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

function pickRepresentativeColor(colors) {
    if (colors.length === 1)
        return colors[0];
    const sorted = [...colors].sort((a, b) => luminance(a) - luminance(b));
    return sorted[Math.floor(sorted.length / 2)];
}

function colorChanged(prev, next, prevMaximized, nextMaximized) {
    if (!prev || prevMaximized !== nextMaximized)
        return true;
    return prev.r !== next.r || prev.g !== next.g || prev.b !== next.b;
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

    setStyleClass(actor, ADAPTIVE_DARK_FG_CLASS, Boolean(adaptiveState?.darkText));
    setStyleClass(actor, ADAPTIVE_LIGHT_FG_CLASS, Boolean(adaptiveState && !adaptiveState.darkText));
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
            'transition-duration: 0ms; ' +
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
            'transition-duration: 0ms; ' +
            `box-shadow: ${shadow};`;
    }

    return appendStyle(baseStyle, surfaceStyle);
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
        this._lastSampleAt = 0;
        this._pendingContentOnly = false;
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
        if (!this._sourceWindow || Main.overview.visible || !this._color)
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

    _clearAdaptiveState() {
        this._revision++;
        if (this._updateTimeout) {
            GLib.source_remove(this._updateTimeout);
            this._updateTimeout = 0;
        }
        this._captureActor?.destroy();
        this._captureActor = null;
        this._color = null;
        this._sourceWindow = null;
        this._lastMaximized = false;
        this._lastSampleAt = 0;
        this._pendingContentOnly = false;
        this._onColorChanged?.();
    }

    _connectSignals() {
        this._settings.connectObject(
            'changed::adaptive-panel-color-enabled', () => {
                if (!this._settings.get_boolean('adaptive-panel-color-enabled')) {
                    this._clearAdaptiveState();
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
            'notify::title', () => {
                if (window === this._sourceWindow)
                    this._queueUpdate(true);
            },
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
            if (!this._sourceWindow) {
                this._clearAdaptiveState();
                return;
            }
        }
        if (this._sampling) {
            this._updatePending = true;
            return;
        }
        if (this._updateTimeout) {
            if (contentOnly || !this._pendingContentOnly)
                return;
            GLib.source_remove(this._updateTimeout);
            this._updateTimeout = 0;
        }
        this._pendingContentOnly = contentOnly;
        const delay = contentOnly
            ? Math.max(SAMPLE_DEBOUNCE_MS, CONTENT_THROTTLE_MS - (Date.now() - this._lastSampleAt))
            : SAMPLE_DEBOUNCE_MS;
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
        const verticalEdge = position === 'left' || position === 'right';
        const fixedCoord = position === 'bottom'
            ? Math.max(monitor.y, Math.min(monitor.y + monitor.height - 1, geom.y - 3))
            : position === 'left'
                ? Math.min(monitor.x + monitor.width - 1, geom.x + geom.width + 3)
                : position === 'right'
                    ? Math.max(monitor.x, Math.min(monitor.x + monitor.width - 1, geom.x - 3))
                    : Math.min(monitor.y + monitor.height - 1, geom.y + geom.height + 3);
        const start = verticalEdge ? monitor.y : monitor.x;
        const span = verticalEdge ? monitor.height : monitor.width;
        return SAMPLE_FRACTIONS.map(f => {
            const coord = start + Math.floor(span * f);
            return verticalEdge ? {x: fixedCoord, y: coord} : {x: coord, y: fixedCoord};
        });
    }

    async _sampleStrip(points, scale, texture) {
        const xs = points.map(p => Math.floor((p.x + 2) * scale));
        const ys = points.map(p => Math.floor((p.y + 2) * scale));
        const x0 = Math.min(...xs);
        const y0 = Math.min(...ys);
        const width = Math.max(1, Math.max(...xs) - x0 + 1);
        const height = Math.max(1, Math.max(...ys) - y0 + 1);
        const stream = Gio.MemoryOutputStream.new_resizable();
        try {
            const pixbuf = await Shell.Screenshot.composite_to_stream(
                texture,
                x0,
                y0,
                width,
                height,
                1,
                null,
                0,
                0,
                1,
                stream
            );
            const pixels = pixbuf.get_pixels();
            const rowstride = pixbuf.get_rowstride();
            const channels = pixbuf.get_n_channels();
            return points.map((_point, i) => {
                const px = Math.min(width - 1, Math.max(0, xs[i] - x0));
                const py = Math.min(height - 1, Math.max(0, ys[i] - y0));
                const offset = py * rowstride + px * channels;
                return {
                    r: pixels[offset],
                    g: pixels[offset + 1],
                    b: pixels[offset + 2],
                };
            });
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

        const bounds = window.get_buffer_rect();
        const position = panelPosition(this._settings);
        let points;
        if (position === 'top') {
            points = this._samplePoints(monitor);
        } else {
            const topY = Math.min(
                monitor.y + monitor.height - 1,
                Math.max(monitor.y, bounds.y + 8)
            );
            points = SAMPLE_FRACTIONS.map(f => ({
                x: monitor.x + Math.floor(monitor.width * f),
                y: topY,
            }));
        }
        const xs = points.map(p => p.x);
        const ys = points.map(p => p.y);
        const minX = Math.min(...xs);
        const maxX = Math.max(...xs);
        const minY = Math.min(...ys);
        const maxY = Math.max(...ys);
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
            return await this._sampleStrip(points, scale, texture);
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
        if (!window) {
            this._clearAdaptiveState();
            return;
        }
        this._lastSampleAt = Date.now();
        const colors = await this._sampleWindow(window, monitor);
        if (!colors || revision !== this._revision)
            return;

        const nextColor = pickRepresentativeColor(colors);
        const maximized = Boolean(window);
        if (!colorChanged(this._color, nextColor, this._lastMaximized, maximized))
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
