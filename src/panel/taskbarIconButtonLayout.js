// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2026 sultech

import {hoverRenderScale} from '../shared/applicationAnimations.js';
import {
    CLASSIC_HIGHLIGHT_SETTINGS,
    TASKBAR_HIGHLIGHT_STYLE,
    customClassicHighlightColorStyle,
} from '../shared/classicHighlightSettings.js';
import {panelIsVertical} from '../shared/panelPositionUtils.js';
import {
    taskbarCrossAxisParityOffset,
    taskbarGlassHeight,
    taskbarHighlightLength,
    taskbarIconButtonWidth,
    taskbarPanelHeight,
    taskbarVerticalItemExtent,
    taskbarVisualPanelHeight,
} from '../shared/panelSizing.js';
import {
    runningIndicatorLeftReserve,
    runningIndicatorReserveOffset,
    runningIndicatorRightReserve,
    runningIndicatorVerticalOffset,
} from '../shared/runningIndicatorSettings.js';
import {setStylePseudoClass} from '../shared/styleUtils.js';

export function computeTaskbarIconButtonMetrics(settings, iconSize, {windowsXpTheme = false, fixedWidth = 0} = {}) {
    const vertical = panelIsVertical(settings);
    const floatingDock = settings.isDock &&
        !settings.get_boolean('dock-panel-mode');
    const glassWidth = windowsXpTheme
        ? fixedWidth
        : taskbarIconButtonWidth(iconSize);
    const visualPanelHeight = taskbarVisualPanelHeight(
        settings,
        taskbarPanelHeight(settings, iconSize),
        iconSize,
        floatingDock
    );
    const glassHeight = taskbarGlassHeight(
        settings,
        visualPanelHeight,
        windowsXpTheme,
        iconSize
    );
    const iconSpacing = windowsXpTheme
        ? 0
        : Math.max(settings.get_int('icon-spacing'), 0);
    const indicatorPosition = settings.get_string('running-indicator-position');
    const leftReserve = runningIndicatorLeftReserve(settings, indicatorPosition);
    const rightReserve = runningIndicatorRightReserve(settings, indicatorPosition);
    const glassMainExtent = vertical
        ? Math.max(
            taskbarVerticalItemExtent(settings, iconSize, indicatorPosition),
            taskbarHighlightLength(settings, iconSize)
        )
        : Math.max(
            glassWidth + leftReserve + rightReserve,
            taskbarHighlightLength(settings, iconSize)
        );
    const width = windowsXpTheme ? fixedWidth : glassMainExtent + iconSpacing;
    const highlightWidth = vertical ? glassHeight : glassMainExtent;
    const highlightHeight = vertical ? glassMainExtent : glassHeight;
    const highlightRenderScale = hoverRenderScale(settings);
    const parityOffset = vertical
        ? taskbarCrossAxisParityOffset(settings, visualPanelHeight, iconSize)
        : 0;
    const iconOffsetX = vertical ? 0 : runningIndicatorReserveOffset(leftReserve, rightReserve);
    const iconOffsetY = vertical ? runningIndicatorVerticalOffset(settings, indicatorPosition) : 0;

    return {
        vertical,
        visualPanelHeight,
        width,
        highlightWidth,
        highlightHeight,
        highlightRenderScale,
        parityOffset,
        iconOffsetX,
        iconOffsetY,
    };
}

export function layoutTaskbarButtonHighlight(highlightHost, hover, classicHover, metrics) {
    const {highlightWidth, highlightHeight, highlightRenderScale} = metrics;
    highlightHost.set_size(highlightWidth, highlightHeight);
    for (const layer of [hover, classicHover]) {
        layer.set_position(0, 0);
        layer.set_size(
            highlightWidth * highlightRenderScale,
            highlightHeight * highlightRenderScale
        );
        layer.set_scale(1 / highlightRenderScale, 1 / highlightRenderScale);
    }
}

export function syncTaskbarButtonHighlight({
    settings,
    button,
    hover,
    classicHover,
    renderScale,
    disabled = false,
}) {
    const classic = settings.get_string('taskbar-highlight-style') === TASKBAR_HIGHLIGHT_STYLE.CLASSIC;
    const enabled = classic && !disabled;
    hover.visible = !classic && !disabled;
    classicHover.visible = enabled;
    classicHover.opacity = 0;

    const radius = settings.get_int(CLASSIC_HIGHLIGHT_SETTINGS.borderRadius) * renderScale;
    const pressed = button.pressed || button.checked;
    const colorKey = pressed
        ? CLASSIC_HIGHLIGHT_SETTINGS.pressedColor
        : CLASSIC_HIGHLIGHT_SETTINGS.hoverColor;
    classicHover.set_style(
        `${customClassicHighlightColorStyle(settings, colorKey)}border-radius: ${radius}px;`
    );
    setStylePseudoClass(classicHover, 'active', pressed);

    const hovered = button.hover ||
        button.has_style_pseudo_class('hover') ||
        button.has_style_pseudo_class('focus');
    const hoverEnabled = settings.get_boolean(CLASSIC_HIGHLIGHT_SETTINGS.hoverEnabled);
    hover.set_style(`border-radius: ${radius}px; border-width: ${renderScale}px;`);
    hover.opacity = !hoverEnabled && (hovered || pressed) ? 0 : 255;
    if (disabled)
        return;

    const active = hoverEnabled && (hovered || pressed);
    classicHover.opacity = active && classic ? 255 : 0;
}
