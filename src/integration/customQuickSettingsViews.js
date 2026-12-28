// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2026 sultech

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import { Slider } from 'resource:///org/gnome/shell/ui/slider.js';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

import {
    readBatterySummary,
    readSystemButtons,
} from './customQuickSettingsModel.js';

function createIcon(source, size = 16, styleClass = 'simple-taskbar-custom-qs-icon') {
    const icon = new St.Icon({
        style_class: styleClass,
        icon_size: size,
    });
    syncIconSource(icon, source);
    return icon;
}

function syncIconSource(icon, source) {
    if (!icon || !source)
        return;
    if (source.gicon)
        icon.gicon = source.gicon;
    else if (source.iconName || source.icon_name)
        icon.icon_name = source.iconName || source.icon_name;
}

function createEllipsizedLabel(text, styleClass) {
    const label = new St.Label({
        style_class: styleClass,
        text: text || '',
        y_align: Clutter.ActorAlign.CENTER,
    });
    label.clutter_text.set({
        ellipsize: Pango.EllipsizeMode.END,
        single_line_mode: true,
    });
    return label;
}

function sliderDisplayTitle(sliderItem) {
    return sliderItem?.slider?.accessible_name ||
        sliderItem?.iconLabel ||
        sliderItem?.accessible_name ||
        _('Level');
}

export class CustomQuickSettingsViewBuilder {
    constructor({
        quickSettings,
        onOpenSubmenu,
        onOpenPowerMenu,
        onBack,
        onCloseMenu,
        embedSubmenu,
    }) {
        this._quickSettings = quickSettings;
        this._onOpenSubmenu = onOpenSubmenu;
        this._onOpenPowerMenu = onOpenPowerMenu;
        this._onBack = onBack;
        this._onCloseMenu = onCloseMenu;
        this._embedSubmenu = embedSubmenu;
        this._cleanups = [];
    }

    clearBindings() {
        for (const cleanup of this._cleanups)
            cleanup();
        this._cleanups = [];
    }

    _trackSignal(target, signal, callback) {
        if (!target || typeof target.connect !== 'function')
            return;
        const id = target.connect(signal, callback);
        this._cleanups.push(() => {
            try {
                target.disconnect(id);
            } catch {
                // Actor may already be destroyed
            }
        });
    }

    buildMainView({ mode, toggles, sliders, maxHeight }) {
        this.clearBindings();

        const root = new St.BoxLayout({
            style_class: `simple-taskbar-custom-qs-inner simple-taskbar-qs-${mode}`,
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });

        if (mode === 'win10')
            root.add_child(this._buildWin10Header());
        else if (mode === 'macos')
            root.add_child(this._buildUtilityBar(mode, 'top'));

        const scroll = new St.ScrollView({
            style_class: 'simple-taskbar-custom-qs-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            x_expand: true,
            y_expand: false,
        });
        if (maxHeight > 0)
            scroll.set_style(`max-height: ${maxHeight}px;`);

        const body = new St.BoxLayout({
            style_class: 'simple-taskbar-custom-qs-body',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: false,
        });
        scroll.add_child(body);
        root.add_child(scroll);

        if (mode === 'win11')
            this._populateWin11(body, toggles, sliders);
        else if (mode === 'win10')
            this._populateWin10(body, toggles, sliders);
        else
            this._populateMacos(body, toggles, sliders);

        if (mode !== 'macos')
            root.add_child(this._buildUtilityBar(mode, 'footer'));

        return root;
    }

    buildSubmenuView({ mode, title, toggle, isPowerMenu = false, maxHeight }) {
        this.clearBindings();

        const root = new St.BoxLayout({
            style_class: `simple-taskbar-custom-qs-inner simple-taskbar-qs-${mode}`,
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });

        const header = new St.BoxLayout({
            style_class: 'simple-taskbar-custom-qs-submenu-header',
            x_expand: true,
        });
        const backBtn = new St.Button({
            style_class: 'simple-taskbar-custom-qs-icon-btn',
            reactive: true,
            can_focus: true,
            track_hover: true,
            accessible_name: _('Back'),
            child: new St.Icon({
                icon_name: 'go-previous-symbolic',
                icon_size: 16,
            }),
        });
        backBtn.connect('clicked', () => this._onBack());
        header.add_child(backBtn);

        const titleLabel = createEllipsizedLabel(
            title,
            'simple-taskbar-custom-qs-submenu-title'
        );
        titleLabel.x_expand = true;
        header.add_child(titleLabel);
        root.add_child(header);

        const scroll = new St.ScrollView({
            style_class: 'simple-taskbar-custom-qs-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            x_expand: true,
            y_expand: false,
        });
        if (maxHeight > 0)
            scroll.set_style(`max-height: ${maxHeight}px;`);

        const list = new St.BoxLayout({
            style_class: 'simple-taskbar-custom-qs-submenu-list',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: false,
        });
        scroll.add_child(list);
        root.add_child(scroll);

        if (isPowerMenu) {
            this._populatePowerSubmenu(list);
        } else if (!this._embedSubmenu?.(toggle, list)) {
            list.add_child(new St.Label({
                style_class: 'simple-taskbar-custom-qs-empty',
                text: _('No items available'),
                x_align: Clutter.ActorAlign.CENTER,
            }));
        }

        return root;
    }

    _populatePowerSubmenu(list) {
        const systemActions = SystemActions.getDefault();
        const actions = [
            {
                label: _('Suspend'),
                iconName: 'media-playback-pause-symbolic',
                visible: systemActions.canSuspend,
                run: () => systemActions.activateSuspend(),
            },
            {
                label: _('Restart…'),
                iconName: 'system-reboot-symbolic',
                visible: systemActions.canRestart,
                run: () => systemActions.activateRestart(),
            },
            {
                label: _('Power Off…'),
                iconName: 'system-shutdown-symbolic',
                visible: systemActions.canPowerOff,
                run: () => systemActions.activatePowerOff(),
            },
            {
                label: _('Log Out…'),
                iconName: 'system-log-out-symbolic',
                visible: systemActions.canLogout,
                run: () => systemActions.activateLogout(),
            },
            {
                label: _('Switch User…'),
                iconName: 'system-switch-user-symbolic',
                visible: systemActions.canSwitchUser,
                run: () => systemActions.activateSwitchUser(),
            },
        ];

        for (const action of actions) {
            if (!action.visible)
                continue;
            const row = new St.Button({
                style_class: 'simple-taskbar-custom-qs-submenu-item',
                reactive: true,
                can_focus: true,
                track_hover: true,
                x_expand: true,
            });
            const box = new St.BoxLayout({
                style_class: 'simple-taskbar-custom-qs-submenu-row',
                x_expand: true,
            });
            box.add_child(new St.Icon({
                style_class: 'simple-taskbar-custom-qs-submenu-icon',
                icon_name: action.iconName,
                icon_size: 16,
            }));
            const label = createEllipsizedLabel(
                action.label,
                'simple-taskbar-custom-qs-submenu-label'
            );
            label.x_expand = true;
            box.add_child(label);
            row.set_child(box);
            row.connect('clicked', () => {
                this._onCloseMenu();
                action.run();
            });
            list.add_child(row);
        }
    }

    _populateWin11(body, toggles, sliders) {
        if (toggles.length > 0) {
            const grid = this._createGridRows(toggles, 3, toggle =>
                this._createWin11Tile(toggle)
            );
            grid.add_style_class_name('simple-taskbar-qs-win11-grid');
            body.add_child(grid);
        }

        if (sliders.length > 0) {
            const slidersBox = new St.BoxLayout({
                style_class: 'simple-taskbar-qs-win11-sliders',
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
            });
            for (const sliderItem of sliders)
                slidersBox.add_child(this._createSliderRow(sliderItem, 'win11'));
            body.add_child(slidersBox);
        }
    }

    _createWin11Tile(toggle) {
        const wrapper = new St.BoxLayout({
            style_class: 'simple-taskbar-qs-win11-tile-wrap',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });

        const pill = new St.BoxLayout({
            style_class: 'simple-taskbar-qs-win11-pill',
            x_expand: true,
        });

        const mainBtn = new St.Button({
            style_class: 'simple-taskbar-qs-win11-tile-main',
            reactive: true,
            can_focus: true,
            track_hover: true,
            x_expand: true,
        });
        const icon = createIcon(toggle, 18, 'simple-taskbar-qs-win11-tile-icon');
        mainBtn.set_child(icon);
        mainBtn.connect('clicked', () => toggle.emit('clicked'));
        pill.add_child(mainBtn);

        if (toggle.menuEnabled) {
            const sep = new St.Widget({
                style_class: 'simple-taskbar-qs-win11-tile-sep',
                y_expand: true,
            });
            const menuBtn = new St.Button({
                style_class: 'simple-taskbar-qs-win11-tile-arrow',
                reactive: true,
                can_focus: true,
                track_hover: true,
                accessible_name: `${toggle.title || ''} ${_('menu')}`,
                child: new St.Icon({
                    icon_name: 'go-next-symbolic',
                    icon_size: 13,
                }),
            });
            menuBtn.connect('clicked', () => this._onOpenSubmenu(toggle));
            pill.add_child(sep);
            pill.add_child(menuBtn);
        }

        const titleLabel = createEllipsizedLabel(
            toggle.title || '',
            'simple-taskbar-qs-win11-tile-label'
        );
        titleLabel.x_align = Clutter.ActorAlign.CENTER;

        wrapper.add_child(pill);
        wrapper.add_child(titleLabel);

        const sync = () => {
            if (toggle.checked)
                pill.add_style_class_name('simple-taskbar-qs-tile-active');
            else
                pill.remove_style_class_name('simple-taskbar-qs-tile-active');
            syncIconSource(icon, toggle);
            titleLabel.text = toggle.subtitle || toggle.title || '';
        };
        sync();
        this._bindToggleSignals(toggle, sync);

        return wrapper;
    }

    _buildWin10Header() {
        const header = new St.BoxLayout({
            style_class: 'simple-taskbar-qs-win10-header',
            x_expand: true,
        });
        const title = createEllipsizedLabel(
            _('Quick Actions'),
            'simple-taskbar-qs-win10-title'
        );
        title.x_expand = true;
        header.add_child(title);

        const settingsBtn = new St.Button({
            style_class: 'simple-taskbar-qs-win10-all-settings',
            reactive: true,
            can_focus: true,
            track_hover: true,
            label: _('All settings'),
        });
        settingsBtn.connect('clicked', () => this._openSystemSettings());
        header.add_child(settingsBtn);
        return header;
    }

    _populateWin10(body, toggles, sliders) {
        if (toggles.length > 0) {
            const grid = this._createGridRows(toggles, 4, toggle =>
                this._createWin10Tile(toggle)
            );
            grid.add_style_class_name('simple-taskbar-qs-win10-grid');
            body.add_child(grid);
        }

        if (sliders.length > 0) {
            const slidersBox = new St.BoxLayout({
                style_class: 'simple-taskbar-qs-win10-sliders',
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
            });
            for (const sliderItem of sliders)
                slidersBox.add_child(this._createSliderRow(sliderItem, 'win10'));
            body.add_child(slidersBox);
        }
    }

    _createWin10Tile(toggle) {
        const tile = new St.BoxLayout({
            style_class: 'simple-taskbar-qs-win10-tile',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });

        const topRow = new St.BoxLayout({
            x_expand: true,
        });
        const mainBtn = new St.Button({
            style_class: 'simple-taskbar-qs-win10-tile-btn',
            reactive: true,
            can_focus: true,
            track_hover: true,
            x_expand: true,
        });
        const inner = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        const iconRow = new St.BoxLayout({ x_expand: true });
        const icon = createIcon(toggle, 16, 'simple-taskbar-qs-win10-tile-icon');
        icon.x_expand = true;
        icon.x_align = Clutter.ActorAlign.START;
        iconRow.add_child(icon);
        inner.add_child(iconRow);

        const titleLabel = createEllipsizedLabel(
            toggle.title || '',
            'simple-taskbar-qs-win10-tile-label'
        );
        inner.add_child(titleLabel);
        mainBtn.set_child(inner);
        mainBtn.connect('clicked', () => toggle.emit('clicked'));
        topRow.add_child(mainBtn);

        if (toggle.menuEnabled) {
            const menuBtn = new St.Button({
                style_class: 'simple-taskbar-qs-win10-tile-arrow',
                reactive: true,
                can_focus: true,
                track_hover: true,
                y_align: Clutter.ActorAlign.START,
                child: new St.Icon({
                    icon_name: 'go-next-symbolic',
                    icon_size: 12,
                }),
            });
            menuBtn.connect('clicked', () => this._onOpenSubmenu(toggle));
            topRow.add_child(menuBtn);
        }

        tile.add_child(topRow);

        const sync = () => {
            if (toggle.checked)
                tile.add_style_class_name('simple-taskbar-qs-tile-active');
            else
                tile.remove_style_class_name('simple-taskbar-qs-tile-active');
            syncIconSource(icon, toggle);
            titleLabel.text = toggle.title || '';
        };
        sync();
        this._bindToggleSignals(toggle, sync);

        return tile;
    }

    _populateMacos(body, toggles, sliders) {
        const connectivity = toggles.slice(0, 3);
        const secondary = toggles.slice(3, 5);
        const extra = toggles.slice(5);

        if (connectivity.length > 0 || secondary.length > 0) {
            const bento = new St.BoxLayout({
                style_class: 'simple-taskbar-qs-macos-bento',
                x_expand: true,
            });

            if (connectivity.length > 0) {
                const connCard = new St.BoxLayout({
                    style_class: 'simple-taskbar-qs-macos-card simple-taskbar-qs-macos-conn-card',
                    orientation: Clutter.Orientation.VERTICAL,
                    x_expand: true,
                });
                for (const toggle of connectivity)
                    connCard.add_child(this._createMacosConnectivityRow(toggle));
                bento.add_child(connCard);
            }

            if (secondary.length > 0) {
                const rightCol = new St.BoxLayout({
                    style_class: 'simple-taskbar-qs-macos-right-col',
                    orientation: Clutter.Orientation.VERTICAL,
                    x_expand: true,
                });
                for (const toggle of secondary)
                    rightCol.add_child(this._createMacosCompactCard(toggle));
                bento.add_child(rightCol);
            }

            body.add_child(bento);
        }

        for (const sliderItem of sliders) {
            const card = new St.BoxLayout({
                style_class: 'simple-taskbar-qs-macos-card simple-taskbar-qs-macos-slider-card',
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
            });
            const heading = createEllipsizedLabel(
                sliderDisplayTitle(sliderItem),
                'simple-taskbar-qs-macos-card-heading'
            );
            card.add_child(heading);
            card.add_child(this._createSliderRow(sliderItem, 'macos'));
            body.add_child(card);
        }

        if (extra.length > 0) {
            const extraGrid = this._createGridRows(
                extra,
                2,
                toggle => this._createMacosCompactCard(toggle),
                true
            );
            extraGrid.add_style_class_name('simple-taskbar-qs-macos-extra-grid');
            body.add_child(extraGrid);
        }
    }

    _createMacosConnectivityRow(toggle) {
        const row = new St.BoxLayout({
            style_class: 'simple-taskbar-qs-macos-conn-row',
            x_expand: true,
        });

        const iconBtn = new St.Button({
            style_class: 'simple-taskbar-qs-macos-circle-btn',
            reactive: true,
            can_focus: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const icon = createIcon(toggle, 15, 'simple-taskbar-qs-macos-circle-icon');
        iconBtn.set_child(icon);
        iconBtn.connect('clicked', () => toggle.emit('clicked'));
        row.add_child(iconBtn);

        const textBtn = new St.Button({
            style_class: 'simple-taskbar-qs-macos-conn-text-btn',
            reactive: true,
            can_focus: true,
            track_hover: true,
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
        });
        const textBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        const titleLabel = createEllipsizedLabel(
            toggle.title || '',
            'simple-taskbar-qs-macos-conn-title'
        );
        const subLabel = createEllipsizedLabel(
            toggle.subtitle || '',
            'simple-taskbar-qs-macos-conn-sub'
        );
        textBox.add_child(titleLabel);
        textBox.add_child(subLabel);
        textBtn.set_child(textBox);
        textBtn.connect('clicked', () => {
            if (toggle.menuEnabled)
                this._onOpenSubmenu(toggle);
            else
                toggle.emit('clicked');
        });
        row.add_child(textBtn);

        if (toggle.menuEnabled) {
            const arrowBtn = new St.Button({
                style_class: 'simple-taskbar-qs-macos-row-arrow',
                reactive: true,
                can_focus: true,
                track_hover: true,
                y_align: Clutter.ActorAlign.CENTER,
                child: new St.Icon({
                    icon_name: 'go-next-symbolic',
                    icon_size: 12,
                }),
            });
            arrowBtn.connect('clicked', () => this._onOpenSubmenu(toggle));
            row.add_child(arrowBtn);
        }

        const sync = () => {
            if (toggle.checked)
                iconBtn.add_style_class_name('simple-taskbar-qs-macos-circle-active');
            else
                iconBtn.remove_style_class_name('simple-taskbar-qs-macos-circle-active');
            syncIconSource(icon, toggle);
            titleLabel.text = toggle.title || '';
            subLabel.text = toggle.subtitle || (toggle.checked ? _('On') : _('Off'));
        };
        sync();
        this._bindToggleSignals(toggle, sync);

        return row;
    }

    _createMacosCompactCard(toggle) {
        const card = new St.BoxLayout({
            style_class: 'simple-taskbar-qs-macos-card simple-taskbar-qs-macos-mini-card',
            x_expand: true,
        });

        const mainBtn = new St.Button({
            style_class: 'simple-taskbar-qs-macos-mini-btn',
            reactive: true,
            can_focus: true,
            track_hover: true,
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
        });
        const box = new St.BoxLayout({
            style_class: 'simple-taskbar-qs-macos-mini-row',
            x_expand: true,
        });
        const iconBadge = new St.Bin({
            style_class: 'simple-taskbar-qs-macos-circle-btn',
            y_align: Clutter.ActorAlign.CENTER,
        });
        const icon = createIcon(toggle, 14, 'simple-taskbar-qs-macos-circle-icon');
        iconBadge.set_child(icon);
        box.add_child(iconBadge);

        const textBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const label = createEllipsizedLabel(
            toggle.title || '',
            'simple-taskbar-qs-macos-mini-title'
        );
        const subLabel = createEllipsizedLabel(
            toggle.subtitle || '',
            'simple-taskbar-qs-macos-conn-sub'
        );
        textBox.add_child(label);
        textBox.add_child(subLabel);
        box.add_child(textBox);

        mainBtn.set_child(box);
        mainBtn.connect('clicked', () => toggle.emit('clicked'));
        card.add_child(mainBtn);

        if (toggle.menuEnabled) {
            const arrowBtn = new St.Button({
                style_class: 'simple-taskbar-qs-macos-row-arrow',
                reactive: true,
                can_focus: true,
                track_hover: true,
                y_align: Clutter.ActorAlign.CENTER,
                child: new St.Icon({
                    icon_name: 'go-next-symbolic',
                    icon_size: 12,
                }),
            });
            arrowBtn.connect('clicked', () => this._onOpenSubmenu(toggle));
            card.add_child(arrowBtn);
        }

        const sync = () => {
            if (toggle.checked)
                iconBadge.add_style_class_name('simple-taskbar-qs-macos-circle-active');
            else
                iconBadge.remove_style_class_name('simple-taskbar-qs-macos-circle-active');
            syncIconSource(icon, toggle);
            label.text = toggle.title || '';
            const sub = toggle.subtitle || '';
            subLabel.text = sub;
            subLabel.visible = Boolean(sub);
        };
        sync();
        this._bindToggleSignals(toggle, sync);

        return card;
    }

    _createSliderRow(sliderItem, mode) {
        const row = new St.BoxLayout({
            style_class: `simple-taskbar-custom-qs-slider-row simple-taskbar-qs-${mode}-slider-row`,
            x_expand: true,
        });

        const iconBtn = new St.Button({
            style_class: 'simple-taskbar-custom-qs-slider-icon-btn',
            reactive: Boolean(sliderItem.iconReactive),
            can_focus: Boolean(sliderItem.iconReactive),
            track_hover: Boolean(sliderItem.iconReactive),
            y_align: Clutter.ActorAlign.CENTER,
        });
        const icon = createIcon(sliderItem, 16, 'simple-taskbar-custom-qs-slider-icon');
        iconBtn.set_child(icon);
        if (sliderItem.iconReactive)
            iconBtn.connect('clicked', () => sliderItem.emit('icon-clicked'));
        row.add_child(iconBtn);

        const targetSlider = sliderItem.slider;
        const slider = new Slider(targetSlider.value);
        slider.maximum_value = targetSlider.maximum_value;
        slider.x_expand = true;

        const sliderBin = new St.Bin({
            style_class: 'simple-taskbar-custom-qs-slider-bin',
            child: slider,
            reactive: true,
            can_focus: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        sliderBin.connect('event', (_actor, event) =>
            slider.event(event, false)
        );
        row.add_child(sliderBin);

        let syncing = false;
        this._trackSignal(slider, 'notify::value', () => {
            if (syncing)
                return;
            syncing = true;
            targetSlider.value = slider.value;
            syncing = false;
        });
        this._trackSignal(targetSlider, 'notify::value', () => {
            if (syncing)
                return;
            syncing = true;
            slider.maximum_value = targetSlider.maximum_value;
            slider.value = targetSlider.value;
            syncing = false;
        });
        this._trackSignal(sliderItem, 'notify::gicon', () => syncIconSource(icon, sliderItem));
        this._trackSignal(sliderItem, 'notify::icon-name', () => syncIconSource(icon, sliderItem));

        if (sliderItem.menuEnabled) {
            const arrowBtn = new St.Button({
                style_class: 'simple-taskbar-custom-qs-icon-btn',
                reactive: true,
                can_focus: true,
                track_hover: true,
                y_align: Clutter.ActorAlign.CENTER,
                child: new St.Icon({
                    icon_name: 'go-next-symbolic',
                    icon_size: 14,
                }),
            });
            arrowBtn.connect('clicked', () => this._onOpenSubmenu(sliderItem));
            row.add_child(arrowBtn);
        }

        return row;
    }

    _buildUtilityBar(mode, placement) {
        const bar = new St.BoxLayout({
            style_class: `simple-taskbar-custom-qs-footer simple-taskbar-qs-${mode}-${placement}`,
            x_expand: true,
        });

        const battery = readBatterySummary(this._quickSettings);
        if (battery) {
            const batteryBtn = new St.Button({
                style_class: 'simple-taskbar-custom-qs-battery-btn',
                reactive: true,
                can_focus: true,
                track_hover: true,
            });
            const box = new St.BoxLayout({
                style_class: 'simple-taskbar-custom-qs-battery-box',
            });
            box.add_child(createIcon(battery, 15, 'simple-taskbar-custom-qs-battery-icon'));
            box.add_child(createEllipsizedLabel(
                battery.label,
                'simple-taskbar-custom-qs-battery-label'
            ));
            batteryBtn.set_child(box);
            batteryBtn.connect('clicked', () => {
                this._onCloseMenu();
                battery.toggle.emit('clicked');
            });
            bar.add_child(batteryBtn);
        }

        bar.add_child(new St.Widget({ x_expand: true }));

        const sys = readSystemButtons(this._quickSettings);
        if (sys.screenshotItem) {
            const shotBtn = new St.Button({
                style_class: 'simple-taskbar-custom-qs-icon-btn',
                reactive: true,
                can_focus: true,
                track_hover: true,
                accessible_name: _('Take Screenshot'),
                child: new St.Icon({
                    icon_name: 'screenshooter-symbolic',
                    icon_size: 16,
                }),
            });
            shotBtn.connect('clicked', () => {
                this._onCloseMenu();
                const laters = global.compositor.get_laters();
                laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
                    Main.screenshotUI.open().catch(logError);
                    return GLib.SOURCE_REMOVE;
                });
            });
            bar.add_child(shotBtn);
        }

        const settingsBtn = new St.Button({
            style_class: 'simple-taskbar-custom-qs-icon-btn',
            reactive: true,
            can_focus: true,
            track_hover: true,
            accessible_name: _('Settings'),
            child: new St.Icon({
                icon_name: 'emblem-system-symbolic',
                icon_size: 16,
            }),
        });
        settingsBtn.connect('clicked', () => this._openSystemSettings());
        bar.add_child(settingsBtn);

        if (sys.canLock) {
            const lockBtn = new St.Button({
                style_class: 'simple-taskbar-custom-qs-icon-btn',
                reactive: true,
                can_focus: true,
                track_hover: true,
                accessible_name: _('Lock Screen'),
                child: new St.Icon({
                    icon_name: 'system-lock-screen-symbolic',
                    icon_size: 16,
                }),
            });
            lockBtn.connect('clicked', () => {
                this._onCloseMenu();
                SystemActions.getDefault().activateLockScreen();
            });
            bar.add_child(lockBtn);
        }

        const powerBtn = new St.Button({
            style_class: 'simple-taskbar-custom-qs-icon-btn',
            reactive: true,
            can_focus: true,
            track_hover: true,
            accessible_name: _('Power'),
            child: new St.Icon({
                icon_name: 'system-shutdown-symbolic',
                icon_size: 16,
            }),
        });
        powerBtn.connect('clicked', () => this._onOpenPowerMenu());
        bar.add_child(powerBtn);

        return bar;
    }

    _openSystemSettings() {
        this._onCloseMenu();
        Main.overview.hide();
        const app = Shell.AppSystem.get_default().lookup_app('org.gnome.Settings.desktop');
        app?.activate();
    }

    _createGridRows(items, columns, createItem, homogeneous = true) {
        const grid = new St.BoxLayout({
            style_class: 'simple-taskbar-custom-qs-grid',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        for (let index = 0; index < items.length; index += columns) {
            const row = new St.BoxLayout({
                style_class: 'simple-taskbar-custom-qs-grid-row',
                x_expand: true,
            });
            if (homogeneous)
                row.layout_manager.homogeneous = true;
            const rowItems = items.slice(index, index + columns);
            for (const item of rowItems)
                row.add_child(createItem(item));
            for (let empty = rowItems.length; empty < columns; empty++)
                row.add_child(new St.Widget({ x_expand: true }));
            grid.add_child(row);
        }
        return grid;
    }

    _bindToggleSignals(toggle, sync) {
        for (const signal of [
            'notify::checked',
            'notify::title',
            'notify::subtitle',
            'notify::gicon',
            'notify::icon-name',
        ])
            this._trackSignal(toggle, signal, sync);
    }

    destroy() {
        this.clearBindings();
        this._quickSettings = null;
        this._onOpenSubmenu = null;
        this._onOpenPowerMenu = null;
        this._onBack = null;
        this._onCloseMenu = null;
        this._embedSubmenu = null;
    }
}
