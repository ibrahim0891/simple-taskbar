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

function discoverSystemWallpapers() {
    const userDir = userBackgroundsDir();
    const images = [];
    for (const baseDir of backgroundSearchPaths()) {
        if (baseDir !== userDir)
            collectWallpaperImages(baseDir, false, images);
    }
    return images.sort((a, b) =>
        a.name.localeCompare(b.name, undefined, {sensitivity: 'base'})
    );
}

const BUILTIN_PACK_IDS = new Set(['mactahoe', 'windows11', 'windows10', 'ubuntu']);

function discoverCustomWallpaperGroups() {
    const userDirPath = userBackgroundsDir();
    const userDir = Gio.File.new_for_path(userDirPath);
    if (!userDir.query_exists(null))
        return [];

    const groups = [];
    let enumerator;
    try {
        enumerator = userDir.enumerate_children(
            'standard::name,standard::type,time::modified',
            Gio.FileQueryInfoFlags.NONE,
            null
        );
    } catch {
        return [];
    }

    let info;
    while ((info = enumerator.next_file(null)) !== null) {
        if (info.get_file_type() !== Gio.FileType.DIRECTORY)
            continue;
        const name = info.get_name();
        if (BUILTIN_PACK_IDS.has(name))
            continue;
        const dirPath = `${userDirPath}/${name}`;
        const images = [];
        collectWallpaperImages(dirPath, true, images);
        if (!images.length)
            continue;
        images.sort((a, b) =>
            a.name.localeCompare(b.name, undefined, {sensitivity: 'base'})
        );
        const mtime = info.get_modification_date_time()?.to_unix() ?? 0;
        groups.push({
            id: name,
            name: name === 'custom' ? _('Custom') : name,
            dirPath,
            images,
            mtime,
        });
    }
    enumerator.close(null);

    return groups.sort((a, b) =>
        (b.mtime - a.mtime) || a.name.localeCompare(b.name, undefined, {sensitivity: 'base'})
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

    evictPrefix(prefix) {
        if (!prefix)
            return;
        for (const key of this._cache.keys()) {
            if (key.startsWith(`${prefix}:`) || key.startsWith(`${prefix}/`))
                this._cache.delete(key);
        }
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

function clearContainer(container) {
    let child;
    while ((child = container.get_first_child()) !== null)
        container.remove(child);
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

    const activeBadge = new Gtk.Image({
        icon_name: 'object-select-symbolic',
        pixel_size: 14,
        halign: Gtk.Align.END,
        valign: Gtk.Align.END,
        margin_bottom: 4,
        margin_end: 4,
        visible: active,
        css_classes: ['osd', 'circular'],
    });
    overlay.add_overlay(activeBadge);
    overlay._setActive = isActive => {
        activeBadge.visible = isActive;
    };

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
        description: _('Choose or download a wallpaper.'),
    });
    const getMoreHeaderButton = new Gtk.Button({
        label: _('Get More Wallpapers'),
        valign: Gtk.Align.CENTER,
        css_classes: ['suggested-action'],
    });
    getMoreHeaderButton.connect('clicked', () => openOnlineGallery());
    group.set_header_suffix(getMoreHeaderButton);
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

    const setCardPreview = (entry, previewPath, installed, active) => {
        if (entry.previewWidget)
            entry.thumbSlot.remove(entry.previewWidget);
        entry.previewWidget = createInteractiveThumbnail({
            filePath: previewPath,
            width: 168,
            height: 104,
            thumbnailLoader,
            cancellable: packThumbCancellable,
            active,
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
        entry.thumbSlot.append(entry.previewWidget);
    };

    let systemTilesBuilt = false;
    const systemTiles = [];
    let customSectionGroups = [];
    const customSectionTiles = [];
    let lastCustomSignature = null;

    const updateWallpapersActiveState = (currentLight, currentDark) => {
        for (const entry of systemTiles) {
            const active = currentLight === entry.uri || currentDark === entry.uri;
            entry.thumb._setActive(active);
            entry.label.css_classes = active ? ['caption', 'accent'] : ['caption', 'dim-label'];
        }
        for (const entry of customSectionTiles) {
            const active = currentLight === entry.uri || currentDark === entry.uri;
            entry.thumb._setActive(active);
            entry.label.css_classes = active ? ['caption', 'accent'] : ['caption', 'dim-label'];
        }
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

            const previewPath = pair
                ? (preferDark ? pair.dark.path : pair.light.path)
                : null;
            if (
                entry.lastPreviewPath !== previewPath ||
                entry.lastInstalled !== installed ||
                entry.lastActive !== active
            ) {
                setCardPreview(entry, previewPath, installed, active);
                entry.lastPreviewPath = previewPath;
                entry.lastInstalled = installed;
                entry.lastActive = active;
            }

            entry.installButton.visible = !installed;
            entry.installButton.sensitive = !busy;
        }

        if (!systemTilesBuilt) {
            systemTilesBuilt = true;
            for (const item of discoverSystemWallpapers()) {
                const active = currentLight === item.uri || currentDark === item.uri;
                const {tile, thumb, label} = createInstalledWallpaperTile({
                    item,
                    active,
                    cancellable: packThumbCancellable,
                    width: 168,
                    height: 104,
                    onApplied: () => updateWallpapersActiveState(item.uri, item.uri),
                });
                packsFlowBox.append(tile);
                systemTiles.push({uri: item.uri, thumb, label});
            }
        }

        const customGroups = discoverCustomWallpaperGroups();
        const signature = customGroups
            .map(g => `${g.id}:${g.images.length}:${g.mtime}`)
            .join('|');
        if (signature !== lastCustomSignature) {
            lastCustomSignature = signature;
            for (const oldGroup of customSectionGroups)
                page.remove(oldGroup);
            customSectionGroups = [];
            customSectionTiles.length = 0;

            for (const customGroup of customGroups) {
                const sectionGroup = new Adw.PreferencesGroup({
                    title: customGroup.name,
                });
                const removeFolderBtn = new Gtk.Button({
                    icon_name: 'user-trash-symbolic',
                    tooltip_text: _('Remove %s').format(customGroup.name),
                    valign: Gtk.Align.CENTER,
                    css_classes: ['flat'],
                });
                removeFolderBtn.connect('clicked', () => {
                    deleteRecursive(Gio.File.new_for_path(customGroup.dirPath));
                    thumbnailLoader.evictPrefix(customGroup.dirPath);
                    syncAll({invalidateCache: false});
                    window.add_toast(new Adw.Toast({
                        title: _('Removed %s').format(customGroup.name),
                    }));
                });
                sectionGroup.set_header_suffix(removeFolderBtn);

                const sectionFlow = new Gtk.FlowBox({
                    selection_mode: Gtk.SelectionMode.NONE,
                    homogeneous: true,
                    max_children_per_line: 3,
                    min_children_per_line: 3,
                    row_spacing: 12,
                    column_spacing: 12,
                    margin_top: 8,
                    margin_bottom: 8,
                    valign: Gtk.Align.START,
                });
                sectionGroup.add(sectionFlow);

                for (const item of customGroup.images) {
                    const active = currentLight === item.uri || currentDark === item.uri;
                    const {tile, thumb, label} = createInstalledWallpaperTile({
                        item,
                        active,
                        cancellable: packThumbCancellable,
                        width: 168,
                        height: 104,
                        onApplied: () => updateWallpapersActiveState(item.uri, item.uri),
                        onRemoved: (removedTile, removedItem) => {
                            const idx = customSectionTiles.findIndex(e => e.uri === removedItem.uri);
                            if (idx >= 0)
                                customSectionTiles.splice(idx, 1);
                            const flowChild = removedTile.get_parent();
                            if (flowChild)
                                sectionFlow.remove(flowChild);
                            if (!sectionFlow.get_first_child()) {
                                try {
                                    deleteRecursive(Gio.File.new_for_path(customGroup.dirPath));
                                } catch {
                                    // Ignore cleanup errors.
                                }
                                page.remove(sectionGroup);
                                const gIdx = customSectionGroups.indexOf(sectionGroup);
                                if (gIdx >= 0)
                                    customSectionGroups.splice(gIdx, 1);
                            }
                            lastCustomSignature = discoverCustomWallpaperGroups()
                                .map(g => `${g.id}:${g.images.length}:${g.mtime}`)
                                .join('|');
                        },
                    });
                    sectionFlow.append(tile);
                    customSectionTiles.push({uri: item.uri, thumb, label});
                }

                page.add(sectionGroup);
                customSectionGroups.push(sectionGroup);
            }
        }

        updateWallpapersActiveState(currentLight, currentDark);
    };

    const syncAll = ({invalidateCache = false} = {}) => {
        if (invalidateCache)
            thumbnailLoader.clearCache();
        syncPackRows();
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

    const applyRemoteWallpaperItem = async (item, safeSub, cancellable) => {
        const destDirPath = `${userBackgroundsDir()}/${safeSub}`;
        const destDir = Gio.File.new_for_path(destDirPath);
        if (!destDir.query_exists(null))
            destDir.make_directory_with_parents(null);
        const destFile = destDir.get_child(item.name);

        try {
            if (!destFile.query_exists(null)) {
                const bytes = await sendSoupReadBytes(httpSession, item.rawUrl, cancellable);
                destFile.replace_contents(
                    bytes.get_data(),
                    null,
                    false,
                    Gio.FileCreateFlags.REPLACE_DESTINATION,
                    cancellable
                );
            }
            const uri = destFile.get_uri();
            backgroundSettings.set_string(PICTURE_URI_KEY, uri);
            backgroundSettings.set_string(PICTURE_URI_DARK_KEY, uri);
            syncAll({invalidateCache: false});
            window.add_toast(new Adw.Toast({
                title: _('Applied wallpaper %s').format(item.name),
            }));
            return true;
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                window.add_toast(new Adw.Toast({
                    title: _('Failed to apply %s: %s').format(item.name, e.message),
                }));
            }
            return false;
        }
    };

    const createRemoteWallpaperTile = ({item, active, cancellable, onClick}) => {
        const thumb = createRemoteThumbnail(
            item.rawUrl,
            GRID_THUMB_WIDTH,
            GRID_THUMB_HEIGHT,
            cancellable
        );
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
        const badge = new Gtk.Image({
            icon_name: 'object-select-symbolic',
            pixel_size: 14,
            halign: Gtk.Align.END,
            valign: Gtk.Align.END,
            margin_bottom: 6,
            margin_end: 6,
            visible: active,
            css_classes: ['osd', 'circular'],
        });
        clickBtn.connect('clicked', onClick);
        overlay.set_child(clickBtn);
        overlay.add_overlay(badge);

        const label = new Gtk.Label({
            label: item.name,
            ellipsize: Pango.EllipsizeMode.END,
            max_width_chars: 24,
            css_classes: active ? ['caption', 'accent'] : ['caption', 'dim-label'],
        });
        const tile = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 6,
            halign: Gtk.Align.CENTER,
        });
        tile.append(overlay);
        tile.append(label);
        return {tile, badge, label};
    };

    const createInstalledWallpaperTile = ({
        item,
        active,
        cancellable,
        width = GRID_THUMB_WIDTH,
        height = GRID_THUMB_HEIGHT,
        onApplied,
        onRemoved,
    }) => {
        const tile = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 6,
            halign: Gtk.Align.CENTER,
        });
        const thumb = createInteractiveThumbnail({
            filePath: item.path,
            width,
            height,
            thumbnailLoader,
            cancellable,
            active,
            onApply: () => {
                backgroundSettings.set_string(PICTURE_URI_KEY, item.uri);
                backgroundSettings.set_string(PICTURE_URI_DARK_KEY, item.uri);
                onApplied?.(item);
                window.add_toast(new Adw.Toast({
                    title: _('Applied wallpaper %s').format(item.name),
                }));
            },
            onRemove: item.isUserScope
                ? () => {
                    deleteRecursive(Gio.File.new_for_path(item.path));
                    thumbnailLoader.evictPrefix(item.path);
                    onRemoved?.(tile, item);
                    window.add_toast(new Adw.Toast({
                        title: _('Removed %s').format(item.name),
                    }));
                }
                : null,
        });
        const label = new Gtk.Label({
            label: item.name,
            ellipsize: Pango.EllipsizeMode.END,
            max_width_chars: 20,
            css_classes: active ? ['caption', 'accent'] : ['caption', 'dim-label'],
        });
        tile.append(thumb);
        tile.append(label);
        return {tile, thumb, label};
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
            if (await applyRemoteWallpaperItem(item, safeSub, pickerCancellable)) {
                activeRemoteUrl = item.rawUrl;
                revertButton.sensitive = true;
            }
        };

        const renderVisibleEntries = () => {
            clearContainer(pickerFlow);
            itemToggles = [];

            const selecting = selectModeButton.active;
            const visibleSlice = entries.slice(0, loadedCount);
            for (const item of visibleSlice) {
                if (selecting) {
                    const thumb = createRemoteThumbnail(
                        item.rawUrl,
                        GRID_THUMB_WIDTH,
                        GRID_THUMB_HEIGHT,
                        pickerCancellable
                    );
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

                    const tile = new Gtk.Box({
                        orientation: Gtk.Orientation.VERTICAL,
                        spacing: 6,
                        halign: Gtk.Align.CENTER,
                    });
                    tile.append(toggle);
                    tile.append(new Gtk.Label({
                        label: item.name,
                        ellipsize: Pango.EllipsizeMode.END,
                        max_width_chars: 24,
                        css_classes: activeRemoteUrl === item.rawUrl
                            ? ['caption', 'accent']
                            : ['caption', 'dim-label'],
                    }));
                    pickerFlow.append(tile);
                } else {
                    const {tile} = createRemoteWallpaperTile({
                        item,
                        active: activeRemoteUrl === item.rawUrl,
                        cancellable: pickerCancellable,
                        onClick: () => applyRemoteWallpaper(item),
                    });
                    pickerFlow.append(tile);
                }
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

    const promptGitSource = (title, body, confirmLabel, onConfirm) => {
        const dialog = new Adw.AlertDialog({
            heading: title,
            body,
        });
        dialog.add_response('cancel', _('Cancel'));
        dialog.add_response('confirm', confirmLabel);
        dialog.set_response_appearance('confirm', Adw.ResponseAppearance.SUGGESTED);
        dialog.set_default_response('confirm');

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
            if (response !== 'confirm')
                return;
            const url = urlEntry.get_text().trim();
            if (!url)
                return;
            const customName = nameEntry.get_text().trim();
            const collectionName = customName ||
                GLib.path_get_basename(url).replace(/\.git$/i, '') ||
                'custom-repo';
            onConfirm({url, collectionName});
        });
        dialog.present(window);
    };

    const promptRepositoryDownload = () => {
        if (activeSubprocess)
            return;

        promptGitSource(
            _('Download from Wallpaper Repository'),
            _('Enter a Git repository URL to browse and select wallpapers for your collection.'),
            _('Browse Images'),
            ({url, collectionName}) => stageAndBrowseRepository(url, collectionName)
        );
    };

    const openOnlineGallery = () => {
        const galleryCancellable = new Gio.Cancellable();
        const stack = new Gtk.Stack({
            transition_type: Gtk.StackTransitionType.CROSSFADE,
            vexpand: true,
            hexpand: true,
        });

        const sidebarList = new Gtk.ListBox({
            selection_mode: Gtk.SelectionMode.SINGLE,
            css_classes: ['navigation-sidebar'],
        });
        const sidebarScroll = new Gtk.ScrolledWindow({
            child: sidebarList,
            vscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
            hscrollbar_policy: Gtk.PolicyType.NEVER,
            width_request: 210,
            vexpand: true,
        });

        sidebarList.connect('row-selected', (_list, row) => {
            if (!row)
                return;
            stack.set_visible_child_name(row._tabId);
            row._onActivate?.();
        });

        const addSidebarEntry = (id, label, iconName, content, onActivate = null) => {
            stack.add_named(content, id);
            const rowBox = new Gtk.Box({
                orientation: Gtk.Orientation.HORIZONTAL,
                spacing: 10,
                margin_top: 6,
                margin_bottom: 6,
                margin_start: 6,
                margin_end: 6,
            });
            rowBox.append(new Gtk.Image({
                icon_name: iconName,
                pixel_size: 16,
            }));
            rowBox.append(new Gtk.Label({
                label,
                xalign: 0,
                hexpand: true,
                ellipsize: Pango.EllipsizeMode.END,
            }));
            const row = new Gtk.ListBoxRow({child: rowBox});
            row._tabId = id;
            row._onActivate = onActivate;
            sidebarList.append(row);
            return row;
        };

        // 1st tab: Installed wallpapers
        const installedTabFlow = createWallpaperGridFlowBox();
        const installedTabScroll = new Gtk.ScrolledWindow({
            child: installedTabFlow,
            vexpand: true,
            hexpand: true,
        });

        const installedTiles = [];
        const updateInstalledActiveState = activeUri => {
            for (const entry of installedTiles) {
                const isCurrent = entry.uri === activeUri;
                entry.thumb._setActive(isCurrent);
                entry.label.css_classes = isCurrent ? ['caption', 'accent'] : ['caption', 'dim-label'];
            }
        };

        const rebuildInstalledTab = () => {
            clearContainer(installedTabFlow);
            installedTiles.length = 0;

            const currentLight = backgroundSettings.get_string(PICTURE_URI_KEY);
            const currentDark = backgroundSettings.get_string(PICTURE_URI_DARK_KEY);

            for (const item of discoverAllWallpapers()) {
                const active = currentLight === item.uri || currentDark === item.uri;
                const {tile, thumb, label} = createInstalledWallpaperTile({
                    item,
                    active,
                    cancellable: galleryCancellable,
                    onApplied: applied => updateInstalledActiveState(applied.uri),
                    onRemoved: (removedTile, removedItem) => {
                        const idx = installedTiles.findIndex(e => e.uri === removedItem.uri);
                        if (idx >= 0)
                            installedTiles.splice(idx, 1);
                        const flowChild = removedTile.get_parent();
                        if (flowChild)
                            installedTabFlow.remove(flowChild);
                        syncPackRows();
                    },
                });
                installedTabFlow.append(tile);
                installedTiles.push({uri: item.uri, thumb, label});
            }
        };

        const installedRow = addSidebarEntry(
            'installed',
            _('Installed'),
            'preferences-desktop-wallpaper-symbolic',
            installedTabScroll,
            rebuildInstalledTab
        );

        // Remote source tabs (lazy-loaded on click)
        const addRemoteSourceTab = repo => {
            const tabContainer = new Gtk.Box({
                orientation: Gtk.Orientation.VERTICAL,
                vexpand: true,
                hexpand: true,
            });
            let state = 'idle';
            let entries = [];
            let loadedCount = 0;
            let activeRemoteUrl = null;

            const showStatus = (title, {spinner = false, retry = false} = {}) => {
                clearContainer(tabContainer);
                const statusBox = new Gtk.Box({
                    orientation: Gtk.Orientation.VERTICAL,
                    spacing: 12,
                    halign: Gtk.Align.CENTER,
                    valign: Gtk.Align.CENTER,
                    vexpand: true,
                });
                if (spinner) {
                    const spin = new Gtk.Spinner({width_request: 32, height_request: 32});
                    spin.start();
                    statusBox.append(spin);
                }
                statusBox.append(new Gtk.Label({
                    label: title,
                    css_classes: ['dim-label'],
                }));
                if (retry) {
                    const retryBtn = new Gtk.Button({
                        label: _('Retry'),
                        halign: Gtk.Align.CENTER,
                    });
                    retryBtn.connect('clicked', () => {
                        state = 'idle';
                        loadTab();
                    });
                    statusBox.append(retryBtn);
                }
                tabContainer.append(statusBox);
            };

            const renderRemoteGrid = () => {
                clearContainer(tabContainer);

                if (!entries.length) {
                    showStatus(_('No supported image files found in repository'));
                    return;
                }

                const repoFlow = createWallpaperGridFlowBox();
                const loadMoreBtn = new Gtk.Button({
                    label: _('Load More'),
                    halign: Gtk.Align.CENTER,
                    margin_bottom: 16,
                });
                const contentBox = new Gtk.Box({
                    orientation: Gtk.Orientation.VERTICAL,
                    spacing: 8,
                });
                contentBox.append(repoFlow);
                contentBox.append(loadMoreBtn);
                const scrolledGrid = new Gtk.ScrolledWindow({
                    child: contentBox,
                    vexpand: true,
                    hexpand: true,
                });
                tabContainer.append(scrolledGrid);

                const safeSub = repo.id.replace(/[^A-Za-z0-9._-]/g, '') || 'custom-repo';
                const remoteTiles = [];
                const updateRemoteActiveState = url => {
                    for (const entry of remoteTiles) {
                        const isCurrent = entry.rawUrl === url;
                        entry.badge.visible = isCurrent;
                        entry.label.css_classes = isCurrent ? ['caption', 'accent'] : ['caption', 'dim-label'];
                    }
                };
                const renderSlice = () => {
                    const newItems = entries.slice(remoteTiles.length, loadedCount);
                    for (const item of newItems) {
                        const {tile, badge, label} = createRemoteWallpaperTile({
                            item,
                            active: activeRemoteUrl === item.rawUrl,
                            cancellable: galleryCancellable,
                            onClick: async () => {
                                if (await applyRemoteWallpaperItem(item, safeSub, galleryCancellable)) {
                                    activeRemoteUrl = item.rawUrl;
                                    updateRemoteActiveState(activeRemoteUrl);
                                }
                            },
                        });
                        repoFlow.append(tile);
                        remoteTiles.push({rawUrl: item.rawUrl, badge, label});
                    }

                    const remaining = entries.length - loadedCount;
                    loadMoreBtn.visible = remaining > 0;
                    if (remaining > 0)
                        loadMoreBtn.label = _('Load More (%d remaining)').format(remaining);
                };

                loadMoreBtn.connect('clicked', () => {
                    loadedCount = Math.min(entries.length, loadedCount + REMOTE_PAGE_SIZE);
                    renderSlice();
                });
                loadedCount = Math.min(entries.length, REMOTE_PAGE_SIZE);
                renderSlice();
            };

            const loadTab = () => {
                if (state !== 'idle')
                    return;
                const gh = parseGitHubRepo(repo.url);
                if (!gh) {
                    showStatus(_('Only GitHub repositories can be previewed inline'));
                    return;
                }
                state = 'loading';
                showStatus(_('Loading %s...').format(repo.name), {spinner: true});
                fetchGitHubImageEntries(httpSession, gh.owner, gh.repo, galleryCancellable)
                    .then(result => {
                        state = 'loaded';
                        entries = result;
                        renderRemoteGrid();
                    })
                    .catch(e => {
                        if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                            return;
                        state = 'error';
                        showStatus(_('Failed to load %s: %s').format(repo.name, e.message), {retry: true});
                    });
            };

            return addSidebarEntry(
                repo.id,
                repo.name,
                'folder-remote-symbolic',
                tabContainer,
                loadTab
            );
        };

        for (const repo of getPopularWallpaperRepositories())
            addRemoteSourceTab(repo);

        sidebarList.select_row(installedRow);

        const galleryHeader = new Adw.HeaderBar();
        const addSourceButton = new Gtk.Button({
            child: new Adw.ButtonContent({
                icon_name: 'list-add-symbolic',
                label: _('Add Source'),
            }),
            tooltip_text: _('Add a Git repository source'),
        });
        addSourceButton.connect('clicked', () => {
            promptGitSource(
                _('Add Wallpaper Source'),
                _('Enter a Git repository URL to browse its wallpapers.'),
                _('Add Source'),
                ({url, collectionName}) => {
                    if (parseGitHubRepo(url)) {
                        const newRow = addRemoteSourceTab({
                            id: `custom-${Date.now()}`,
                            name: collectionName,
                            url,
                        });
                        sidebarList.select_row(newRow);
                    } else {
                        galleryToolbar.get_ancestor(Adw.NavigationView)?.pop();
                        stageAndBrowseRepository(url, collectionName);
                    }
                }
            );
        });
        galleryHeader.pack_end(addSourceButton);

        const galleryBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            vexpand: true,
            hexpand: true,
        });
        galleryBox.append(sidebarScroll);
        galleryBox.append(new Gtk.Separator({orientation: Gtk.Orientation.VERTICAL}));
        galleryBox.append(stack);

        const galleryToolbar = new Adw.ToolbarView();
        galleryToolbar.add_top_bar(galleryHeader);
        galleryToolbar.set_content(galleryBox);
        const gallerySubpage = new Adw.NavigationPage({
            title: _('Get More Wallpapers'),
            child: galleryToolbar,
        });
        gallerySubpage.connect('hidden', () => {
            galleryCancellable.cancel();
        });

        if (window._preferencesLayout)
            window._preferencesLayout.pushSubpage(gallerySubpage);
        else
            window.push_subpage(gallerySubpage);
    };

    stopButton.connect('clicked', () => {
        activeSubprocess?.force_exit();
        activeCancellable?.cancel();
    });

    const packsFlowBox = new Gtk.FlowBox({
        selection_mode: Gtk.SelectionMode.NONE,
        homogeneous: true,
        max_children_per_line: 3,
        min_children_per_line: 3,
        row_spacing: 12,
        column_spacing: 12,
        margin_top: 8,
        margin_bottom: 8,
        valign: Gtk.Align.START,
    });
    group.add(packsFlowBox);

    for (const pack of getWallpaperPacks()) {
        const cardBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 6,
            halign: Gtk.Align.CENTER,
            tooltip_text: pack.description,
        });
        const thumbSlot = new Gtk.Box({
            halign: Gtk.Align.CENTER,
            valign: Gtk.Align.CENTER,
        });
        const footerBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 8,
            halign: Gtk.Align.CENTER,
        });
        const titleLabel = new Gtk.Label({
            label: pack.name,
            css_classes: ['heading'],
            ellipsize: Pango.EllipsizeMode.END,
        });
        const installButton = new Gtk.Button({
            label: _('Install'),
            valign: Gtk.Align.CENTER,
            css_classes: ['suggested-action'],
        });
        installButton.connect('clicked', () => runInstall(pack));

        footerBox.append(titleLabel);
        footerBox.append(installButton);
        cardBox.append(thumbSlot);
        cardBox.append(footerBox);
        packsFlowBox.append(cardBox);
        packRows.push({
            pack,
            cardBox,
            thumbSlot,
            installButton,
            previewWidget: null,
            lastPreviewPath: undefined,
            lastInstalled: undefined,
            lastActive: undefined,
        });
    }

    const importMenu = new Gio.Menu();
    importMenu.append(_('Add Images from Computer'), 'wallpapers.add-images');
    importMenu.append(_('Add Folder from Computer'), 'wallpapers.add-folder');
    importMenu.append(_('Download from Repository'), 'wallpapers.download-repo');

    const importActions = new Gio.SimpleActionGroup();
    const addImportAction = (name, handler) => {
        const action = new Gio.SimpleAction({name});
        action.connect('activate', handler);
        importActions.add_action(action);
    };
    addImportAction('add-images', pickLocalImages);
    addImportAction('add-folder', pickLocalFolder);
    addImportAction('download-repo', promptRepositoryDownload);

    const importMenuButton = new Gtk.MenuButton({
        icon_name: 'folder-download-symbolic',
        tooltip_text: _('Import Wallpapers'),
        menu_model: importMenu,
    });
    importMenuButton.insert_action_group('wallpapers', importActions);
    window._preferencesLayout?.addContentHeaderEndWidget(importMenuButton, page);

    group.add(progressRow);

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
