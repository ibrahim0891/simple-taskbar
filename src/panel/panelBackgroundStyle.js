// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2026 sultech

import Cogl from 'gi://Cogl';
import Shell from 'gi://Shell';

import {preservePanelBlurRadiusStyle, syncPanelBlurCornerRadius} from '../integration/blurMyShellRuntime.js';
import {
    adaptivePanelBackgroundStyle,
    syncAdaptiveForegroundClass,
} from './adaptivePanelColorController.js';
import {panelPosition} from '../shared/panelPositionUtils.js';
import {DEFAULT_PANEL_BACKGROUND} from '../shared/styleUtils.js';
import {
    WINDOWS_10_BLUR_RADIUS,
    WINDOWS_10_DARK_PANEL_RGB,
} from '../shared/windows10Theme.js';
import {syncPanelBlurClasses} from './panelStyleClasses.js';
import {dynamicTransparencyStyle, panelTransparencyOpacity} from './dynamicTransparency.js';

const DARK_BORDER_COLOR = '255, 255, 255';
const LIGHT_BORDER_COLOR = '0, 0, 0';
const BORDER_OPACITY = 0.20;
const BORDER_WIDTHS = [1, 2];
const PIXEL_EPSILON = 0.001;
const WINDOWS_10_BLUR_EFFECT_NAME = 'simple-taskbar-windows-10-blur';

function colorComponents(value) {
    const [, color] = Cogl.Color.from_string(value);
    return `${color.red}, ${color.green}, ${color.blue}`;
}

function panelBackgroundColor(settings, light) {
    if (!settings.get_boolean('custom-panel-color-enabled')) {
        if (!light && settings.get_boolean('windows-10-theme-enabled'))
            return WINDOWS_10_DARK_PANEL_RGB;

        return DEFAULT_PANEL_BACKGROUND[light ? 'light' : 'dark'].join(', ');
    }

    return colorComponents(settings.get_string('custom-panel-color'));
}

export function panelBorderWidth(scale) {
    return BORDER_WIDTHS.find(width =>
        Math.abs(width * scale - Math.round(width * scale)) < PIXEL_EPSILON) ??
        BORDER_WIDTHS[0];
}

export function panelBorderStyle(settings, light, borderEnabled,
    fullBorder = false, important = false, borderWidth = 1) {
    const position = panelPosition(settings);
    const borderColor = light
        ? LIGHT_BORDER_COLOR
        : DARK_BORDER_COLOR;
    const priority = important ? ' !important' : '';
    let borderStyle =
        `border-top: 0${priority}; ` +
        `border-bottom: 0${priority}; ` +
        `border-left: 0${priority}; ` +
        `border-right: 0${priority}; `;
    if (borderEnabled && fullBorder) {
        borderStyle += `border: ${borderWidth}px solid ` +
            `rgba(${borderColor}, ${BORDER_OPACITY.toFixed(3)})` +
            `${priority}; `;
    } else if (borderEnabled) {
        const borderEdge = {
            top: 'bottom',
            bottom: 'top',
            left: 'right',
            right: 'left',
        }[position];
        borderStyle += `border-${borderEdge}: 1px solid ` +
            `rgba(${borderColor}, ${BORDER_OPACITY.toFixed(3)})` +
            `${priority}; `;
    }
    return borderStyle;
}

export function floatingBlurPanelStyle(settings, light, borderEnabled, radius) {
    return `border-radius: ${radius}px !important; ${panelBorderStyle(settings, light, borderEnabled, true, true)}`;
}

export function panelBackgroundStyle(settings, light, borderEnabled,
    originalStyle = '', fullBorder = false, dynamicOpacity = null,
    transitionDuration = 0, borderWidth = 1) {
    const opacity = dynamicOpacity ?? panelTransparencyOpacity(settings);
    const background = panelBackgroundColor(settings, light);
    const borderStyle = panelBorderStyle(
        settings,
        light,
        borderEnabled && dynamicOpacity !== 0,
        fullBorder,
        false,
        borderWidth
    );
    const gradientEnabled =
        settings.get_boolean('custom-panel-color-enabled') &&
        settings.get_boolean('custom-panel-gradient-enabled');
    const backgroundStyle = gradientEnabled
        ? 'background-color: transparent !important; ' +
            `background-gradient-direction: ${settings.get_string(
                'custom-panel-gradient-direction'
            )} !important; ` +
            `background-gradient-start: rgba(${background}, ` +
            `${opacity.toFixed(2)}) !important; ` +
            `background-gradient-end: rgba(${colorComponents(
                settings.get_string('custom-panel-gradient-color')
            )}, ${opacity.toFixed(2)}) !important; `
        : `background-color: rgba(${background}, ` +
            `${opacity.toFixed(2)}) !important; `;
    const transitionStyle = transitionDuration > 0
        ? `transition-duration: ${transitionDuration}ms; `
        : '';
    const transparencyStyle = backgroundStyle +
        borderStyle +
        transitionStyle +
        'box-shadow: none;';
    const separator = originalStyle.endsWith(';') ? ' ' : '; ';
    return originalStyle
        ? `${originalStyle}${separator}${transparencyStyle}`
        : transparencyStyle;
}

export function dynamicPanelBackgroundStyle(settings, {
    monitor,
    getGeometry,
    dynamic,
    light,
    borderEnabled,
    baseStyle,
    fullBorder,
    borderWidth = 1,
}) {
    const {dynamicOpacity, transitionDuration} = dynamicTransparencyStyle(settings, dynamic, monitor, getGeometry);
    return panelBackgroundStyle(settings, light, borderEnabled, baseStyle, fullBorder,
        dynamicOpacity, transitionDuration, borderWidth);
}

export function syncWindows10BlurEffect(actor, enabled) {
    if (!actor)
        return;

    const existing = actor.get_effect(WINDOWS_10_BLUR_EFFECT_NAME);
    if (!enabled) {
        if (existing)
            actor.remove_effect(existing);
        return;
    }

    if (existing)
        return;

    actor.add_effect_with_name(
        WINDOWS_10_BLUR_EFFECT_NAME,
        new Shell.BlurEffect({
            mode: Shell.BlurMode.BACKGROUND,
            radius: WINDOWS_10_BLUR_RADIUS,
            brightness: 1.0,
        })
    );
}

export function panelSurfaceStyle(actor, settings, {
    monitor,
    getGeometry,
    dynamic,
    light,
    borderEnabled,
    blurActive,
    floating,
    radius,
    baseStyle = '',
    adaptiveState = null,
}) {
    syncPanelBlurClasses(actor, blurActive, light);
    syncAdaptiveForegroundClass(actor, blurActive ? null : adaptiveState);
    const windows10Blur = !blurActive &&
        !adaptiveState &&
        settings.get_boolean('windows-10-theme-enabled') &&
        (settings.get_boolean('transparency-enabled') ||
            settings.get_boolean('transparency-on-unmaximized'));
    syncWindows10BlurEffect(actor, windows10Blur);
    if (floating)
        syncPanelBlurCornerRadius(actor, radius);
    if (blurActive) {
        return floating
            ? [baseStyle, floatingBlurPanelStyle(settings, light, borderEnabled, radius)].filter(Boolean).join('; ')
            : preservePanelBlurRadiusStyle(actor, baseStyle);
    }

    if (adaptiveState) {
        return adaptivePanelBackgroundStyle(settings, adaptiveState, {
            baseStyle,
            floating,
            radius,
            opacity: panelTransparencyOpacity(settings),
        });
    }

    return dynamicPanelBackgroundStyle(settings, {
        monitor,
        getGeometry,
        dynamic,
        light,
        borderEnabled,
        baseStyle: [baseStyle, floating ? `border-radius: ${radius}px;` : ''].filter(Boolean).join('; '),
        fullBorder: floating,
    });
}
