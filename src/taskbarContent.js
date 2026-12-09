import Shell from "gi://Shell";
import * as AppFavorites from "resource:///org/gnome/shell/ui/appFavorites.js";
import St from "gi://St";
import Clutter from "gi://Clutter";
import GObject from "gi://GObject";
import { TaskbarDNDManager } from "./DND.js";
import { TaskbarButtonManager } from "./taskbarButton.js";

function safeDisconnectSignal(obj, id) {
    if (!obj || id == null || typeof obj.disconnect !== "function") {
        return;
    }

    try {
        if (typeof obj.is_finalized === "function" && obj.is_finalized()) {
            return;
        }
        if (typeof obj.is_destroyed === "function" && obj.is_destroyed()) {
            return;
        }

        if (typeof obj.signal_handler_is_connected === "function") {
            if (!obj.signal_handler_is_connected(id)) {
                return;
            }
        }

        obj.disconnect(id);
    } catch (e) {
        const message = e?.message ?? String(e);
        const isExpectedDisposalError =
            message.includes("has no handler with id") ||
            message.includes("already disposed") ||
            message.includes("already finalized") ||
            message.includes("destroyed");

        if (!isExpectedDisposalError) {
        }
    }
}

const TaskbarContent = GObject.registerClass(
    class TaskbarContent extends St.BoxLayout {
        _init(extension, settings) {
            super._init({
                name: "customTaskbarContent",
                style_class: "panel-taskbar",
                reactive: true,
                x_expand: false,
                x_align: Clutter.ActorAlign.CENTER,
            });
            if (typeof this.set_spacing === "function") {
                this.set_spacing(0);
            }

            this._extension = extension;
            this._settings = settings;
            this._buttons = new Map();
            this._runningAppOrder = new Map();
            this._nextRunningAppOrder = 0;
            this._temporaryFavorites = new Set();
            this._dragActive = false;
            this._pendingRedisplay = false;

            this._onDragActiveChange = null;

            this._onButtonAdded = null;
            this._dnd = new TaskbarDNDManager(this, {
                onActiveChange: (active) => {
                    this._dragActive = active;
                    if (typeof this._onDragActiveChange === "function")
                        this._onDragActiveChange(active);

                    if (!this._dragActive && this._pendingRedisplay) {
                        this._pendingRedisplay = false;
                        this._redisplay();
                    }
                },
            });
            this._buttonManager = new TaskbarButtonManager(
                this,
                this._settings,
                this._dnd,
            );

            this._delegate = {
                handleDragOver: (source, actor, x, y, time) => {
                    return this._dnd.handleDragOver(x);
                },
                acceptDrop: (source, actor, x, y, time) => {
                    return this._dnd.acceptDrop(x, (appId, index) => {
                        let appFavorites = AppFavorites.getAppFavorites();
                        if (appFavorites) {
                            if (appFavorites.isFavorite(appId)) {
                                const key = appFavorites.FAVORITE_APPS_KEY;
                                const favoriteIds =
                                    global.settings.get_strv(key);
                                const oldIndex = favoriteIds.indexOf(appId);

                                if (oldIndex !== -1) {
                                    favoriteIds.splice(oldIndex, 1);

                                    const newIndex = Math.max(
                                        0,
                                        Math.min(index, favoriteIds.length),
                                    );

                                    favoriteIds.splice(newIndex, 0, appId);

                                    global.settings.set_strv(key, favoriteIds);
                                }
                            } else {
                                this._temporaryFavorites.add(appId);
                                appFavorites.addFavoriteAtPos(appId, index);
                            }
                        }
                    });
                },
            };

            this._favsChangedId = AppFavorites.getAppFavorites().connect(
                "changed",
                this._onFavoritesChanged.bind(this),
            );

            this._appStateChangedId = Shell.AppSystem.get_default().connect(
                "app-state-changed",
                this._onAppStateChanged.bind(this),
            );

            this._focusSig = global.display.connect(
                "notify::focus-window",
                this._updateFocusState.bind(this),
            );

            this._settingsSignals = [];
            const resizeSettings = [
                "icon-padding-vertical",
                "icon-padding-horizontal",
                "panel-height",
            ];
            for (const key of resizeSettings) {
                this._settingsSignals.push(
                    this._settings.connect(
                        `changed::${key}`,
                        this._updateButtonSizes.bind(this),
                    ),
                );
            }

            this._redisplay();
        }

        _onAppStateChanged(appSystem, app) {
            let appFavorites = AppFavorites.getAppFavorites();
            if (!appFavorites) return;

            let runningApps = appSystem.get_running();
            let runningIds = new Set(runningApps.map((a) => a.get_id()));

            this._temporaryFavorites.forEach((appId) => {
                if (!runningIds.has(appId)) {
                    try {
                        appFavorites.removeFavorite(appId);
                    } catch (e) {}
                    this._temporaryFavorites.delete(appId);
                }
            });

            this._redisplay();
            this._extension?._layoutManager?._updatePanelAdaptiveColor?.();
        }

        _onFavoritesChanged() {
            if (this._dragActive) {
                this._pendingRedisplay = true;
                return;
            }

            this._redisplay();
        }

        _getAppLaunchSequence(app) {
            let firstSequence = Number.POSITIVE_INFINITY;
            const windows = app.get_windows?.() ?? [];

            for (const window of windows) {
                if (typeof window?.get_stable_sequence !== "function")
                    continue;

                const sequence = window.get_stable_sequence();
                if (Number.isFinite(sequence) && sequence < firstSequence)
                    firstSequence = sequence;
            }

            return firstSequence;
        }

        _updateRunningAppOrder(runningApps) {
            const activeApps = new Set(runningApps);

            for (const app of this._runningAppOrder.keys()) {
                if (!activeApps.has(app))
                    this._runningAppOrder.delete(app);
            }

            const newApps = runningApps.filter(
                (app) => !this._runningAppOrder.has(app),
            );

            // Seed existing apps by first-window creation order; keep later launches stable.
            newApps.sort(
                (a, b) =>
                    this._getAppLaunchSequence(a) -
                    this._getAppLaunchSequence(b),
            );

            for (const app of newApps) {
                this._runningAppOrder.set(
                    app,
                    this._nextRunningAppOrder++,
                );
            }
        }

        _updateAllIndicators() {
            if (!this._buttons) return;
            for (let [app, btn] of this._buttons.entries()) {
                if (
                    btn &&
                    btn._indicators &&
                    typeof btn._indicators.update === "function"
                ) {
                    btn._indicators.update(app);
                }
            }
        }

        _updateFocusState() {
            let tracker = Shell.WindowTracker.get_default();
            let focusWindow = global.display.focus_window;
            let activeApp = focusWindow
                ? tracker.get_window_app(focusWindow)
                : null;

            for (let [app, button] of this._buttons.entries()) {
                if (!button || button.is_finalized?.()) continue;

                button.remove_style_class_name("focused-app");
                button.remove_style_class_name("running-app");

                if (app === activeApp) {
                    button.add_style_class_name("focused-app");
                } else if (app.get_state?.() === Shell.AppState.RUNNING) {
                    button.add_style_class_name("running-app");
                }
            }

            this._updateAllIndicators();
            this._extension?._layoutManager?._updatePanelAdaptiveColor?.();
        }

        _redisplay() {
            if (this._dragActive) {
                this._pendingRedisplay = true;
                return;
            }

            let appFavoritesInstance = AppFavorites.getAppFavorites();
            let favs = appFavoritesInstance
                ? appFavoritesInstance.getFavorites()
                : [];
            let runningApps = Shell.AppSystem.get_default().get_running() || [];
            this._updateRunningAppOrder(runningApps);
            runningApps.sort(
                (a, b) =>
                    this._runningAppOrder.get(a) -
                    this._runningAppOrder.get(b),
            );

            let allApps = [...favs];

            for (let app of runningApps) {
                if (!allApps.includes(app)) allApps.push(app);
            }

            for (let [app, btn] of this._buttons.entries()) {
                if (!allApps.includes(app)) {
                    this._removeAnimatedButton(btn);
                    this._buttons.delete(app);
                }
            }

            allApps.forEach((app, index) => {
                if (this._buttons.has(app)) {
                    let btn = this._buttons.get(app);
                    if (btn && !btn.is_finalized?.()) {
                        const currentIndex = this.get_children().indexOf(btn);

                        if (index >= 0 && currentIndex !== index) {
                            this.set_child_at_index(btn, index);
                        }
                        this._buttonManager.updateState(btn, app);
                    }
                } else {
                    let btn = this._buttonManager.create(app);
                    this._buttons.set(app, btn);
                    this._addAnimatedButton(btn, index);
                }
            });

            this._updateFocusState();
        }

        _removeAnimatedButton(button) {
            if (!button || button.is_finalized?.()) return;

            button.width = button.width;
            button.remove_all_transitions();

            button.ease({
                width: 0,
                opacity: 0,
                duration: 250,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    if (!button.is_finalized?.()) {
                        if (button.get_parent() === this) {
                            this.remove_child(button);
                        }
                        button.destroy();
                    }
                },
            });
        }

        _addAnimatedButton(button, index = -1) {
            button.opacity = 0;
            button.width = 0;

            if (index >= 0) {
                this.insert_child_at_index(button, index);
            } else {
                this.add_child(button);
            }

            const target = button._targetWidth || 48;

            button.ease({
                width: target,
                opacity: 255,
                duration: 250,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    if (!button.is_finalized?.()) {
                        button.width = -1;
                    }
                },
            });

            if (typeof this._onButtonAdded === "function") {
                this._onButtonAdded(button);
            }
        }

        _updateButtonSizes() {
            this._buttonManager.updateButtonSizes();
        }

        setReactive(reactive) {
            this.set_reactive(reactive);
        }

        destroy() {
            this._buttonManager.destroy();
            this._buttonManager = null;

            if (this._dnd) {
                try {
                    this._dnd.destroy();
                } catch (e) {}
                this._dnd = null;
            }

            if (this._favsChangedId) {
                safeDisconnectSignal(
                    AppFavorites.getAppFavorites(),
                    this._favsChangedId,
                );
                this._favsChangedId = null;
            }

            if (this._focusSig) {
                safeDisconnectSignal(global.display, this._focusSig);
                this._focusSig = null;
            }

            if (this._appStateChangedId) {
                safeDisconnectSignal(
                    Shell.AppSystem.get_default(),
                    this._appStateChangedId,
                );
                this._appStateChangedId = null;
            }

            if (this._settingsSignals) {
                for (const id of this._settingsSignals) {
                    safeDisconnectSignal(this._settings, id);
                }
                this._settingsSignals = null;
            }

            const appFavorites = AppFavorites.getAppFavorites();

            if (this._temporaryFavorites) {
                if (appFavorites) {
                    for (const appId of this._temporaryFavorites) {
                        try {
                            if (appFavorites.isFavorite(appId)) {
                                appFavorites.removeFavorite(appId);
                            }
                        } catch (e) {}
                    }
                }

                this._temporaryFavorites.clear();
            }

            const children = this.get_children() || [];

            for (const child of children) {
                if (!child || child.is_finalized?.()) continue;

                try {
                    child.remove_all_transitions();
                    child.destroy();
                } catch (e) {}
            }

            this._buttons.clear();
            this._runningAppOrder.clear();
            this._nextRunningAppOrder = 0;

            this._onDragActiveChange = null;
            this._onButtonAdded = null;

            // 10. Скидаємо внутрішній стан.
            this._dragActive = false;
            this._pendingRedisplay = false;

            this._extension = null;
            this._settings = null;

            super.destroy();
        }
    },
);

export { TaskbarContent };
