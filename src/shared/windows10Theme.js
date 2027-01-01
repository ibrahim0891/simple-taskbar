// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2026 sultech

import {
    CLASSIC_HIGHLIGHT_SETTINGS,
    HIGHLIGHT_LENGTH_SETTINGS,
    HIGHLIGHT_SIZE_SETTINGS,
    TASKBAR_HIGHLIGHT_STYLE,
} from './classicHighlightSettings.js';
import {MAX_HIGHLIGHT_SIZE} from './panelSizing.js';
import {
    setBoolean,
    setInteger,
    setString,
} from './settingsUtils.js';

export const WINDOWS_10_PANEL_HEIGHT = 44;
export const WINDOWS_10_ICON_SIZE = 24;
export const WINDOWS_10_ICON_SPACING = 0;
export const WINDOWS_10_ICON_EDGE_PADDING = 8;
export const WINDOWS_10_ALIGNMENT = 'left';
export const WINDOWS_10_BUTTON_LENGTH = WINDOWS_10_PANEL_HEIGHT;
export const WINDOWS_10_START_BUTTON_PADDING = 6;
export const WINDOWS_10_INDICATOR_SIZE = 2;
export const WINDOWS_10_UNFOCUSED_INDICATOR_INSET = 4;
export const WINDOWS_10_DARK_PANEL_RGB = '0, 0, 0';
export const WINDOWS_10_TRANSPARENCY_LEVEL = 26;
export const WINDOWS_10_BLUR_RADIUS = 6;

const LOCKED_SETTINGS = [
    ['taskbar-highlight-style', 's', TASKBAR_HIGHLIGHT_STYLE.CLASSIC],
    [CLASSIC_HIGHLIGHT_SETTINGS.borderRadius, 'i', 0],
    [HIGHLIGHT_SIZE_SETTINGS.enabled, 'b', true],
    [HIGHLIGHT_SIZE_SETTINGS.size, 'i', MAX_HIGHLIGHT_SIZE],
    [HIGHLIGHT_LENGTH_SETTINGS.enabled, 'b', true],
    [HIGHLIGHT_LENGTH_SETTINGS.size, 'i', WINDOWS_10_BUTTON_LENGTH],
    ['running-indicator-position', 's', 'bottom'],
    ['running-indicator-style', 's', 'metro'],
    ['running-indicator-size', 'i', WINDOWS_10_INDICATOR_SIZE],
    ['running-indicator-full-length', 'b', true],
];

const SETTERS = {
    s: setString,
    i: setInteger,
    b: setBoolean,
};

export const WINDOWS_10_LOCKED_SETTING_KEYS = Object.freeze(
    LOCKED_SETTINGS.map(([key]) => key)
);

export function windows10IndicatorInset(buttonLength) {
    return Math.round(
        buttonLength * WINDOWS_10_UNFOCUSED_INDICATOR_INSET /
            WINDOWS_10_BUTTON_LENGTH
    );
}

export function applyWindows10ThemeSettings(settings) {
    for (const [key, type, value] of LOCKED_SETTINGS)
        SETTERS[type](settings, key, value);
}

export function applyWindows10ThemeDefaults(settings) {
    setString(settings, 'panel-position', 'bottom');
    setInteger(settings, 'icon-edge-padding', WINDOWS_10_ICON_EDGE_PADDING);
    setInteger(settings, 'icon-size', WINDOWS_10_ICON_SIZE);
    setInteger(settings, 'panel-height', WINDOWS_10_PANEL_HEIGHT);
    setInteger(settings, 'icon-spacing', WINDOWS_10_ICON_SPACING);
    setString(settings, 'app-alignment', WINDOWS_10_ALIGNMENT);
    setString(settings, 'start-button-position', WINDOWS_10_ALIGNMENT);
    setString(settings, 'start-button-custom-icon', 'builtin:ten');
    setInteger(settings, 'start-button-padding', WINDOWS_10_START_BUTTON_PADDING);
    setBoolean(settings, 'transparency-enabled', true);
    setInteger(settings, 'transparency-level', WINDOWS_10_TRANSPARENCY_LEVEL);
    setBoolean(settings, 'panel-border-enabled', false);
    setBoolean(settings, 'custom-indicator-colors-enabled', false);
    setBoolean(settings, 'match-icon-color', false);
    setBoolean(settings, 'activities-button-visible', false);
    setBoolean(settings, 'windows-11-weather-visible', true);
    setBoolean(settings, 'windows-11-task-view-visible', true);
    setBoolean(settings, 'grid-alt-tab-enabled', true);
    setString(settings, 'clock-style', 'windows');
    applyWindows10ThemeSettings(settings);
}

export function isWindows10StartMenuStyle(settings) {
    if (settings.get_boolean('windows-xp-theme-enabled'))
        return false;
    const style = settings.get_string('start-menu-style');
    if (style === 'windows-10')
        return true;
    if (style === 'windows-11')
        return false;
    return settings.get_boolean('windows-10-theme-enabled');
}
