// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2026 sultech

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import Pango from 'gi://Pango';
import Soup from 'gi://Soup?version=3.0';

import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {
    collectWallpaperImages,
    pickPackWallpaperPair,
    userBackgroundsDir,
} from '../shared/wallpaperPacks.js';

const BACKGROUND_SCHEMA = 'org.gnome.desktop.background';
const INTERFACE_SCHEMA = 'org.gnome.desktop.interface';
const PICTURE_URI_KEY = 'picture-uri';
const PICTURE_URI_DARK_KEY = 'picture-uri-dark';
const COLOR_SCHEME_KEY = 'color-scheme';
const ROW_THUMB_WIDTH = 72;
const ROW_THUMB_HEIGHT = 44;
const GRID_THUMB_WIDTH = 264;
const GRID_THUMB_HEIGHT = 162;
const THUMB_RADIUS = 8;
const REMOTE_PAGE_SIZE = 24;
const REMOTE_IMAGE_EXT_RE = /\.(jpe?g|png|webp)$/i;

function parseGitHubRepo(url) {
    const match = url.trim().match(/^https?:\/\/github\.com\/([^/]+)\/([^/#?]+?)(?:\.git)?\/?$/i);
    if (!match)
        return null;
    return {owner: match[1], repo: match[2]};
}

function sendSoupReadBytes(session, url, cancellable) {
    return new Promise((resolve, reject) => {
        const msg = Soup.Message.new('GET', url);
        msg.request_headers.append('User-Agent', 'Simple-Taskbar');
        session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, cancellable, (_src, res) => {
            try {
                const bytes = session.send_and_read_finish(res);
                if (msg.status_code < 200 || msg.status_code >= 300) {
                    reject(new Error(`HTTP ${msg.status_code}`));
                    return;
                }
                resolve(bytes);
            } catch (e) {
                reject(e);
            }
        });
    });
}

async function fetchGitHubImageEntries(session, owner, repo, cancellable) {
    const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/HEAD?recursive=1`;
    const bytes = await sendSoupReadBytes(session, apiUrl, cancellable);
    const json = JSON.parse(new TextDecoder().decode(bytes.get_data()));
    const tree = Array.isArray(json?.tree) ? json.tree : [];
    const entries = [];
    for (const item of tree) {
        if (item?.type !== 'blob' || typeof item.path !== 'string')
            continue;
        if (!REMOTE_IMAGE_EXT_RE.test(item.path))
            continue;
        const encodedPath = item.path.split('/').map(encodeURIComponent).join('/');
        entries.push({
            path: item.path,
            name: GLib.path_get_basename(item.path),
            rawUrl: `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/HEAD/${encodedPath}`,
        });
    }
    entries.sort((a, b) =>
        a.name.localeCompare(b.name, undefined, {sensitivity: 'base'})
    );
    return entries;
}

function getWallpaperPacks() {
    return [
        {
            id: 'mactahoe',
            name: 'MacTahoe',
            description: _('macOS Tahoe wallpapers (vinceliuice/MacTahoe-gtk-theme)'),
        },
        {
            id: 'windows11',
            name: 'Windows 11',
            description: _('Windows 11 Bloom wallpapers (viridivn/windows11wallpapers)'),
        },
        {
            id: 'windows10',
            name: 'Windows 10',
            description: _('Windows 10 Hero wallpapers (thedoggybrad/Windows-10-22H2-Web-Folder)'),
        },
        {
            id: 'ubuntu',
            name: 'Ubuntu',
            description: _('Ubuntu Noble Numbat wallpapers'),
        },
    ];
}

function getPopularWallpaperRepositories() {
    return [
        {
            id: 'nordic-wallpapers',
            name: 'Nordic Wallpapers',
            description: _('Nord-themed dark & muted wallpapers (linuxdotexe/nordic-wallpapers)'),
            url: 'https://github.com/linuxdotexe/nordic-wallpapers.git',
        },
        {
            id: 'aesthetic-wallpapers',
            name: 'Aesthetic Wallpapers',
            description: _('Curated minimalist & stylized HD wallpapers (D3Ext/aesthetic-wallpapers)'),
            url: 'https://github.com/D3Ext/aesthetic-wallpapers.git',
        },
        {
            id: 'catppuccin-mocha',
            name: 'Catppuccin Mocha',
            description: _('Pastel Catppuccin Mocha wallpapers (orangci/walls-catppuccin-mocha)'),
            url: 'https://github.com/orangci/walls-catppuccin-mocha.git',
        },
        {
            id: 'minimalistic-collection',
            name: 'Minimalistic Collection',
            description: _('300+ flat-art & minimal wallpapers (DenverCoder1/minimalistic-wallpaper-collection)'),
            url: 'https://github.com/DenverCoder1/minimalistic-wallpaper-collection.git',
        },
        {
            id: 'gruvbox-wallpapers',
            name: 'Gruvbox Wallpapers',
            description: _('Warm retro Gruvbox-themed wallpapers (AngelJumbo/gruvbox-wallpapers)'),
            url: 'https://github.com/AngelJumbo/gruvbox-wallpapers.git',
        },
        {
            id: 'ml4w-wallpapers',
            name: 'ML4W Wallpapers',
            description: _('Modern desktop & tiling WM wallpapers (mylinuxforwork/wallpaper)'),
            url: 'https://github.com/mylinuxforwork/wallpaper.git',
        },
    ];
}

function backgroundSearchPaths() {
    const paths = [userBackgroundsDir()];
    for (const dir of GLib.get_system_data_dirs())
        paths.push(`${dir}/backgrounds`);
    return [...new Set(paths)];
}

function discoverAllWallpapers() {
    const userDir = userBackgroundsDir();
    const images = [];
    for (const baseDir of backgroundSearchPaths())
        collectWallpaperImages(baseDir, baseDir === userDir, images);
    return images.sort((a, b) =>
        a.name.localeCompare(b.name, undefined, {sensitivity: 'base'})
    );
}

function deleteRecursive(file) {
    if (!file.query_exists(null))
        return;
    const info = file.query_info('standard::type', Gio.FileQueryInfoFlags.NONE, null);
    if (info.get_file_type() === Gio.FileType.DIRECTORY) {
        const enumerator = file.enumerate_children(
            'standard::name,standard::type',
            Gio.FileQueryInfoFlags.NONE,
            null
        );
        let child;
        while ((child = enumerator.next_file(null)) !== null)
            deleteRecursive(file.get_child(child.get_name()));
        enumerator.close(null);
    }
    file.delete(null);
}

function roundedClip(cr, width, height, radius) {
    const r = Math.min(radius, width / 2, height / 2);
    cr.newSubPath();
    cr.arc(width - r, r, r, -Math.PI / 2, 0);
    cr.arc(width - r, height - r, r, 0, Math.PI / 2);
    cr.arc(r, height - r, r, Math.PI / 2, Math.PI);
    cr.arc(r, r, r, Math.PI, 1.5 * Math.PI);
    cr.closePath();
    cr.clip();
}

const MAX_CONCURRENT_THUMBS = 4;

class ThumbnailLoader {
    constructor() {
        this._cache = new Map();
        this._queue = [];
        this._inFlight = 0;
    }

    clearCache() {
        this._cache.clear();
    }

    destroy() {
        this._queue = [];
        this._cache.clear();
    }

    load(filePath, width, height, cancellable, onLoaded) {
        const key = `${filePath}:${width}x${height}`;
        const cached = this._cache.get(key);
        if (cached) {
            onLoaded(cached);
            return;
        }

        this._queue.push({key, filePath, width, height, cancellable, onLoaded});
        this._pump();
    }

    _pump() {
        while (this._inFlight < MAX_CONCURRENT_THUMBS && this._queue.length > 0) {
            const task = this._queue.shift();
            if (task.cancellable?.is_cancelled())
                continue;

            const cached = this._cache.get(task.key);
            if (cached) {
                task.onLoaded(cached);
                continue;
            }

            this._inFlight++;
            this._decodeTask(task);
        }
    }

    _decodeTask(task) {
        const {key, filePath, width, height, cancellable, onLoaded} = task;
        const finish = () => {
            this._inFlight--;
            this._pump();
        };

        Gio.File.new_for_path(filePath).read_async(
            GLib.PRIORITY_DEFAULT_IDLE,
            cancellable,
            (file, readRes) => {
                let stream = null;
                try {
                    stream = file.read_finish(readRes);
                } catch {
                    finish();
                    return;
                }

                GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(
                    stream,
                    width * 2,
                    height * 2,
                    true,
                    cancellable,
                    (_src, pixRes) => {
                        let pixbuf = null;
                        try {
                            const raw = GdkPixbuf.Pixbuf.new_from_stream_finish(pixRes);
                            const scale = Math.max(width / raw.get_width(), height / raw.get_height());
                            const scaledW = Math.max(width, Math.round(raw.get_width() * scale));
                            const scaledH = Math.max(height, Math.round(raw.get_height() * scale));
                            pixbuf = raw.scale_simple(scaledW, scaledH, GdkPixbuf.InterpType.BILINEAR);
                            this._cache.set(key, pixbuf);
                        } catch {
                            pixbuf = null;
                        } finally {
                            try {
                                stream.close(null);
                            } catch {
                                // Ignore stream close error.
                            }
                        }
                        if (pixbuf && !cancellable?.is_cancelled())
                            onLoaded(pixbuf);
                        finish();
                    }
                );
            }
        );
    }
}

function createUniformThumbnail(filePath, width, height, thumbnailLoader, cancellable) {
    const area = new Gtk.DrawingArea({
        width_request: width,
        height_request: height,
        hexpand: false,
        vexpand: false,
        halign: Gtk.Align.CENTER,
        valign: Gtk.Align.CENTER,
    });

    let pixbuf = null;
    let alive = true;
    area.connect('destroy', () => {
        alive = false;
    });

    area.set_draw_func((_widget, cr, w, h) => {
        roundedClip(cr, w, h, THUMB_RADIUS);
        if (pixbuf) {
            const dx = Math.round((w - pixbuf.get_width()) / 2);
            const dy = Math.round((h - pixbuf.get_height()) / 2);
            Gdk.cairo_set_source_pixbuf(cr, pixbuf, dx, dy);
            cr.paint();
        } else {
            cr.setSourceRGBA(0.5, 0.5, 0.5, 0.14);
            cr.paint();
        }
    });

    if (filePath) {
        thumbnailLoader.load(filePath, width, height, cancellable, loaded => {
            if (!alive)
                return;
            pixbuf = loaded;
            area.queue_draw();
        });
        return area;
    }

    const box = new Gtk.Overlay({
        width_request: width,
        height_request: height,
        hexpand: false,
        vexpand: false,
        halign: Gtk.Align.CENTER,
        valign: Gtk.Align.CENTER,
    });
    box.set_child(area);
    box.add_overlay(new Gtk.Image({
        icon_name: 'folder-download-symbolic',
        pixel_size: 20,
        halign: Gtk.Align.CENTER,
        valign: Gtk.Align.CENTER,
        css_classes: ['dim-label'],
    }));
    return box;
}

function createWallpaperGridFlowBox() {
    return new Gtk.FlowBox({
        selection_mode: Gtk.SelectionMode.NONE,
        homogeneous: true,
        max_children_per_line: 3,
        min_children_per_line: 2,
        row_spacing: 10,
        column_spacing: 10,
        margin_top: 10,
        margin_bottom: 14,
        margin_start: 12,
        margin_end: 12,
        valign: Gtk.Align.START,
    });
}

function createSelectableThumbnail(thumbnailWidget, {
    width,
    height,
    sensitive = true,
    tooltipText = null,
    onToggled = null,
}) {
    const overlay = new Gtk.Overlay({
        width_request: width,
        height_request: height,
        halign: Gtk.Align.CENTER,
        valign: Gtk.Align.CENTER,
    });
    overlay.set_child(thumbnailWidget);
    const checkIcon = new Gtk.Image({
        icon_name: 'object-select-symbolic',
        pixel_size: 14,
        halign: Gtk.Align.END,
        valign: Gtk.Align.END,
        margin_bottom: 6,
        margin_end: 6,
        visible: false,
        css_classes: ['osd', 'circular'],
    });
    overlay.add_overlay(checkIcon);
    const toggle = new Gtk.ToggleButton({
        child: overlay,
        sensitive,
        tooltip_text: tooltipText,
        css_classes: ['flat'],
    });
    toggle.connect('toggled', () => {
        checkIcon.visible = toggle.active;
        onToggled?.(toggle.active);
    });
    return toggle;
}

function createInteractiveThumbnail({
    filePath,
    width,
    height,
    thumbnailLoader,
    cancellable = null,
    active = false,
    onApply = null,
    onRemove = null,
}) {
    const overlay = new Gtk.Overlay({
        width_request: width,
        height_request: height,
        hexpand: false,
        vexpand: false,
        halign: Gtk.Align.CENTER,
        valign: Gtk.Align.CENTER,
    });

    const thumb = createUniformThumbnail(filePath, width, height, thumbnailLoader, cancellable);
    if (onApply) {
        const clickButton = new Gtk.Button({
            child: thumb,
            css_classes: ['flat'],
        });
        clickButton.set_margin_top(0);
        clickButton.set_margin_bottom(0);
        clickButton.set_margin_start(0);
        clickButton.set_margin_end(0);
        clickButton.connect('clicked', onApply);
        overlay.set_child(clickButton);
    } else {
        overlay.set_child(thumb);
    }

    if (active) {
        overlay.add_overlay(new Gtk.Image({
            icon_name: 'object-select-symbolic',
            pixel_size: 14,
            halign: Gtk.Align.END,
            valign: Gtk.Align.END,
            margin_bottom: 4,
            margin_end: 4,
            css_classes: ['osd', 'circular'],
        }));
    }

    if (onRemove) {
        const removeButton = new Gtk.Button({
            icon_name: 'window-close-symbolic',
            tooltip_text: _('Remove'),
            halign: Gtk.Align.END,
            valign: Gtk.Align.START,
            margin_top: 4,
            margin_end: 4,
            visible: false,
            css_classes: ['osd', 'circular'],
        });
        removeButton.connect('clicked', onRemove);
        overlay.add_overlay(removeButton);

        const motion = new Gtk.EventControllerMotion();
        motion.connect('enter', () => {
            removeButton.visible = true;
        });
        motion.connect('leave', () => {
            removeButton.visible = false;
        });
        overlay.add_controller(motion);
    }

    return overlay;
}

/**
 * Add Wallpapers download/install and installed-wallpaper grid chooser to General.
 *
 * @param {object} params Group parameters.
 * @param {Adw.PreferencesWindow} params.window Preferences window.
 * @param {Adw.PreferencesPage} params.page General preferences page.
 * @param {Gio.Settings} params.settings Extension settings.
 * @param {string} params.extensionPath Extension root directory path.
 */
export function addWallpapersGroup({window, page, settings, extensionPath}) {
    const backgroundSettings = new Gio.Settings({schema_id: BACKGROUND_SCHEMA});
    let interfaceSettings = null;
    try {
        interfaceSettings = new Gio.Settings({schema_id: INTERFACE_SCHEMA});
    } catch {
        interfaceSettings = null;
    }
    const scriptPath = `${extensionPath}/src/prefs/install-wallpaper.sh`;

    const group = new Adw.PreferencesGroup({
        title: _('Wallpapers'),
        description: _('Download wallpapers into ~/.local/share/backgrounds or choose an installed wallpaper.'),
    });
    page.add(group);

    const progressRow = new Adw.ActionRow({
        visible: false,
    });
    const progressBar = new Gtk.ProgressBar({
        show_text: true,
        hexpand: true,
        valign: Gtk.Align.CENTER,
    });
    const progressBox = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 12,
        margin_top: 8,
        margin_bottom: 8,
        margin_start: 12,
        margin_end: 12,
    });
    const stopButton = new Gtk.Button({
        label: _('Stop'),
        valign: Gtk.Align.CENTER,
        css_classes: ['destructive-action'],
    });
    progressBox.append(progressBar);
    progressBox.append(stopButton);
    progressRow.set_child(progressBox);

    let activeSubprocess = null;
    let activeCancellable = null;
    let pulseId = 0;
    let syncIdleId = 0;
    let installedPageOpen = false;
    let installedDirty = true;
    let installedThumbCancellable = null;
    const packThumbCancellable = new Gio.Cancellable();
    const thumbnailLoader = new ThumbnailLoader();
    const httpSession = new Soup.Session();
    const remoteThumbCache = new Map();
    let remoteBrowseCancellable = null;
    const packRows = [];

    const stopPulse = () => {
        if (pulseId) {
            GLib.source_remove(pulseId);
            pulseId = 0;
        }
    };

    const stopSyncIdle = () => {
        if (syncIdleId) {
            GLib.source_remove(syncIdleId);
            syncIdleId = 0;
        }
    };

    const applyPackWallpaper = pack => {
        const pair = pickPackWallpaperPair(pack.id);
        if (!pair)
            return;
        backgroundSettings.set_string(PICTURE_URI_KEY, pair.light.uri);
        backgroundSettings.set_string(PICTURE_URI_DARK_KEY, pair.dark.uri);
        window.add_toast(new Adw.Toast({
            title: _('Applied %s wallpaper').format(pack.name),
        }));
    };

    const setRowPreview = (entry, previewPath, installed) => {
        if (entry.previewWidget)
            entry.row.remove(entry.previewWidget);
        entry.previewWidget = createInteractiveThumbnail({
            filePath: previewPath,
            width: ROW_THUMB_WIDTH,
            height: ROW_THUMB_HEIGHT,
            thumbnailLoader,
            cancellable: packThumbCancellable,
            onApply: installed ? () => applyPackWallpaper(entry.pack) : null,
            onRemove: installed
                ? () => {
                    deleteRecursive(
                        Gio.File.new_for_path(`${userBackgroundsDir()}/${entry.pack.id}`)
                    );
                    syncAll({invalidateCache: true});
                }
                : null,
        });
        entry.row.add_prefix(entry.previewWidget);
    };

    const syncPackRows = () => {
        const currentLight = backgroundSettings.get_string(PICTURE_URI_KEY);
        const currentDark = backgroundSettings.get_string(PICTURE_URI_DARK_KEY);
        const preferDark = interfaceSettings?.get_string(COLOR_SCHEME_KEY) === 'prefer-dark';
        const busy = activeSubprocess !== null;
        progressRow.visible = busy;

        for (const entry of packRows) {
            const pair = pickPackWallpaperPair(entry.pack.id);
            const installed = pair !== null;
            const active = installed &&
                currentLight === pair.light.uri &&
                currentDark === pair.dark.uri;

            if (active)
                entry.row.subtitle = `${entry.pack.description} • ${_('Active')}`;
            else if (installed)
                entry.row.subtitle = `${entry.pack.description} • ${_('Installed')}`;
            else
                entry.row.subtitle = entry.pack.description;

            const previewPath = pair
                ? (preferDark ? pair.dark.path : pair.light.path)
                : null;
            if (entry.lastPreviewPath !== previewPath || entry.lastInstalled !== installed) {
                setRowPreview(entry, previewPath, installed);
                entry.lastPreviewPath = previewPath;
                entry.lastInstalled = installed;
            }

            entry.installButton.visible = !installed;
            entry.installButton.sensitive = !busy;
            entry.applyButton.visible = installed;
            entry.applyButton.sensitive = !active;
            entry.applyButton.label = active ? _('Active') : _('Apply');
        }
    };

    const installedNavRow = new Adw.ActionRow({
        title: _('All Installed Wallpapers'),
        subtitle: _('Browse wallpapers in ~/.local/share/backgrounds and system folders'),
        icon_name: 'preferences-desktop-wallpaper-symbolic',
        activatable: true,
    });
    installedNavRow.add_suffix(new Gtk.Image({
        icon_name: 'go-next-symbolic',
        valign: Gtk.Align.CENTER,
        css_classes: ['dim-label'],
    }));

    const flowBox = createWallpaperGridFlowBox();
    const scrolled = new Gtk.ScrolledWindow({
        child: flowBox,
        vexpand: true,
        hexpand: true,
    });
    const headerBar = new Adw.HeaderBar();
    const selectModeButton = new Gtk.ToggleButton({
        icon_name: 'object-select-symbolic',
        tooltip_text: _('Select Wallpapers to Remove'),
    });
    const selectAllRemoveButton = new Gtk.Button({
        label: _('Select All'),
        visible: false,
    });
    const removeSelectedButton = new Gtk.Button({
        label: _('Remove (0)'),
        visible: false,
        sensitive: false,
        css_classes: ['destructive-action'],
    });
    const addImagesHeaderButton = new Gtk.Button({
        icon_name: 'list-add-symbolic',
        tooltip_text: _('Add Images from Computer'),
    });
    const addFolderHeaderButton = new Gtk.Button({
        icon_name: 'folder-open-symbolic',
        tooltip_text: _('Add Folder from Computer'),
    });
    const refreshButton = new Gtk.Button({
        icon_name: 'view-refresh-symbolic',
        tooltip_text: _('Refresh Installed Wallpapers'),
    });
    headerBar.pack_start(selectModeButton);
    headerBar.pack_start(selectAllRemoveButton);
    headerBar.pack_end(refreshButton);
    headerBar.pack_end(addFolderHeaderButton);
    headerBar.pack_end(addImagesHeaderButton);
    headerBar.pack_end(removeSelectedButton);

    const installedToolbar = new Adw.ToolbarView();
    installedToolbar.add_top_bar(headerBar);
    installedToolbar.set_content(scrolled);
    const installedSubpage = new Adw.NavigationPage({
        title: _('Installed Wallpapers'),
        child: installedToolbar,
    });
    installedNavRow.connect('activated', () => {
        if (window._preferencesLayout)
            window._preferencesLayout.pushSubpage(installedSubpage);
        else
            window.push_subpage(installedSubpage);
    });

    const selectedToRemove = new Set();
    let removableToggles = [];

    const syncRemoveActions = () => {
        const selecting = selectModeButton.active;
        selectAllRemoveButton.visible = selecting;
        removeSelectedButton.visible = selecting;
        addImagesHeaderButton.visible = !selecting;
        addFolderHeaderButton.visible = !selecting;
        refreshButton.visible = !selecting;
        const count = selectedToRemove.size;
        removeSelectedButton.label = _('Remove (%d)').format(count);
        removeSelectedButton.sensitive = count > 0;
        selectAllRemoveButton.label = removableToggles.length > 0 && count === removableToggles.length
            ? _('Clear')
            : _('Select All');
    };

    const rebuildInstalledWallpapers = () => {
        installedDirty = false;
        installedThumbCancellable?.cancel();
        installedThumbCancellable = new Gio.Cancellable();
        selectedToRemove.clear();
        removableToggles = [];

        let child;
        while ((child = flowBox.get_first_child()) !== null)
            flowBox.remove(child);

        const currentLight = backgroundSettings.get_string(PICTURE_URI_KEY);
        const currentDark = backgroundSettings.get_string(PICTURE_URI_DARK_KEY);
        const selecting = selectModeButton.active;

        for (const item of discoverAllWallpapers()) {
            const active = currentLight === item.uri || currentDark === item.uri;
            const tile = new Gtk.Box({
                orientation: Gtk.Orientation.VERTICAL,
                spacing: 6,
                halign: Gtk.Align.CENTER,
            });
            if (selecting) {
                const toggle = createSelectableThumbnail(
                    createUniformThumbnail(
                        item.path,
                        GRID_THUMB_WIDTH,
                        GRID_THUMB_HEIGHT,
                        thumbnailLoader,
                        installedThumbCancellable
                    ),
                    {
                        width: GRID_THUMB_WIDTH,
                        height: GRID_THUMB_HEIGHT,
                        sensitive: item.isUserScope,
                        tooltipText: item.isUserScope
                            ? item.name
                            : _('System wallpapers cannot be removed'),
                        onToggled: active => {
                            if (active)
                                selectedToRemove.add(item.path);
                            else
                                selectedToRemove.delete(item.path);
                            syncRemoveActions();
                        },
                    }
                );
                if (item.isUserScope)
                    removableToggles.push(toggle);
                tile.append(toggle);
            } else {
                tile.append(createInteractiveThumbnail({
                    filePath: item.path,
                    width: GRID_THUMB_WIDTH,
                    height: GRID_THUMB_HEIGHT,
                    thumbnailLoader,
                    cancellable: installedThumbCancellable,
                    active,
                    onApply: () => {
                        backgroundSettings.set_string(PICTURE_URI_KEY, item.uri);
                        backgroundSettings.set_string(PICTURE_URI_DARK_KEY, item.uri);
                        window.add_toast(new Adw.Toast({
                            title: _('Applied wallpaper %s').format(item.name),
                        }));
                    },
                    onRemove: item.isUserScope
                        ? () => {
                            deleteRecursive(Gio.File.new_for_path(item.path));
                            syncAll({invalidateCache: true});
                            window.add_toast(new Adw.Toast({
                                title: _('Removed %s').format(item.name),
                            }));
                        }
                        : null,
                }));
            }
            tile.append(new Gtk.Label({
                label: item.name,
                ellipsize: Pango.EllipsizeMode.END,
                max_width_chars: 20,
                css_classes: active ? ['caption', 'accent'] : ['caption', 'dim-label'],
            }));
            flowBox.append(tile);
        }
        syncRemoveActions();
    };

    selectModeButton.connect('toggled', () => {
        if (installedPageOpen)
            rebuildInstalledWallpapers();
        else
            syncRemoveActions();
    });

    selectAllRemoveButton.connect('clicked', () => {
        const selectAll = selectedToRemove.size !== removableToggles.length;
        for (const toggle of removableToggles)
            toggle.active = selectAll;
    });

    removeSelectedButton.connect('clicked', () => {
        const paths = [...selectedToRemove];
        if (!paths.length)
            return;
        for (const path of paths) {
            try {
                deleteRecursive(Gio.File.new_for_path(path));
            } catch {
                // Ignore deletion errors.
            }
        }
        selectModeButton.active = false;
        syncAll({invalidateCache: true});
        window.add_toast(new Adw.Toast({
            title: paths.length === 1
                ? _('Removed 1 wallpaper')
                : _('Removed %d wallpapers').format(paths.length),
        }));
    });

    const syncAll = ({invalidateCache = false} = {}) => {
        if (invalidateCache)
            thumbnailLoader.clearCache();
        syncPackRows();
        if (installedPageOpen)
            rebuildInstalledWallpapers();
        else
            installedDirty = true;
    };

    let initialSyncDone = false;
    const scheduleSync = () => {
        if (!initialSyncDone || syncIdleId)
            return;

        syncIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            syncIdleId = 0;
            syncAll();
            return GLib.SOURCE_REMOVE;
        });
    };

    installedSubpage.connect('showing', () => {
        installedPageOpen = true;
        if (installedDirty)
            rebuildInstalledWallpapers();
    });
    installedSubpage.connect('hidden', () => {
        installedPageOpen = false;
        installedThumbCancellable?.cancel();
        installedThumbCancellable = null;
    });

    const readStreamLines = (stream, cancellable) => {
        stream.read_line_async(GLib.PRIORITY_DEFAULT, cancellable, (source, res) => {
            try {
                const [line] = source.read_line_finish_utf8(res);
                if (line === null)
                    return;
                const trimmed = line.trim();
                if (trimmed)
                    progressBar.text = trimmed.slice(0, 60);
                readStreamLines(stream, cancellable);
            } catch {
                // Stream closed or cancelled.
            }
        });
    };

    const runInstaller = (args, displayName, {onSuccess = null, onFailure = null} = {}) => {
        if (activeSubprocess)
            return;

        progressBar.text = _('Downloading %s wallpapers...').format(displayName);
        const cancellable = new Gio.Cancellable();
        activeCancellable = cancellable;

        try {
            const proc = Gio.Subprocess.new(
                ['bash', scriptPath, ...args],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE
            );
            activeSubprocess = proc;
            stopPulse();
            pulseId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 80, () => {
                progressBar.pulse();
                return GLib.SOURCE_CONTINUE;
            });
            syncPackRows();

            const stdout = new Gio.DataInputStream({
                base_stream: proc.get_stdout_pipe(),
            });
            readStreamLines(stdout, cancellable);

            proc.wait_check_async(cancellable, (source, res) => {
                let success = false;
                let errorMessage = null;
                try {
                    success = source.wait_check_finish(res);
                } catch (e) {
                    if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        errorMessage = e.message;
                }

                stopPulse();
                activeSubprocess = null;
                activeCancellable = null;
                syncAll({invalidateCache: true});

                if (success) {
                    if (onSuccess) {
                        onSuccess();
                    } else {
                        window.add_toast(new Adw.Toast({
                            title: _('%s wallpapers installed').format(displayName),
                        }));
                    }
                } else {
                    onFailure?.();
                    if (errorMessage) {
                        window.add_toast(new Adw.Toast({
                            title: _('Failed to install %s: %s').format(displayName, errorMessage),
                        }));
                    }
                }
            });
        } catch (e) {
            stopPulse();
            activeSubprocess = null;
            activeCancellable = null;
            syncPackRows();
            onFailure?.();
            window.add_toast(new Adw.Toast({
                title: _('Failed to start installer: %s').format(e.message),
            }));
        }
    };

    const runInstall = pack => runInstaller([pack.id], pack.name);

    const importWallpaperFiles = async (sourcePaths, subFolder = 'custom') => {
        if (!sourcePaths.length) {
            window.add_toast(new Adw.Toast({
                title: _('No supported image files found'),
            }));
            return;
        }
        const safeSub = subFolder.replace(/[^A-Za-z0-9._-]/g, '') || 'custom';
        const destDirPath = `${userBackgroundsDir()}/${safeSub}`;
        const destDir = Gio.File.new_for_path(destDirPath);
        if (!destDir.query_exists(null))
            destDir.make_directory_with_parents(null);

        const copyFileAsync = (srcFile, destFile) => new Promise((resolve, reject) => {
            srcFile.copy_async(
                destFile,
                Gio.FileCopyFlags.OVERWRITE,
                GLib.PRIORITY_DEFAULT,
                null,
                null,
                (source, res) => {
                    try {
                        resolve(source.copy_finish(res));
                    } catch (e) {
                        reject(e);
                    }
                }
            );
        });

        let copied = 0;
        for (const srcPath of sourcePaths) {
            const srcFile = Gio.File.new_for_path(srcPath);
            const basename = srcFile.get_basename();
            if (!basename)
                continue;
            const destFile = destDir.get_child(basename);
            try {
                await copyFileAsync(srcFile, destFile);
                copied++;
            } catch {
                // Skip unreadable files.
            }
        }

        if (copied > 0) {
            syncAll({invalidateCache: true});
            window.add_toast(new Adw.Toast({
                title: copied === 1
                    ? _('Added 1 wallpaper')
                    : _('Added %d wallpapers').format(copied),
            }));
        } else {
            window.add_toast(new Adw.Toast({
                title: _('Failed to import selected wallpapers'),
            }));
        }
    };

    const pickLocalImages = () => {
        const filter = new Gtk.FileFilter();
        filter.set_name(_('Images (PNG, JPEG, WebP)'));
        for (const pattern of ['*.png', '*.jpg', '*.jpeg', '*.webp', '*.PNG', '*.JPG', '*.JPEG', '*.WEBP'])
            filter.add_pattern(pattern);

        const filters = new Gio.ListStore({item_type: Gtk.FileFilter});
        filters.append(filter);

        const dialog = new Gtk.FileDialog({
            title: _('Choose Wallpapers'),
            filters,
            default_filter: filter,
        });
        dialog.open_multiple(window, null, (source, res) => {
            try {
                const files = source.open_multiple_finish(res);
                const paths = [];
                for (let i = 0; i < files.get_n_items(); i++) {
                    const file = files.get_item(i);
                    const path = file?.get_path();
                    if (path)
                        paths.push(path);
                }
                importWallpaperFiles(paths, 'custom');
            } catch {
                // Cancelled by user.
            }
        });
    };

    const pickLocalFolder = () => {
        const dialog = new Gtk.FileDialog({
            title: _('Choose Wallpaper Folder'),
        });
        dialog.select_folder(window, null, (source, res) => {
            try {
                const folder = source.select_folder_finish(res);
                const folderPath = folder?.get_path();
                if (!folderPath)
                    return;
                const found = [];
                collectWallpaperImages(folderPath, true, found);
                importWallpaperFiles(
                    found.map(item => item.path),
                    folder.get_basename() || 'custom'
                );
            } catch {
                // Cancelled by user.
            }
        });
    };

    const openRepositoryPicker = (stagingDir, collectionName) => {
        const cleanupStaging = () => {
            try {
                deleteRecursive(Gio.File.new_for_path(stagingDir));
            } catch {
                // Ignore cleanup errors.
            }
        };

        const found = [];
        collectWallpaperImages(stagingDir, true, found);
        found.sort((a, b) =>
            a.name.localeCompare(b.name, undefined, {sensitivity: 'base'})
        );
        if (!found.length) {
            cleanupStaging();
            window.add_toast(new Adw.Toast({
                title: _('No supported image files found in repository'),
            }));
            return;
        }

        const pickerCancellable = new Gio.Cancellable();
        const selected = new Set();
        const itemToggles = [];

        const pickerFlow = createWallpaperGridFlowBox();
        const pickerScrolled = new Gtk.ScrolledWindow({
            child: pickerFlow,
            vexpand: true,
            hexpand: true,
        });

        const pickerHeader = new Adw.HeaderBar();
        const selectAllButton = new Gtk.Button({
            label: _('Select All'),
        });
        const saveButton = new Gtk.Button({
            label: _('Save (0)'),
            sensitive: false,
            css_classes: ['suggested-action'],
        });
        pickerHeader.pack_start(selectAllButton);
        pickerHeader.pack_end(saveButton);

        const syncPickerActions = () => {
            const count = selected.size;
            saveButton.label = _('Save (%d)').format(count);
            saveButton.sensitive = count > 0;
            selectAllButton.label = count === found.length
                ? _('Clear')
                : _('Select All');
        };

        for (const item of found) {
            const toggle = createSelectableThumbnail(
                createUniformThumbnail(
                    item.path,
                    GRID_THUMB_WIDTH,
                    GRID_THUMB_HEIGHT,
                    thumbnailLoader,
                    pickerCancellable
                ),
                {
                    width: GRID_THUMB_WIDTH,
                    height: GRID_THUMB_HEIGHT,
                    onToggled: active => {
                        if (active)
                            selected.add(item.path);
                        else
                            selected.delete(item.path);
                        syncPickerActions();
                    },
                }
            );
            itemToggles.push(toggle);

            const tile = new Gtk.Box({
                orientation: Gtk.Orientation.VERTICAL,
                spacing: 6,
                halign: Gtk.Align.CENTER,
            });
            tile.append(toggle);
            tile.append(new Gtk.Label({
                label: item.name,
                ellipsize: Pango.EllipsizeMode.END,
                max_width_chars: 20,
                css_classes: ['caption', 'dim-label'],
            }));
            pickerFlow.append(tile);
        }

        selectAllButton.connect('clicked', () => {
            const selectAll = selected.size !== found.length;
            for (const toggle of itemToggles)
                toggle.active = selectAll;
        });

        const pickerToolbar = new Adw.ToolbarView();
        pickerToolbar.add_top_bar(pickerHeader);
        pickerToolbar.set_content(pickerScrolled);
        const pickerSubpage = new Adw.NavigationPage({
            title: _('Select Wallpapers (%s)').format(collectionName),
            child: pickerToolbar,
        });

        let saving = false;
        saveButton.connect('clicked', async () => {
            saving = true;
            saveButton.sensitive = false;
            pickerCancellable.cancel();
            pickerToolbar.get_ancestor(Adw.NavigationView)?.pop();
            try {
                await importWallpaperFiles([...selected], collectionName);
            } finally {
                cleanupStaging();
            }
        });

        pickerSubpage.connect('hidden', () => {
            pickerCancellable.cancel();
            if (!saving)
                cleanupStaging();
        });

        if (window._preferencesLayout)
            window._preferencesLayout.pushSubpage(pickerSubpage);
        else
            window.push_subpage(pickerSubpage);
    };

    const createRemoteThumbnail = (rawUrl, width, height, cancellable) => {
        const area = new Gtk.DrawingArea({
            width_request: width,
            height_request: height,
            hexpand: false,
            vexpand: false,
            halign: Gtk.Align.CENTER,
            valign: Gtk.Align.CENTER,
        });
        let pixbuf = remoteThumbCache.get(rawUrl) ?? null;
        let alive = true;
        area.connect('destroy', () => {
            alive = false;
        });
        area.set_draw_func((_widget, cr, w, h) => {
            roundedClip(cr, w, h, THUMB_RADIUS);
            if (pixbuf) {
                const dx = Math.round((w - pixbuf.get_width()) / 2);
                const dy = Math.round((h - pixbuf.get_height()) / 2);
                Gdk.cairo_set_source_pixbuf(cr, pixbuf, dx, dy);
                cr.paint();
            } else {
                cr.setSourceRGBA(0.5, 0.5, 0.5, 0.14);
                cr.paint();
            }
        });
        if (!pixbuf) {
            const msg = Soup.Message.new('GET', rawUrl);
            msg.request_headers.append('User-Agent', 'Simple-Taskbar');
            httpSession.send_async(msg, GLib.PRIORITY_DEFAULT, cancellable, (_src, res) => {
                let stream = null;
                try {
                    stream = httpSession.send_finish(res);
                    if (msg.status_code < 200 || msg.status_code >= 300) {
                        stream?.close(null);
                        return;
                    }
                } catch {
                    return;
                }
                GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(
                    stream,
                    width * 2,
                    height * 2,
                    true,
                    cancellable,
                    (_pixSrc, pixRes) => {
                        let scaled = null;
                        try {
                            const raw = GdkPixbuf.Pixbuf.new_from_stream_finish(pixRes);
                            const scale = Math.max(width / raw.get_width(), height / raw.get_height());
                            const scaledW = Math.max(1, Math.round(raw.get_width() * scale));
                            const scaledH = Math.max(1, Math.round(raw.get_height() * scale));
                            scaled = raw.scale_simple(scaledW, scaledH, GdkPixbuf.InterpType.BILINEAR);
                            if (scaled)
                                remoteThumbCache.set(rawUrl, scaled);
                        } catch {
                            // Ignore decode or cancellation errors.
                        } finally {
                            try {
                                stream.close(null);
                            } catch {
                                // Ignore close error.
                            }
                        }
                        if (alive && scaled && !cancellable?.is_cancelled()) {
                            pixbuf = scaled;
                            area.queue_draw();
                        }
                    }
                );
            });
        }
        return area;
    };

    const downloadSelectedRemoteWallpapers = async (items, collectionName) => {
        if (!items.length)
            return;
        const safeSub = collectionName.replace(/[^A-Za-z0-9._-]/g, '') || 'custom-repo';
        const destDirPath = `${userBackgroundsDir()}/${safeSub}`;
        const destDir = Gio.File.new_for_path(destDirPath);
        if (!destDir.query_exists(null))
            destDir.make_directory_with_parents(null);

        const dlCancellable = new Gio.Cancellable();
        activeCancellable = dlCancellable;
        progressRow.visible = true;
        progressBar.fraction = 0;
        progressBar.text = _('Downloading %d selected wallpapers...').format(items.length);

        let saved = 0;
        try {
            for (let i = 0; i < items.length; i++) {
                if (dlCancellable.is_cancelled())
                    break;
                const item = items[i];
                progressBar.text = _('Downloading %s (%d/%d)').format(item.name, i + 1, items.length);
                progressBar.fraction = i / items.length;
                try {
                    const bytes = await sendSoupReadBytes(httpSession, item.rawUrl, dlCancellable);
                    const destFile = destDir.get_child(item.name);
                    destFile.replace_contents(
                        bytes.get_data(),
                        null,
                        false,
                        Gio.FileCreateFlags.REPLACE_DESTINATION,
                        dlCancellable
                    );
                    saved++;
                } catch (e) {
                    if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        break;
                }
            }
        } finally {
            activeCancellable = null;
            progressBar.fraction = 0;
            syncPackRows();
            syncAll({invalidateCache: true});
        }

        if (saved > 0) {
            window.add_toast(new Adw.Toast({
                title: saved === 1
                    ? _('Saved 1 wallpaper to %s').format(safeSub)
                    : _('Saved %d wallpapers to %s').format(saved, safeSub),
            }));
        } else if (!dlCancellable.is_cancelled()) {
            window.add_toast(new Adw.Toast({
                title: _('Failed to download selected wallpapers'),
            }));
        }
    };

    const openRemoteRepositoryPicker = (entries, collectionName) => {
        if (!entries.length) {
            window.add_toast(new Adw.Toast({
                title: _('No supported image files found in repository'),
            }));
            return;
        }

        const safeSub = collectionName.replace(/[^A-Za-z0-9._-]/g, '') || 'custom-repo';
        const initialLight = backgroundSettings.get_string(PICTURE_URI_KEY);
        const initialDark = backgroundSettings.get_string(PICTURE_URI_DARK_KEY);
        const pickerCancellable = new Gio.Cancellable();
        const selected = new Map();
        let itemToggles = [];
        let loadedCount = 0;
        let activeRemoteUrl = null;

        const pickerFlow = createWallpaperGridFlowBox();
        const loadMoreButton = new Gtk.Button({
            label: _('Load More'),
            halign: Gtk.Align.CENTER,
            margin_bottom: 16,
        });
        const pickerContentBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 8,
        });
        pickerContentBox.append(pickerFlow);
        pickerContentBox.append(loadMoreButton);

        const pickerScrolled = new Gtk.ScrolledWindow({
            child: pickerContentBox,
            vexpand: true,
            hexpand: true,
        });

        const pickerHeader = new Adw.HeaderBar();
        const selectModeButton = new Gtk.ToggleButton({
            icon_name: 'object-select-symbolic',
            tooltip_text: _('Select Multiple Wallpapers to Save'),
        });
        const selectAllButton = new Gtk.Button({
            label: _('Select All'),
            visible: false,
        });
        const revertButton = new Gtk.Button({
            icon_name: 'edit-undo-symbolic',
            label: _('Revert'),
            tooltip_text: _('Revert to Previous Wallpaper'),
            sensitive: false,
        });
        const saveButton = new Gtk.Button({
            label: _('Save (0)'),
            visible: false,
            sensitive: false,
            css_classes: ['suggested-action'],
        });
        pickerHeader.pack_start(selectModeButton);
        pickerHeader.pack_start(selectAllButton);
        pickerHeader.pack_end(saveButton);
        pickerHeader.pack_end(revertButton);

        const syncPickerActions = () => {
            const selecting = selectModeButton.active;
            selectAllButton.visible = selecting;
            saveButton.visible = selecting;
            const count = selected.size;
            saveButton.label = _('Save (%d)').format(count);
            saveButton.sensitive = count > 0;
            selectAllButton.label = itemToggles.length > 0 && count === itemToggles.length
                ? _('Clear')
                : _('Select All');
            const remaining = entries.length - loadedCount;
            loadMoreButton.visible = remaining > 0;
            if (remaining > 0)
                loadMoreButton.label = _('Load More (%d remaining)').format(remaining);
        };

        const applyRemoteWallpaper = async item => {
            const destDirPath = `${userBackgroundsDir()}/${safeSub}`;
            const destDir = Gio.File.new_for_path(destDirPath);
            if (!destDir.query_exists(null))
                destDir.make_directory_with_parents(null);
            const destFile = destDir.get_child(item.name);

            try {
                if (!destFile.query_exists(null)) {
                    const bytes = await sendSoupReadBytes(httpSession, item.rawUrl, pickerCancellable);
                    destFile.replace_contents(
                        bytes.get_data(),
                        null,
                        false,
                        Gio.FileCreateFlags.REPLACE_DESTINATION,
                        pickerCancellable
                    );
                }
                const uri = destFile.get_uri();
                backgroundSettings.set_string(PICTURE_URI_KEY, uri);
                backgroundSettings.set_string(PICTURE_URI_DARK_KEY, uri);
                activeRemoteUrl = item.rawUrl;
                revertButton.sensitive = true;
                syncAll({invalidateCache: true});
                window.add_toast(new Adw.Toast({
                    title: _('Applied wallpaper %s').format(item.name),
                }));
            } catch (e) {
                if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                    window.add_toast(new Adw.Toast({
                        title: _('Failed to apply %s: %s').format(item.name, e.message),
                    }));
                }
            }
        };

        const renderVisibleEntries = () => {
            let child;
            while ((child = pickerFlow.get_first_child()) !== null)
                pickerFlow.remove(child);
            itemToggles = [];

            const selecting = selectModeButton.active;
            const visibleSlice = entries.slice(0, loadedCount);
            for (const item of visibleSlice) {
                const thumb = createRemoteThumbnail(
                    item.rawUrl,
                    GRID_THUMB_WIDTH,
                    GRID_THUMB_HEIGHT,
                    pickerCancellable
                );
                let control;
                if (selecting) {
                    const toggle = createSelectableThumbnail(thumb, {
                        width: GRID_THUMB_WIDTH,
                        height: GRID_THUMB_HEIGHT,
                        onToggled: active => {
                            if (active)
                                selected.set(item.rawUrl, item);
                            else
                                selected.delete(item.rawUrl);
                            syncPickerActions();
                        },
                    });
                    if (selected.has(item.rawUrl))
                        toggle.active = true;
                    itemToggles.push(toggle);
                    control = toggle;
                } else {
                    const overlay = new Gtk.Overlay({
                        width_request: GRID_THUMB_WIDTH,
                        height_request: GRID_THUMB_HEIGHT,
                        halign: Gtk.Align.CENTER,
                        valign: Gtk.Align.CENTER,
                    });
                    const clickBtn = new Gtk.Button({
                        child: thumb,
                        tooltip_text: _('Click to apply %s').format(item.name),
                        css_classes: ['flat'],
                    });
                    clickBtn.connect('clicked', () => applyRemoteWallpaper(item));
                    overlay.set_child(clickBtn);
                    if (activeRemoteUrl === item.rawUrl) {
                        overlay.add_overlay(new Gtk.Image({
                            icon_name: 'object-select-symbolic',
                            pixel_size: 14,
                            halign: Gtk.Align.END,
                            valign: Gtk.Align.END,
                            margin_bottom: 6,
                            margin_end: 6,
                            css_classes: ['osd', 'circular'],
                        }));
                    }
                    control = overlay;
                }

                const tile = new Gtk.Box({
                    orientation: Gtk.Orientation.VERTICAL,
                    spacing: 6,
                    halign: Gtk.Align.CENTER,
                });
                tile.append(control);
                tile.append(new Gtk.Label({
                    label: item.name,
                    ellipsize: Pango.EllipsizeMode.END,
                    max_width_chars: 24,
                    css_classes: activeRemoteUrl === item.rawUrl
                        ? ['caption', 'accent']
                        : ['caption', 'dim-label'],
                }));
                pickerFlow.append(tile);
            }
            syncPickerActions();
        };

        const appendPage = () => {
            loadedCount = Math.min(entries.length, loadedCount + REMOTE_PAGE_SIZE);
            renderVisibleEntries();
        };

        selectModeButton.connect('toggled', renderVisibleEntries);
        loadMoreButton.connect('clicked', appendPage);
        selectAllButton.connect('clicked', () => {
            const selectAll = selected.size !== itemToggles.length;
            for (const toggle of itemToggles)
                toggle.active = selectAll;
        });
        revertButton.connect('clicked', () => {
            backgroundSettings.set_string(PICTURE_URI_KEY, initialLight);
            backgroundSettings.set_string(PICTURE_URI_DARK_KEY, initialDark);
            activeRemoteUrl = null;
            revertButton.sensitive = false;
            renderVisibleEntries();
            window.add_toast(new Adw.Toast({
                title: _('Reverted to previous wallpaper'),
            }));
        });

        appendPage();

        const pickerToolbar = new Adw.ToolbarView();
        pickerToolbar.add_top_bar(pickerHeader);
        pickerToolbar.set_content(pickerScrolled);
        const pickerSubpage = new Adw.NavigationPage({
            title: _('Online Gallery (%s)').format(collectionName),
            child: pickerToolbar,
        });

        saveButton.connect('clicked', () => {
            const itemsToSave = [...selected.values()];
            pickerCancellable.cancel();
            pickerToolbar.get_ancestor(Adw.NavigationView)?.pop();
            downloadSelectedRemoteWallpapers(itemsToSave, collectionName);
        });

        pickerSubpage.connect('hidden', () => {
            pickerCancellable.cancel();
        });

        if (window._preferencesLayout)
            window._preferencesLayout.pushSubpage(pickerSubpage);
        else
            window.push_subpage(pickerSubpage);
    };

    const stageAndBrowseRepository = (url, collectionName) => {
        if (activeSubprocess)
            return;

        const gh = parseGitHubRepo(url);
        if (gh) {
            remoteBrowseCancellable?.cancel();
            const cancellable = new Gio.Cancellable();
            remoteBrowseCancellable = cancellable;
            activeCancellable = cancellable;
            progressRow.visible = true;
            progressBar.text = _('Fetching %s image list...').format(collectionName);
            stopPulse();
            pulseId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 80, () => {
                progressBar.pulse();
                return GLib.SOURCE_CONTINUE;
            });

            fetchGitHubImageEntries(httpSession, gh.owner, gh.repo, cancellable)
                .then(entries => {
                    stopPulse();
                    if (activeCancellable === cancellable)
                        activeCancellable = null;
                    if (remoteBrowseCancellable === cancellable)
                        remoteBrowseCancellable = null;
                    syncPackRows();
                    openRemoteRepositoryPicker(entries, collectionName);
                })
                .catch(e => {
                    stopPulse();
                    if (activeCancellable === cancellable)
                        activeCancellable = null;
                    if (remoteBrowseCancellable === cancellable)
                        remoteBrowseCancellable = null;
                    syncPackRows();
                    if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                        window.add_toast(new Adw.Toast({
                            title: _('Failed to load %s: %s').format(collectionName, e.message),
                        }));
                    }
                });
            return;
        }

        const stagingDir = GLib.dir_make_tmp('simple-taskbar-repo-XXXXXX');
        runInstaller(['stage-repo', url, stagingDir], collectionName, {
            onSuccess: () => openRepositoryPicker(stagingDir, collectionName),
            onFailure: () => {
                try {
                    deleteRecursive(Gio.File.new_for_path(stagingDir));
                } catch {
                    // Ignore cleanup errors.
                }
            },
        });
    };

    const promptRepositoryDownload = () => {
        if (activeSubprocess)
            return;

        const dialog = new Adw.AlertDialog({
            heading: _('Download from Wallpaper Repository'),
            body: _('Enter a Git repository URL to browse and select wallpapers for your collection.'),
        });
        dialog.add_response('cancel', _('Cancel'));
        dialog.add_response('browse', _('Browse Images'));
        dialog.set_response_appearance('browse', Adw.ResponseAppearance.SUGGESTED);
        dialog.set_default_response('browse');

        const box = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 10,
            margin_top: 6,
        });
        const urlEntry = new Gtk.Entry({
            placeholder_text: 'https://github.com/user/wallpapers.git',
            activates_default: true,
        });
        const nameEntry = new Gtk.Entry({
            placeholder_text: _('Collection name (optional)'),
            activates_default: true,
        });
        box.append(urlEntry);
        box.append(nameEntry);
        dialog.set_extra_child(box);

        dialog.connect('response', (_dlg, response) => {
            if (response !== 'browse')
                return;
            const url = urlEntry.get_text().trim();
            if (!url)
                return;
            const customName = nameEntry.get_text().trim();
            const collectionName = customName ||
                GLib.path_get_basename(url).replace(/\.git$/i, '') ||
                'custom-repo';
            stageAndBrowseRepository(url, collectionName);
        });
        dialog.present(window);
    };

    const openOnlineGallery = () => {
        const galleryPage = new Adw.PreferencesPage();
        const reposGroup = new Adw.PreferencesGroup({
            title: _('Popular Wallpaper Repositories'),
            description: _('Browse a repository and pick individual images to save to your collection'),
        });
        for (const repo of getPopularWallpaperRepositories()) {
            const row = new Adw.ActionRow({
                title: repo.name,
                subtitle: repo.description,
                activatable: true,
            });
            row.set_title_lines(1);
            row.set_subtitle_lines(2);
            const browseButton = new Gtk.Button({
                label: _('Browse'),
                valign: Gtk.Align.CENTER,
                css_classes: ['suggested-action'],
            });
            browseButton.connect('clicked', () => {
                galleryToolbar.get_ancestor(Adw.NavigationView)?.pop();
                stageAndBrowseRepository(repo.url, repo.id);
            });
            row.connect('activated', () => {
                galleryToolbar.get_ancestor(Adw.NavigationView)?.pop();
                stageAndBrowseRepository(repo.url, repo.id);
            });
            row.add_suffix(browseButton);
            reposGroup.add(row);
        }

        const customGroup = new Adw.PreferencesGroup({
            title: _('Custom Source'),
        });
        const customRepoRow = new Adw.ActionRow({
            title: _('Custom Git Repository'),
            subtitle: _('Enter any Git repository URL to browse its wallpapers'),
            icon_name: 'folder-download-symbolic',
            activatable: true,
        });
        customRepoRow.add_suffix(new Gtk.Image({
            icon_name: 'go-next-symbolic',
            valign: Gtk.Align.CENTER,
            css_classes: ['dim-label'],
        }));
        customRepoRow.connect('activated', () => {
            galleryToolbar.get_ancestor(Adw.NavigationView)?.pop();
            promptRepositoryDownload();
        });
        customGroup.add(customRepoRow);

        galleryPage.add(reposGroup);
        galleryPage.add(customGroup);

        const galleryToolbar = new Adw.ToolbarView();
        galleryToolbar.add_top_bar(new Adw.HeaderBar());
        galleryToolbar.set_content(galleryPage);
        const gallerySubpage = new Adw.NavigationPage({
            title: _('Online Gallery'),
            child: galleryToolbar,
        });

        if (window._preferencesLayout)
            window._preferencesLayout.pushSubpage(gallerySubpage);
        else
            window.push_subpage(gallerySubpage);
    };

    addImagesHeaderButton.connect('clicked', pickLocalImages);
    addFolderHeaderButton.connect('clicked', pickLocalFolder);

    stopButton.connect('clicked', () => {
        activeSubprocess?.force_exit();
        activeCancellable?.cancel();
    });

    refreshButton.connect('clicked', () => syncAll({invalidateCache: true}));

    for (const pack of getWallpaperPacks()) {
        const row = new Adw.ActionRow({
            title: pack.name,
            subtitle: pack.description,
            activatable: true,
        });
        row.set_title_lines(1);
        row.set_subtitle_lines(2);
        row.connect('activated', () => {
            if (pickPackWallpaperPair(pack.id))
                applyPackWallpaper(pack);
        });

        const applyButton = new Gtk.Button({
            label: _('Apply'),
            valign: Gtk.Align.CENTER,
        });
        applyButton.connect('clicked', () => applyPackWallpaper(pack));

        const installButton = new Gtk.Button({
            label: _('Install'),
            valign: Gtk.Align.CENTER,
            css_classes: ['suggested-action'],
        });
        installButton.connect('clicked', () => runInstall(pack));

        row.add_suffix(applyButton);
        row.add_suffix(installButton);
        group.add(row);
        packRows.push({
            pack,
            row,
            applyButton,
            installButton,
            previewWidget: null,
            lastPreviewPath: undefined,
            lastInstalled: undefined,
        });
    }

    const preserveRow = new Adw.SwitchRow({
        title: _('Preserve Wallpaper'),
        subtitle: _('Keep your current wallpaper instead of switching automatically with Ubuntu, macOS Dock, or Windows presets'),
    });
    settings.bind(
        'preserve-wallpaper',
        preserveRow,
        'active',
        Gio.SettingsBindFlags.DEFAULT
    );

    const addImagesRow = new Adw.ActionRow({
        title: _('Add Images from Computer'),
        subtitle: _('Choose PNG, JPEG, or WebP files using the file picker'),
        icon_name: 'document-open-symbolic',
        activatable: true,
    });
    addImagesRow.add_suffix(new Gtk.Image({
        icon_name: 'go-next-symbolic',
        valign: Gtk.Align.CENTER,
        css_classes: ['dim-label'],
    }));
    addImagesRow.connect('activated', pickLocalImages);

    const addFolderRow = new Adw.ActionRow({
        title: _('Add Folder from Computer'),
        subtitle: _('Import all wallpapers from a local folder'),
        icon_name: 'folder-open-symbolic',
        activatable: true,
    });
    addFolderRow.add_suffix(new Gtk.Image({
        icon_name: 'go-next-symbolic',
        valign: Gtk.Align.CENTER,
        css_classes: ['dim-label'],
    }));
    addFolderRow.connect('activated', pickLocalFolder);

    const onlineGalleryRow = new Adw.ActionRow({
        title: _('Online Gallery'),
        subtitle: _('Browse popular wallpaper repositories and pick images to save'),
        icon_name: 'web-browser-symbolic',
        activatable: true,
    });
    onlineGalleryRow.add_suffix(new Gtk.Image({
        icon_name: 'go-next-symbolic',
        valign: Gtk.Align.CENTER,
        css_classes: ['dim-label'],
    }));
    onlineGalleryRow.connect('activated', openOnlineGallery);

    const downloadRepoRow = new Adw.ActionRow({
        title: _('Download from Repository'),
        subtitle: _('Clone wallpapers from any Git repository URL'),
        icon_name: 'folder-download-symbolic',
        activatable: true,
    });
    downloadRepoRow.add_suffix(new Gtk.Image({
        icon_name: 'go-next-symbolic',
        valign: Gtk.Align.CENTER,
        css_classes: ['dim-label'],
    }));
    downloadRepoRow.connect('activated', promptRepositoryDownload);

    group.add(progressRow);
    group.add(preserveRow);
    group.add(onlineGalleryRow);
    group.add(addImagesRow);
    group.add(addFolderRow);
    group.add(downloadRepoRow);
    group.add(installedNavRow);

    const lightId = backgroundSettings.connect(`changed::${PICTURE_URI_KEY}`, scheduleSync);
    const darkId = backgroundSettings.connect(`changed::${PICTURE_URI_DARK_KEY}`, scheduleSync);
    const colorSchemeId = interfaceSettings?.connect(`changed::${COLOR_SCHEME_KEY}`, scheduleSync) ?? 0;
    const mapSignalId = page.connect('map', () => {
        if (initialSyncDone)
            return;
        initialSyncDone = true;
        syncAll();
    });
    window.connect('close-request', () => {
        page.disconnect(mapSignalId);
        stopPulse();
        stopSyncIdle();
        packThumbCancellable.cancel();
        installedThumbCancellable?.cancel();
        installedThumbCancellable = null;
        remoteBrowseCancellable?.cancel();
        remoteBrowseCancellable = null;
        httpSession.abort();
        remoteThumbCache.clear();
        thumbnailLoader.destroy();
        backgroundSettings.disconnect(lightId);
        backgroundSettings.disconnect(darkId);
        if (colorSchemeId)
            interfaceSettings.disconnect(colorSchemeId);
        activeSubprocess?.force_exit();
        activeCancellable?.cancel();
    });
}
