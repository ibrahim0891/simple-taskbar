// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2026 sultech

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ShellEntry from 'resource:///org/gnome/shell/ui/shellEntry.js';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {panelPosition} from '../shared/panelPositionUtils.js';
import {panelUsesLightTheme} from '../themeUtils.js';

const PANEL_WIDTH = 416;
const PANEL_MARGIN = 12;
const SLIDE_IN_TIME = 240;
const SLIDE_OUT_TIME = 180;
const SYSTEM_POLL_SECONDS = 2;
const MAX_FORECAST_SLOTS = 4;

const WIDGET_DEFINITIONS = [
    {id: 'weather', label: () => _('Weather')},
    {id: 'clock', label: () => _('Clock')},
    {id: 'calendar', label: () => _('Calendar')},
    {id: 'media', label: () => _('Media')},
    {id: 'system', label: () => _('System Monitor')},
    {id: 'todo', label: () => _('To-Do')},
];

function readFileText(path) {
    try {
        const file = Gio.File.new_for_path(path);
        const [ok, bytes] = file.load_contents(null);
        if (!ok)
            return null;
        return new TextDecoder().decode(bytes);
    } catch {
        return null;
    }
}

function parseCpuTotals() {
    const text = readFileText('/proc/stat');
    if (!text)
        return null;
    const line = text.split('\n')[0];
    if (!line?.startsWith('cpu '))
        return null;
    const parts = line.trim().split(/\s+/).slice(1).map(Number);
    if (parts.length < 4)
        return null;
    const idle = (parts[3] ?? 0) + (parts[4] ?? 0);
    const total = parts.reduce((sum, val) => sum + (Number.isFinite(val) ? val : 0), 0);
    return {idle, total};
}

function parseMemoryUsage() {
    const text = readFileText('/proc/meminfo');
    if (!text)
        return null;
    let totalKb = 0;
    let availableKb = 0;
    for (const line of text.split('\n')) {
        if (line.startsWith('MemTotal:'))
            totalKb = parseInt(line.replace(/\D+/g, ''), 10) || 0;
        else if (line.startsWith('MemAvailable:'))
            availableKb = parseInt(line.replace(/\D+/g, ''), 10) || 0;
    }
    if (!totalKb)
        return null;
    const usedKb = Math.max(0, totalKb - availableKb);
    const ratio = Math.min(1, Math.max(0, usedKb / totalKb));
    const toGb = kb => (kb / (1024 * 1024)).toFixed(1);
    return {
        ratio,
        percent: Math.round(ratio * 100),
        detail: `${toGb(usedKb)} / ${toGb(totalKb)} GB`,
    };
}

export class Windows11WidgetsPanel {
    constructor({settings, weatherClient, triggerActor, onOpenWeather}) {
        this._settings = settings;
        this._weatherClient = weatherClient;
        this._triggerActor = triggerActor;
        this._onOpenWeather = onOpenWeather;
        this._isOpen = false;
        this._customizeOpen = false;
        this._clockTimerId = 0;
        this._systemTimerId = 0;
        this._prevCpu = null;
        this._selectedDate = new Date();
        this._displayYear = this._selectedDate.getFullYear();
        this._displayMonth = this._selectedDate.getMonth();
        this._mprisBusName = null;
        this._cardActors = new Map();
        this._customizeButtons = new Map();

        try {
            this._interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        } catch {
            this._interfaceSettings = null;
        }

        this._buildUi();
        this._connectSignals();
        this.syncTheme();
        this._syncWidgetVisibility();
    }

    get isOpen() {
        return this._isOpen;
    }

    toggle() {
        if (this._isOpen)
            this.close();
        else
            this.open();
    }

    open() {
        if (this._isOpen || !this._actor)
            return;

        this._isOpen = true;
        this._updateGeometry();
        this.syncTheme();
        this._syncWidgetVisibility();
        this._refreshWeather();
        this._refreshClock();
        if (!this._calendarRendered) {
            this._renderCalendar();
            this._calendarRendered = true;
        }
        this._renderTodoItems();
        this._startLiveTimers();

        const slideDistance = Math.min(PANEL_WIDTH + PANEL_MARGIN * 2, this._actor.width || PANEL_WIDTH);
        this._backdrop.show();
        this._actor.show();
        this._actor.remove_all_transitions();
        this._actor.opacity = 0;
        this._actor.translation_x = -slideDistance;
        this._actor.ease({
            opacity: 255,
            translation_x: 0,
            duration: SLIDE_IN_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_EXPO,
            onComplete: () => {
                if (this._isOpen) {
                    this._refreshMedia();
                    this._refreshSystem();
                }
            },
        });
    }

    close(animate = true) {
        if (!this._isOpen || !this._actor)
            return;

        this._isOpen = false;
        this._stopLiveTimers();
        this._backdrop?.hide();
        this._actor.remove_all_transitions();

        if (!animate) {
            this._actor.hide();
            this._actor.opacity = 255;
            this._actor.translation_x = 0;
            return;
        }

        const slideDistance = Math.min(PANEL_WIDTH + PANEL_MARGIN * 2, this._actor.width || PANEL_WIDTH);
        this._actor.ease({
            opacity: 0,
            translation_x: -slideDistance,
            duration: SLIDE_OUT_TIME,
            mode: Clutter.AnimationMode.EASE_IN_CUBIC,
            onComplete: () => {
                if (!this._isOpen && this._actor) {
                    this._actor.hide();
                    this._actor.opacity = 255;
                    this._actor.translation_x = 0;
                }
            },
        });
    }

    destroy() {
        this.close(false);
        this._stopLiveTimers();
        global.stage.disconnectObject(this);
        Main.overview.disconnectObject(this);
        Main.panel.disconnectObject(this);
        St.ThemeContext.get_for_stage(global.stage).disconnectObject(this);
        St.Settings.get().disconnectObject(this);
        this._weatherClient?.disconnectObject(this);
        this._settings?.disconnectObject(this);
        this._interfaceSettings?.disconnectObject(this);

        this._backdrop?.get_parent()?.remove_child(this._backdrop);
        this._backdrop?.destroy();
        this._backdrop = null;
        this._actor?.get_parent()?.remove_child(this._actor);
        this._actor?.destroy();
        this._actor = null;
        this._cardActors.clear();
        this._customizeButtons.clear();
        this._settings = null;
        this._weatherClient = null;
        this._triggerActor = null;
        this._onOpenWeather = null;
        this._interfaceSettings = null;
    }

    _buildUi() {
        this._backdrop = new St.Widget({
            reactive: true,
            visible: false,
        });
        this._backdrop.connect('button-press-event', () => {
            this.close();
            return Clutter.EVENT_STOP;
        });
        this._backdrop.connect('touch-event', (_actor, event) => {
            if (event.type() === Clutter.EventType.TOUCH_BEGIN) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        Main.uiGroup.add_child(this._backdrop);

        this._actor = new St.BoxLayout({
            style_class: 'simple-taskbar-windows-start-menu simple-taskbar-win11-widgets-panel',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            visible: false,
        });
        Main.uiGroup.add_child(this._actor);

        const header = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-widgets-header',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        header.add_child(new St.Label({
            style_class: 'simple-taskbar-win11-widgets-title',
            text: _('Widgets'),
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER,
        }));

        this._customizeBtn = new St.Button({
            style_class: 'simple-taskbar-win11-widgets-header-btn',
            reactive: true,
            can_focus: true,
            track_hover: true,
            accessible_name: _('Customize widgets'),
            child: new St.Icon({
                icon_name: 'emblem-system-symbolic',
                icon_size: 16,
            }),
        });
        this._customizeBtn.connect('clicked', () => {
            this._customizeOpen = !this._customizeOpen;
            this._customizeBox.visible = this._customizeOpen;
        });
        header.add_child(this._customizeBtn);
        this._actor.add_child(header);

        this._customizeBox = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-widgets-customize',
            orientation: Clutter.Orientation.VERTICAL,
            visible: false,
        });
        this._customizeBox.add_child(new St.Label({
            style_class: 'simple-taskbar-win11-widgets-customize-title',
            text: _('Visible Widgets'),
            x_align: Clutter.ActorAlign.START,
        }));
        const customizeGrid = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-widgets-customize-grid',
            orientation: Clutter.Orientation.VERTICAL,
        });
        for (const def of WIDGET_DEFINITIONS) {
            const check = new St.Icon({
                icon_name: 'object-select-symbolic',
                icon_size: 14,
            });
            const row = new St.BoxLayout({
                style_class: 'simple-taskbar-win11-widgets-customize-row',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            row.add_child(check);
            row.add_child(new St.Label({
                text: def.label(),
                x_expand: true,
                x_align: Clutter.ActorAlign.START,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            const btn = new St.Button({
                style_class: 'simple-taskbar-win11-widgets-customize-btn',
                reactive: true,
                can_focus: true,
                track_hover: true,
                x_expand: true,
                x_align: Clutter.ActorAlign.FILL,
                child: row,
            });
            btn.connect('clicked', () => this._toggleWidgetHidden(def.id));
            this._customizeButtons.set(def.id, {btn, check});
            customizeGrid.add_child(btn);
        }
        this._customizeBox.add_child(customizeGrid);
        this._actor.add_child(this._customizeBox);

        this._scroll = new St.ScrollView({
            style_class: 'simple-taskbar-win11-widgets-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.EXTERNAL,
            overlay_scrollbars: true,
            x_expand: true,
            y_expand: true,
        });
        this._cardsBox = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-widgets-cards',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this._scroll.add_child(this._cardsBox);
        this._actor.add_child(this._scroll);

        this._buildWeatherCard();
        this._buildClockCard();
        this._buildCalendarCard();
        this._buildMediaCard();
        this._buildSystemCard();
        this._buildTodoCard();
    }

    _createCard(id, title, headerExtra = null) {
        const card = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-widget-card',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        const head = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-widget-card-header',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        head.add_child(new St.Label({
            style_class: 'simple-taskbar-win11-widget-card-title',
            text: title,
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        if (headerExtra)
            head.add_child(headerExtra);
        card.add_child(head);
        this._cardsBox.add_child(card);
        this._cardActors.set(id, card);
        return card;
    }

    _buildWeatherCard() {
        const openBtn = new St.Button({
            style_class: 'simple-taskbar-win11-widget-link-btn',
            label: _('Open Weather'),
            reactive: true,
            can_focus: true,
            track_hover: true,
        });
        openBtn.connect('clicked', () => {
            this.close();
            this._onOpenWeather?.();
        });

        const card = this._createCard('weather', _('Weather'), openBtn);

        const topRow = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-widget-weather-top',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._weatherIcon = new St.Icon({
            icon_name: 'weather-clear-symbolic',
            icon_size: 40,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const infoCol = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-widget-weather-info',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._weatherTemp = new St.Label({
            style_class: 'simple-taskbar-win11-widget-weather-temp',
            text: '--',
            x_align: Clutter.ActorAlign.START,
        });
        this._weatherSky = new St.Label({
            style_class: 'simple-taskbar-win11-widget-weather-sky',
            text: _('Weather unavailable'),
            x_align: Clutter.ActorAlign.START,
        });
        this._weatherLocation = new St.Label({
            style_class: 'simple-taskbar-win11-widget-muted',
            text: '',
            x_align: Clutter.ActorAlign.START,
        });
        this._weatherLocation.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        infoCol.add_child(this._weatherTemp);
        infoCol.add_child(this._weatherSky);
        infoCol.add_child(this._weatherLocation);
        topRow.add_child(this._weatherIcon);
        topRow.add_child(infoCol);
        card.add_child(topRow);

        this._weatherMeta = new St.Label({
            style_class: 'simple-taskbar-win11-widget-muted',
            text: '',
            x_align: Clutter.ActorAlign.START,
        });
        card.add_child(this._weatherMeta);

        this._forecastRow = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-widget-forecast-row',
            x_expand: true,
        });
        card.add_child(this._forecastRow);
    }

    _buildClockCard() {
        const card = this._createCard('clock', _('Clock'));
        this._clockTimeLabel = new St.Label({
            style_class: 'simple-taskbar-win11-widget-clock-time',
            text: '00:00:00',
            x_align: Clutter.ActorAlign.START,
        });
        this._clockDateLabel = new St.Label({
            style_class: 'simple-taskbar-win11-widget-muted',
            text: '',
            x_align: Clutter.ActorAlign.START,
        });
        card.add_child(this._clockTimeLabel);
        card.add_child(this._clockDateLabel);
    }

    _buildCalendarCard() {
        const nav = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-widget-cal-nav',
            y_align: Clutter.ActorAlign.CENTER,
        });
        const prevBtn = new St.Button({
            style_class: 'simple-taskbar-win11-widget-icon-btn',
            reactive: true,
            can_focus: true,
            track_hover: true,
            child: new St.Icon({icon_name: 'go-previous-symbolic', icon_size: 14}),
        });
        const todayBtn = new St.Button({
            style_class: 'simple-taskbar-win11-widget-link-btn',
            label: _('Today'),
            reactive: true,
            can_focus: true,
            track_hover: true,
        });
        const nextBtn = new St.Button({
            style_class: 'simple-taskbar-win11-widget-icon-btn',
            reactive: true,
            can_focus: true,
            track_hover: true,
            child: new St.Icon({icon_name: 'go-next-symbolic', icon_size: 14}),
        });
        prevBtn.connect('clicked', () => this._shiftMonth(-1));
        nextBtn.connect('clicked', () => this._shiftMonth(1));
        todayBtn.connect('clicked', () => {
            const now = new Date();
            this._selectedDate = now;
            this._displayYear = now.getFullYear();
            this._displayMonth = now.getMonth();
            this._renderCalendar();
        });
        nav.add_child(prevBtn);
        nav.add_child(todayBtn);
        nav.add_child(nextBtn);

        const card = this._createCard('calendar', _('Calendar'), nav);
        this._calMonthLabel = new St.Label({
            style_class: 'simple-taskbar-win11-widget-cal-month',
            text: '',
            x_align: Clutter.ActorAlign.START,
        });
        card.add_child(this._calMonthLabel);

        this._calGrid = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-widget-cal-grid',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        card.add_child(this._calGrid);

        this._calEventsBox = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-widget-cal-events',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        card.add_child(this._calEventsBox);
    }

    _buildMediaCard() {
        const card = this._createCard('media', _('Media'));
        const row = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-widget-media-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._mediaIcon = new St.Icon({
            icon_name: 'audio-x-generic-symbolic',
            icon_size: 32,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const textCol = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-widget-media-text',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._mediaTitle = new St.Label({
            style_class: 'simple-taskbar-win11-widget-media-title',
            text: _('Nothing playing'),
            x_align: Clutter.ActorAlign.START,
        });
        this._mediaTitle.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._mediaArtist = new St.Label({
            style_class: 'simple-taskbar-win11-widget-muted',
            text: '',
            x_align: Clutter.ActorAlign.START,
        });
        this._mediaArtist.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        textCol.add_child(this._mediaTitle);
        textCol.add_child(this._mediaArtist);

        const controls = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-widget-media-controls',
            y_align: Clutter.ActorAlign.CENTER,
        });
        const prevBtn = this._createMediaButton('media-skip-backward-symbolic', () => this._callMpris('Previous'));
        this._mediaPlayIcon = new St.Icon({icon_name: 'media-playback-start-symbolic', icon_size: 16});
        const playBtn = new St.Button({
            style_class: 'simple-taskbar-win11-widget-icon-btn',
            reactive: true,
            can_focus: true,
            track_hover: true,
            child: this._mediaPlayIcon,
        });
        playBtn.connect('clicked', () => this._callMpris('PlayPause'));
        const nextBtn = this._createMediaButton('media-skip-forward-symbolic', () => this._callMpris('Next'));
        controls.add_child(prevBtn);
        controls.add_child(playBtn);
        controls.add_child(nextBtn);

        row.add_child(this._mediaIcon);
        row.add_child(textCol);
        row.add_child(controls);
        card.add_child(row);
    }

    _createMediaButton(iconName, onClick) {
        const btn = new St.Button({
            style_class: 'simple-taskbar-win11-widget-icon-btn',
            reactive: true,
            can_focus: true,
            track_hover: true,
            child: new St.Icon({icon_name: iconName, icon_size: 16}),
        });
        btn.connect('clicked', onClick);
        return btn;
    }

    _buildSystemCard() {
        const card = this._createCard('system', _('System Monitor'));
        const cpu = this._createMeterRow(_('CPU'));
        const ram = this._createMeterRow(_('Memory'));
        this._cpuValueLabel = cpu.valueLabel;
        this._cpuFill = cpu.fill;
        this._ramValueLabel = ram.valueLabel;
        this._ramFill = ram.fill;
        card.add_child(cpu.container);
        card.add_child(ram.container);
    }

    _createMeterRow(title) {
        const container = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-widget-meter',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        const head = new St.BoxLayout({x_expand: true});
        head.add_child(new St.Label({
            text: title,
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
        }));
        const valueLabel = new St.Label({
            style_class: 'simple-taskbar-win11-widget-muted',
            text: '0%',
            x_align: Clutter.ActorAlign.END,
        });
        head.add_child(valueLabel);

        const track = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-widget-meter-track',
            x_expand: true,
        });
        const fill = new St.Widget({
            style_class: 'simple-taskbar-win11-widget-meter-fill',
            y_expand: true,
            width: 0,
        });
        track.add_child(fill);
        container.add_child(head);
        container.add_child(track);
        return {container, valueLabel, fill};
    }

    _buildTodoCard() {
        const card = this._createCard('todo', _('To-Do'));
        const inputRow = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-widget-todo-input-row',
            x_expand: true,
        });
        this._todoEntry = new St.Entry({
            style_class: 'simple-taskbar-windows-start-search simple-taskbar-win11-widget-todo-entry',
            hint_text: _('Add a task…'),
            can_focus: true,
            track_hover: true,
            x_expand: true,
        });
        ShellEntry.addContextMenu(this._todoEntry);
        this._todoEntry.clutter_text.connect('activate', () => this._addTodoFromEntry());

        const addBtn = new St.Button({
            style_class: 'simple-taskbar-win11-widget-icon-btn',
            reactive: true,
            can_focus: true,
            track_hover: true,
            child: new St.Icon({icon_name: 'list-add-symbolic', icon_size: 16}),
        });
        addBtn.connect('clicked', () => this._addTodoFromEntry());
        inputRow.add_child(this._todoEntry);
        inputRow.add_child(addBtn);
        card.add_child(inputRow);

        this._todoListBox = new St.BoxLayout({
            style_class: 'simple-taskbar-win11-widget-todo-list',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        card.add_child(this._todoListBox);
    }

    _connectSignals() {
        this._weatherClient?.connectObject('changed', () => {
            if (this._isOpen)
                this._refreshWeather();
        }, this);

        for (const key of [
            'start-menu-theme',
            'start-menu-follow-panel-theme',
            'panel-theme-follow-system',
            'panel-theme',
        ]) {
            this._settings.connectObject(`changed::${key}`, () => this.syncTheme(), this);
        }
        this._settings.connectObject('changed::win11-widgets-hidden', () => this._syncWidgetVisibility(), this);
        this._settings.connectObject('changed::win11-widgets-todo-items', () => this._renderTodoItems(), this);
        this._settings.connectObject('changed::windows-11-theme-enabled', () => {
            if (!this._settings.get_boolean('windows-11-theme-enabled'))
                this.close(false);
        }, this);

        Main.panel.connectObject('notify::style-class', () => this.syncTheme(), this);
        St.ThemeContext.get_for_stage(global.stage).connectObject('changed', () => this.syncTheme(), this);
        St.Settings.get().connectObject('notify::color-scheme', () => this.syncTheme(), this);
        Main.overview.connectObject('showing', () => this.close(), this);

        global.stage.connectObject('captured-event', (_stage, event) => {
            if (!this._isOpen)
                return Clutter.EVENT_PROPAGATE;

            const type = event.type();
            if (type === Clutter.EventType.KEY_PRESS &&
                event.get_key_symbol() === Clutter.KEY_Escape) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.TOUCH_BEGIN) {
                const [x, y] = event.get_coords();
                if (!this._containsPoint(this._actor, x, y) &&
                    !this._containsPoint(this._triggerActor, x, y)) {
                    this.close();
                }
            }
            return Clutter.EVENT_PROPAGATE;
        }, this);
    }

    _containsPoint(actor, x, y) {
        if (!actor || !actor.visible)
            return false;
        const [ax, ay] = actor.get_transformed_position();
        const [aw, ah] = actor.get_transformed_size();
        return x >= ax && x <= ax + aw && y >= ay && y <= ay + ah;
    }

    _updateGeometry() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || !this._actor)
            return;

        const panelHeight = Math.max(0, Math.round(Main.panel.height));
        const pos = panelPosition(this._settings);
        const topOffset = pos === 'top' ? panelHeight + PANEL_MARGIN : PANEL_MARGIN;
        const bottomReserve = pos === 'bottom' ? panelHeight + PANEL_MARGIN : PANEL_MARGIN;
        const leftOffset = pos === 'left' ? panelHeight + PANEL_MARGIN : PANEL_MARGIN;

        const width = Math.min(PANEL_WIDTH, monitor.width - PANEL_MARGIN * 2);
        const height = Math.max(280, monitor.height - topOffset - bottomReserve);
        this._backdrop?.set_position(monitor.x, monitor.y);
        this._backdrop?.set_size(monitor.width, monitor.height);
        this._actor.set_position(monitor.x + leftOffset, monitor.y + topOffset);
        this._actor.set_size(width, height);
    }

    syncTheme() {
        if (!this._actor)
            return;

        const theme = this._effectiveTheme();
        this._actor.remove_style_class_name('simple-taskbar-windows-start-dark');
        this._actor.remove_style_class_name('simple-taskbar-windows-start-light');
        this._actor.remove_style_class_name('simple-taskbar-windows-start-shell');
        if (theme === 'dark')
            this._actor.add_style_class_name('simple-taskbar-windows-start-dark');
        else if (theme === 'light')
            this._actor.add_style_class_name('simple-taskbar-windows-start-light');
        else
            this._actor.add_style_class_name('simple-taskbar-windows-start-shell');

        const entryStyle = theme === 'light'
            ? 'color: #18191b;'
            : theme === 'dark'
                ? 'color: #f6f6f6;'
                : null;
        this._todoEntry?.set_style(entryStyle);
    }

    _effectiveTheme() {
        if (!this._settings.get_boolean('start-menu-follow-panel-theme'))
            return this._settings.get_string('start-menu-theme');

        return panelUsesLightTheme(this._settings) ? 'light' : 'dark';
    }

    _toggleWidgetHidden(id) {
        const hidden = new Set(this._settings.get_strv('win11-widgets-hidden'));
        if (hidden.has(id))
            hidden.delete(id);
        else
            hidden.add(id);
        this._settings.set_strv('win11-widgets-hidden', [...hidden]);
    }

    _syncWidgetVisibility() {
        const hidden = new Set(this._settings.get_strv('win11-widgets-hidden'));
        for (const [id, card] of this._cardActors)
            card.visible = !hidden.has(id);
        for (const [id, {check}] of this._customizeButtons)
            check.opacity = hidden.has(id) ? 0 : 255;
    }

    _startLiveTimers() {
        this._stopLiveTimers();
        this._clockTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            if (!this._isOpen)
                return GLib.SOURCE_REMOVE;
            this._refreshClock();
            return GLib.SOURCE_CONTINUE;
        });
        this._systemTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, SYSTEM_POLL_SECONDS, () => {
            if (!this._isOpen)
                return GLib.SOURCE_REMOVE;
            this._refreshSystem();
            this._refreshMedia();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopLiveTimers() {
        if (this._clockTimerId) {
            GLib.source_remove(this._clockTimerId);
            this._clockTimerId = 0;
        }
        if (this._systemTimerId) {
            GLib.source_remove(this._systemTimerId);
            this._systemTimerId = 0;
        }
    }

    _refreshWeather() {
        for (const child of this._forecastRow.get_children())
            child.destroy();

        const info = this._weatherClient?.info;
        if (!this._weatherClient?.hasLocation || !info || !info.is_valid()) {
            this._weatherIcon.icon_name = 'weather-clear-symbolic';
            this._weatherTemp.text = '--';
            this._weatherSky.text = _('No weather location configured');
            this._weatherLocation.text = _('Open Weather to set a location');
            this._weatherMeta.text = '';
            return;
        }

        this._weatherIcon.icon_name = info.get_symbolic_icon_name() || 'weather-clear-symbolic';
        this._weatherTemp.text = info.get_temp_summary()?.trim() || '--';
        this._weatherSky.text = info.get_sky()?.trim() || _('Weather');
        this._weatherLocation.text = info.get_location_name?.()?.trim() || '';

        const metaParts = [];
        const apparent = info.get_apparent?.()?.trim();
        const humidity = info.get_humidity?.()?.trim();
        if (apparent)
            metaParts.push(`${_('Feels like')} ${apparent}`);
        if (humidity)
            metaParts.push(`${_('Humidity')} ${humidity}`);
        this._weatherMeta.text = metaParts.join(' · ');

        const forecasts = info.get_forecast_list?.() ?? [];
        for (const slot of forecasts.slice(0, MAX_FORECAST_SLOTS)) {
            const box = new St.BoxLayout({
                style_class: 'simple-taskbar-win11-widget-forecast-slot',
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
                x_align: Clutter.ActorAlign.CENTER,
            });
            const [ok, timestamp] = slot.get_value_update?.() ?? [false, 0];
            const timeLabel = ok
                ? GLib.DateTime.new_from_unix_local(timestamp).format('%H:%M')
                : '';
            box.add_child(new St.Label({
                style_class: 'simple-taskbar-win11-widget-muted',
                text: timeLabel ?? '',
                x_align: Clutter.ActorAlign.CENTER,
            }));
            box.add_child(new St.Icon({
                icon_name: slot.get_symbolic_icon_name?.() || 'weather-clear-symbolic',
                icon_size: 18,
                x_align: Clutter.ActorAlign.CENTER,
            }));
            box.add_child(new St.Label({
                text: slot.get_temp_summary?.()?.trim() || '',
                x_align: Clutter.ActorAlign.CENTER,
            }));
            this._forecastRow.add_child(box);
        }
    }

    _refreshClock() {
        const now = GLib.DateTime.new_now_local();
        const use24h = this._interfaceSettings?.get_string('clock-format') !== '12h';
        this._clockTimeLabel.text = now.format(use24h ? '%H:%M:%S' : '%I:%M:%S %p') ?? '';
        this._clockDateLabel.text = now.format('%A, %B %-d, %Y') ?? '';
    }

    _shiftMonth(delta) {
        const d = new Date(this._displayYear, this._displayMonth + delta, 1);
        this._displayYear = d.getFullYear();
        this._displayMonth = d.getMonth();
        this._renderCalendar();
    }

    _renderCalendar() {
        for (const child of this._calGrid.get_children())
            child.destroy();

        const monthDate = new Date(this._displayYear, this._displayMonth, 1);
        this._calMonthLabel.text = monthDate.toLocaleDateString(undefined, {
            month: 'long',
            year: 'numeric',
        });

        const weekHeader = new St.BoxLayout({x_expand: true});
        for (let day = 0; day < 7; day++) {
            const ref = new Date(2024, 0, day); // Sunday..Saturday
            weekHeader.add_child(new St.Label({
                style_class: 'simple-taskbar-win11-widget-cal-weekday',
                text: ref.toLocaleDateString(undefined, {weekday: 'narrow'}),
                x_expand: true,
                x_align: Clutter.ActorAlign.CENTER,
            }));
        }
        this._calGrid.add_child(weekHeader);

        const today = new Date();
        const firstWeekday = monthDate.getDay();
        const startDate = new Date(this._displayYear, this._displayMonth, 1 - firstWeekday);

        for (let week = 0; week < 6; week++) {
            const row = new St.BoxLayout({x_expand: true});
            for (let col = 0; col < 7; col++) {
                const cellDate = new Date(startDate);
                cellDate.setDate(startDate.getDate() + week * 7 + col);

                const inMonth = cellDate.getMonth() === this._displayMonth;
                const isToday = cellDate.toDateString() === today.toDateString();
                const isSelected = cellDate.toDateString() === this._selectedDate.toDateString();

                const classes = ['simple-taskbar-win11-widget-cal-day'];
                if (!inMonth)
                    classes.push('simple-taskbar-win11-widget-cal-day-outside');
                if (isToday)
                    classes.push('simple-taskbar-win11-widget-cal-day-today');
                if (isSelected)
                    classes.push('simple-taskbar-win11-widget-cal-day-selected');

                const btn = new St.Button({
                    style_class: classes.join(' '),
                    label: String(cellDate.getDate()),
                    reactive: true,
                    can_focus: true,
                    track_hover: true,
                    x_expand: true,
                });
                btn.connect('clicked', () => {
                    this._selectedDate = cellDate;
                    this._displayYear = cellDate.getFullYear();
                    this._displayMonth = cellDate.getMonth();
                    this._renderCalendar();
                });
                row.add_child(btn);
            }
            this._calGrid.add_child(row);
        }

        this._renderCalendarEvents();
    }

    _renderCalendarEvents() {
        for (const child of this._calEventsBox.get_children())
            child.destroy();

        const dayLabel = this._selectedDate.toLocaleDateString(undefined, {
            weekday: 'short',
            month: 'short',
            day: 'numeric',
        });
        this._calEventsBox.add_child(new St.Label({
            style_class: 'simple-taskbar-win11-widget-cal-events-title',
            text: dayLabel,
            x_align: Clutter.ActorAlign.START,
        }));

        let events = [];
        try {
            const eventSource = Main.panel.statusArea.dateMenu?._calendar?._eventSource;
            if (eventSource && typeof eventSource.getEvents === 'function') {
                const start = new Date(this._selectedDate);
                start.setHours(0, 0, 0, 0);
                const end = new Date(start);
                end.setDate(end.getDate() + 1);
                events = eventSource.getEvents(start, end) ?? [];
            }
        } catch {
            events = [];
        }

        if (events.length === 0) {
            this._calEventsBox.add_child(new St.Label({
                style_class: 'simple-taskbar-win11-widget-muted',
                text: _('No events'),
                x_align: Clutter.ActorAlign.START,
            }));
            return;
        }

        for (const event of events.slice(0, 4)) {
            const summary = event.summary?.trim() || _('Event');
            const timeText = event.allDay
                ? _('All day')
                : event.date?.toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'}) ?? '';
            const row = new St.BoxLayout({
                style_class: 'simple-taskbar-win11-widget-cal-event-row',
                x_expand: true,
            });
            row.add_child(new St.Label({
                style_class: 'simple-taskbar-win11-widget-muted',
                text: timeText,
                width: 64,
            }));
            const label = new St.Label({
                text: summary,
                x_expand: true,
            });
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            row.add_child(label);
            this._calEventsBox.add_child(row);
        }
    }

    _refreshMedia() {
        Gio.DBus.session.call(
            'org.freedesktop.DBus',
            '/org/freedesktop/DBus',
            'org.freedesktop.DBus',
            'ListNames',
            null,
            new GLib.VariantType('(as)'),
            Gio.DBusCallFlags.NONE,
            1000,
            null,
            (_conn, res) => {
                if (!this._actor)
                    return;
                let names = [];
                try {
                    const [list] = Gio.DBus.session.call_finish(res).deep_unpack();
                    names = list.filter(n => n.startsWith('org.mpris.MediaPlayer2.'));
                } catch {
                    names = [];
                }
                if (names.length === 0) {
                    this._mprisBusName = null;
                    this._mediaTitle.text = _('Nothing playing');
                    this._mediaArtist.text = '';
                    this._mediaPlayIcon.icon_name = 'media-playback-start-symbolic';
                    return;
                }
                this._mprisBusName = names[0];
                this._readMprisProps(this._mprisBusName);
            }
        );
    }

    _readMprisProps(busName) {
        Gio.DBus.session.call(
            busName,
            '/org/mpris/MediaPlayer2',
            'org.freedesktop.DBus.Properties',
            'GetAll',
            new GLib.Variant('(s)', ['org.mpris.MediaPlayer2.Player']),
            new GLib.VariantType('(a{sv})'),
            Gio.DBusCallFlags.NONE,
            1000,
            null,
            (_conn, res) => {
                if (!this._actor)
                    return;
                try {
                    const [props] = Gio.DBus.session.call_finish(res).deep_unpack();
                    const status = props.PlaybackStatus?.unpack?.() ?? 'Stopped';
                    const meta = props.Metadata?.deep_unpack?.() ?? {};
                    const title = meta['xesam:title'] || _('Playing');
                    const artists = meta['xesam:artist'];
                    const artist = Array.isArray(artists) ? artists.join(', ') : (artists ?? '');
                    this._mediaTitle.text = String(title);
                    this._mediaArtist.text = String(artist);
                    this._mediaPlayIcon.icon_name = status === 'Playing'
                        ? 'media-playback-pause-symbolic'
                        : 'media-playback-start-symbolic';
                } catch {
                    this._mediaTitle.text = _('Nothing playing');
                    this._mediaArtist.text = '';
                }
            }
        );
    }

    _callMpris(method) {
        if (!this._mprisBusName)
            return;
        Gio.DBus.session.call(
            this._mprisBusName,
            '/org/mpris/MediaPlayer2',
            'org.mpris.MediaPlayer2.Player',
            method,
            null,
            null,
            Gio.DBusCallFlags.NONE,
            1000,
            null,
            () => this._refreshMedia()
        );
    }

    _refreshSystem() {
        const cpu = parseCpuTotals();
        if (cpu && this._prevCpu) {
            const totalDiff = cpu.total - this._prevCpu.total;
            const idleDiff = cpu.idle - this._prevCpu.idle;
            const ratio = totalDiff > 0 ? Math.min(1, Math.max(0, (totalDiff - idleDiff) / totalDiff)) : 0;
            const pct = Math.round(ratio * 100);
            this._cpuValueLabel.text = `${pct}%`;
            const trackWidth = Math.max(120, PANEL_WIDTH - 64);
            this._cpuFill.width = Math.round(trackWidth * ratio);
        }
        this._prevCpu = cpu;

        const mem = parseMemoryUsage();
        if (mem) {
            this._ramValueLabel.text = `${mem.percent}% (${mem.detail})`;
            const trackWidth = Math.max(120, PANEL_WIDTH - 64);
            this._ramFill.width = Math.round(trackWidth * mem.ratio);
        }
    }

    _getTodoItems() {
        try {
            const parsed = JSON.parse(this._settings.get_string('win11-widgets-todo-items'));
            return Array.isArray(parsed) ? parsed : [];
        } catch {
            return [];
        }
    }

    _saveTodoItems(items) {
        this._settings.set_string('win11-widgets-todo-items', JSON.stringify(items));
    }

    _addTodoFromEntry() {
        const text = this._todoEntry.get_text().trim();
        if (!text)
            return;
        const items = this._getTodoItems();
        items.push({text, done: false});
        this._todoEntry.set_text('');
        this._saveTodoItems(items);
    }

    _renderTodoItems() {
        if (!this._todoListBox)
            return;

        for (const child of this._todoListBox.get_children())
            child.destroy();

        const items = this._getTodoItems();
        if (items.length === 0) {
            this._todoListBox.add_child(new St.Label({
                style_class: 'simple-taskbar-win11-widget-muted',
                text: _('No tasks yet'),
                x_align: Clutter.ActorAlign.START,
            }));
            return;
        }

        items.forEach((item, index) => {
            const row = new St.BoxLayout({
                style_class: 'simple-taskbar-win11-widget-todo-row',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            const toggleBtn = new St.Button({
                style_class: 'simple-taskbar-win11-widget-icon-btn',
                reactive: true,
                can_focus: true,
                track_hover: true,
                child: new St.Icon({
                    icon_name: item.done ? 'checkbox-checked-symbolic' : 'checkbox-symbolic',
                    icon_size: 16,
                }),
            });
            toggleBtn.connect('clicked', () => {
                const updated = this._getTodoItems();
                if (updated[index]) {
                    updated[index].done = !updated[index].done;
                    this._saveTodoItems(updated);
                }
            });
            const label = new St.Label({
                style_class: item.done ? 'simple-taskbar-win11-widget-todo-done' : '',
                text: String(item.text ?? ''),
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            const deleteBtn = new St.Button({
                style_class: 'simple-taskbar-win11-widget-icon-btn',
                reactive: true,
                can_focus: true,
                track_hover: true,
                child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 14}),
            });
            deleteBtn.connect('clicked', () => {
                const updated = this._getTodoItems();
                updated.splice(index, 1);
                this._saveTodoItems(updated);
            });
            row.add_child(toggleBtn);
            row.add_child(label);
            row.add_child(deleteBtn);
            this._todoListBox.add_child(row);
        });
    }
}
