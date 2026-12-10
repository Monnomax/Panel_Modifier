import * as Main from "resource:///org/gnome/shell/ui/main.js";
import St from "gi://St";
import Clutter from "gi://Clutter";
import GLib from "gi://GLib";
import Shell from "gi://Shell";
import { getAverageAppIconColor } from "./indicators.js";

export class LayoutManager {
    constructor(extension) {
        this._extension = extension;
        this._masterContainerBaseStyle = "";
        this._themePanelBaseColor = null;
        this._originalPanelReactive = Main.panel ? Main.panel.reactive : null;
    }

    _invalidateThemePanelBaseColor() {
        this._themePanelBaseColor = null;
    }

    _getThemePanelBaseColor() {
        if (this._themePanelBaseColor) return this._themePanelBaseColor;

        const probe = new St.Widget({
            name: "panel",
            style_class: "panel-layout-master",
            reactive: false,
            visible: false,
        });

        let color = null;
        try {
            Main.layoutManager.uiGroup.add_child(probe);
            const themeNode = probe.get_theme_node();
            const bg = themeNode.get_background_color();

            if (bg && bg.alpha > 0) {
                color = {
                    red: bg.red,
                    green: bg.green,
                    blue: bg.blue,
                    alpha: bg.alpha,
                };
            } else {
                const shadow =
                    typeof themeNode.get_box_shadow === "function"
                        ? themeNode.get_box_shadow()
                        : null;
                if (shadow?.color && shadow.color.alpha > 0) {
                    color = {
                        red: shadow.color.red,
                        green: shadow.color.green,
                        blue: shadow.color.blue,
                        alpha: shadow.color.alpha,
                    };
                }
            }
        } catch (e) {
            color = null;
        } finally {
            if (probe.get_parent()) probe.get_parent().remove_child(probe);
            probe.destroy();
        }

        if (!color) color = { red: 0, green: 0, blue: 0, alpha: 140 };

        this._themePanelBaseColor = color;
        return color;
    }

    _getAdaptiveOverlayColor() {
        const ext = this._extension;
        const settings = ext?._settings;
        if (!settings) return null;

        if (!settings.get_boolean("panel-adaptive-color-enabled")) return null;

        const intensity = Math.max(
            0,
            Math.min(
                100,
                settings.get_int("panel-adaptive-color-intensity") || 0,
            ),
        );

        const tracker = Shell.WindowTracker.get_default();
        const focusWindow = global.display.focus_window;
        let app = focusWindow ? tracker.get_window_app(focusWindow) : null;

        if (!app) {
            const runningApps =
                Shell.AppSystem.get_default().get_running() || [];
            app = runningApps.length > 0 ? runningApps[0] : null;
        }

        if (!app) return null;

        const averageColor = getAverageAppIconColor(app);
        if (!averageColor) return null;

        const pastelMix = 0.38;
        const iconColor = {
            r: Math.round(averageColor.r * (1 - pastelMix) + 255 * pastelMix),
            g: Math.round(averageColor.g * (1 - pastelMix) + 255 * pastelMix),
            b: Math.round(averageColor.b * (1 - pastelMix) + 255 * pastelMix),
        };

        const k = intensity / 100;

        const r = iconColor ? Math.round(iconColor.r * k) : 0;
        const g = iconColor ? Math.round(iconColor.g * k) : 0;
        const b = iconColor ? Math.round(iconColor.b * k) : 0;
        const transparency = Math.max(
            0,
            Math.min(100, settings.get_int("panel-background-transparency")),
        );
        const alpha = ((100 - transparency) / 100).toFixed(3);

        return `background-color: rgba(${r}, ${g}, ${b}, ${alpha});`;
    }

    _composeMasterContainerStyle(baseStyle) {
        const settings = this._extension?._settings;
        if (!settings) return baseStyle;

        if (settings.get_boolean("panel-adaptive-color-enabled")) {
            const adaptiveStyle = this._getAdaptiveOverlayColor();
            if (adaptiveStyle) return `${baseStyle}${adaptiveStyle}`;
        }

        const base = this._getThemePanelBaseColor();
        const transparency = Math.max(
            0,
            Math.min(100, settings.get_int("panel-background-transparency")),
        );
        const alpha = (
            ((base.alpha / 255) * (100 - transparency)) /
            100
        ).toFixed(3);

        return `${baseStyle}background-color: rgba(${Math.round(base.red)}, ${Math.round(base.green)}, ${Math.round(base.blue)}, ${alpha});`;
    }

    _getAdaptiveStatusAreaBackgroundStyle() {
        const settings = this._extension?._settings;
        if (!settings || !settings.get_boolean("panel-adaptive-color-enabled"))
            return null;

        let red;
        let green;
        let blue;
        let alpha;

        // Reuse the exact adaptive color already painted on the panel.
        const adaptiveStyle = this._getAdaptiveOverlayColor();
        const match = adaptiveStyle?.match(
            /rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)/,
        );

        if (match) {
            red = Number(match[1]);
            green = Number(match[2]);
            blue = Number(match[3]);
            alpha = Number(match[4]);
        } else {
            // Match the panel's theme-color fallback when no app color is available.
            const base = this._getThemePanelBaseColor();
            const transparency = Math.max(
                0,
                Math.min(
                    100,
                    settings.get_int("panel-background-transparency"),
                ),
            );
            red = Math.round(base.red);
            green = Math.round(base.green);
            blue = Math.round(base.blue);
            alpha = (base.alpha / 255) * ((100 - transparency) / 100);
        }

        // Make the status buttons subtly lighter while retaining panel opacity.
        const lighten = (value) => Math.min(255, Math.round(value) + 5);
        red = lighten(red);
        green = lighten(green);
        blue = lighten(blue);

        return (
            `background-color: rgba(${red}, ${green}, ${blue}, ${alpha.toFixed(3)}) !important; ` +
            "background-image: none !important;"
        );
    }

    _updateAdaptiveStatusAreaColors() {
        const statusArea = Main.panel?.statusArea;
        if (!statusArea) {
            this._restoreAdaptiveStatusAreaColors();
            return;
        }

        if (!this._statusAreaStyleSnapshots)
            this._statusAreaStyleSnapshots = new Map();
        if (!this._statusAreaContentStyleSnapshots)
            this._statusAreaContentStyleSnapshots = new Map();
        if (!this._workspaceDotStyleSnapshots)
            this._workspaceDotStyleSnapshots = new Map();

        const adaptiveStyle = this._getAdaptiveStatusAreaBackgroundStyle();
        const colorMatch = adaptiveStyle?.match(
            /rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)/,
        );

        if (!adaptiveStyle || !colorMatch) {
            this._restoreAdaptiveStatusAreaColors();
            return;
        }

        // Select a foreground using WCAG relative luminance. The crossover
        // point (~0.177) balances contrast for #323232 and #c8c8c8.
        const toLinear = (channel) => {
            const value = Number(channel) / 255;
            return value <= 0.04045
                ? value / 12.92
                : Math.pow((value + 0.055) / 1.055, 2.4);
        };
        const red = toLinear(colorMatch[1]);
        const green = toLinear(colorMatch[2]);
        const blue = toLinear(colorMatch[3]);
        const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
        const foregroundColor = luminance >= 0.177
            ? "rgba(50, 50, 50, 1)"
            : "rgba(200, 200, 200, 1)";

        const applyActorStyle = (actor, snapshots, extraStyle) => {
            if (!actor || actor.is_finalized?.() || actor.is_destroyed?.() ||
                typeof actor.set_style !== "function") {
                return;
            }

            if (!snapshots.has(actor)) {
                let originalStyle = null;
                try {
                    originalStyle = actor.get_style?.() ?? null;
                } catch (e) {}
                snapshots.set(actor, originalStyle);
            }

            const originalStyle = snapshots.get(actor);
            const baseStyle = originalStyle
                ? `${originalStyle}${originalStyle.trimEnd().endsWith(";") ? "" : ";"} `
                : "";
            actor.set_style(`${baseStyle}${extraStyle}`);
        };

        const visitActors = (root, callback) => {
            if (!root) return;

            const stack = [root];
            const visited = new Set();
            while (stack.length > 0) {
                const actor = stack.pop();
                if (!actor || visited.has(actor) || actor.is_finalized?.() ||
                    actor.is_destroyed?.()) {
                    continue;
                }
                visited.add(actor);
                if (root !== Main.panel)
                    this._observeAdaptiveStatusAreaActor(actor);
                callback(actor);

                let children = [];
                try {
                    children = actor.get_children?.() ?? [];
                } catch (e) {}
                for (const child of children)
                    stack.push(child);
            }
        };

        const foregroundStyle = `color: ${foregroundColor} !important;`;

        // Apply adaptive backgrounds to every standard and third-party
        // PanelMenu.Button in the status area. Media Label owns its own palette.
        for (const [role, indicator] of Object.entries(statusArea)) {
            if (!indicator || indicator.is_finalized?.() || indicator.is_destroyed?.())
                continue;

            // Vitals resets its panel-label style on every sensor refresh.
            if (role === "vitalsMenu")
                this._installVitalsAdaptiveForegroundHook(indicator);

            const isMediaLabel =
                /media[-_]label@local/i.test(role) ||
                indicator.has_style_class_name?.("mpris-indicator-main-button");
            if (isMediaLabel) continue;

            if (typeof indicator.set_style !== "function") continue;
            if (
                typeof indicator.has_style_class_name === "function" &&
                !indicator.has_style_class_name("panel-button")
            ) {
                continue;
            }

            // GNOME draws the date-menu background on the .clock label itself.
            const target = role === "dateMenu"
                ? (indicator._clockDisplay ?? indicator)
                : indicator;

            if (!target || typeof target.set_style !== "function") continue;

            const targetStyle = role === "dateMenu"
                ? `${adaptiveStyle} ${foregroundStyle}`
                : adaptiveStyle;
            applyActorStyle(target, this._statusAreaStyleSnapshots, targetStyle);

            // Match the user's .panel-button StLabel / StIcon rules, but only
            // recolor actual label and icon actors inside this status button.
            visitActors(indicator, (actor) => {
                if (actor === indicator || actor === target) return;

                const typeName = actor.constructor?.$gtype?.name ?? "";
                const isLabel =
                    typeName === "StLabel" || typeof actor.get_text === "function";
                const isIcon =
                    typeName === "StIcon" ||
                    typeof actor.set_icon_size === "function" ||
                    actor.has_style_class_name?.("system-status-icon");

                if (isLabel || isIcon) {
                    applyActorStyle(
                        actor,
                        this._statusAreaContentStyleSnapshots,
                        foregroundStyle,
                    );
                }
            });
        }

        // The workspace dots are not status-area buttons, so find them on the
        // panel tree separately and give them the same adaptive foreground color.
        visitActors(Main.panel, (actor) => {
            if (actor.has_style_class_name?.("workspace-dot")) {
                applyActorStyle(
                    actor,
                    this._workspaceDotStyleSnapshots,
                    `background-color: ${foregroundColor} !important;`,
                );
            }
        });
    }
    _installVitalsAdaptiveForegroundHook(indicator) {
        if (!indicator || typeof indicator._updateDisplay !== "function")
            return;

        if (!this._vitalsForegroundHooks)
            this._vitalsForegroundHooks = new Map();

        const existing = this._vitalsForegroundHooks.get(indicator);
        if (existing && indicator._updateDisplay === existing.wrapper)
            return;

        const original = indicator._updateDisplay;
        const layoutManager = this;

        const wrapper = function (...args) {
            const result = original.apply(this, args);

            // Vitals assigns hotLabel.style during each sensor update. Coalesce
            // all updates from one query into a single foreground refresh at idle.
            if (!layoutManager._vitalsForegroundRefreshId) {
                layoutManager._vitalsForegroundRefreshId = GLib.idle_add(
                    GLib.PRIORITY_DEFAULT,
                    () => {
                        layoutManager._vitalsForegroundRefreshId = 0;
                        if (layoutManager._extension)
                            layoutManager._updateAdaptiveStatusAreaColors();
                        return GLib.SOURCE_REMOVE;
                    },
                );
            }

            return result;
        };

        indicator._updateDisplay = wrapper;
        this._vitalsForegroundHooks.set(indicator, { original, wrapper });
    }

    _scheduleAdaptiveStatusAreaRefresh() {
        if (this._adaptiveStatusAreaRefreshId || !this._extension)
            return;

        this._adaptiveStatusAreaRefreshId = GLib.idle_add(
            GLib.PRIORITY_DEFAULT,
            () => {
                this._adaptiveStatusAreaRefreshId = 0;

                const settings = this._extension?._settings;
                if (settings?.get_boolean("panel-adaptive-color-enabled"))
                    this._updateAdaptiveStatusAreaColors();

                return GLib.SOURCE_REMOVE;
            },
        );
    }

    _observeAdaptiveStatusAreaActor(actor) {
        if (!actor || actor.is_finalized?.() || actor.is_destroyed?.() ||
            typeof actor.connect !== "function") {
            return;
        }

        if (!this._adaptiveStatusAreaTreeObservers)
            this._adaptiveStatusAreaTreeObservers = new Map();

        if (this._adaptiveStatusAreaTreeObservers.has(actor))
            return;

        // Bluetooth and other Quick Settings indicators can create new St.Icon
        // actors after the initial palette pass. Observe the actor tree and
        // refresh once the new children have completed their construction.
        const signalIds = [];
        const onTreeChanged = () => this._scheduleAdaptiveStatusAreaRefresh();

        try {
            signalIds.push(actor.connect("child-added", onTreeChanged));
        } catch (e) {}

        try {
            signalIds.push(actor.connect("child-removed", onTreeChanged));
        } catch (e) {}

        if (signalIds.length > 0)
            this._adaptiveStatusAreaTreeObservers.set(actor, signalIds);
    }

    _stopAdaptiveStatusAreaTreeObserver() {
        if (this._adaptiveStatusAreaRefreshId) {
            GLib.source_remove(this._adaptiveStatusAreaRefreshId);
            this._adaptiveStatusAreaRefreshId = 0;
        }

        const observers = this._adaptiveStatusAreaTreeObservers;
        if (!observers)
            return;

        for (const [actor, signalIds] of observers) {
            for (const signalId of signalIds) {
                try {
                    if (actor && !actor.is_finalized?.() && !actor.is_destroyed?.())
                        actor.disconnect(signalId);
                } catch (e) {}
            }
        }

        observers.clear();
    }

    _restoreAdaptiveStatusAreaColors() {
        // Cancel any queued Vitals refresh before restoring its original method.
        if (this._vitalsForegroundRefreshId) {
            GLib.source_remove(this._vitalsForegroundRefreshId);
            this._vitalsForegroundRefreshId = 0;
        }

        // Restore Vitals' instance method without disturbing a later third-party wrapper.
        for (const [indicator, hook] of this._vitalsForegroundHooks ?? []) {
            try {
                if (indicator && indicator._updateDisplay === hook.wrapper)
                    indicator._updateDisplay = hook.original;
            } catch (e) {}
        }
        this._vitalsForegroundHooks?.clear();

        this._stopAdaptiveStatusAreaTreeObserver();

        const restoreSnapshots = (snapshots) => {
            if (!snapshots) return;

            for (const [actor, originalStyle] of snapshots.entries()) {
                try {
                    if (actor && !actor.is_finalized?.() && !actor.is_destroyed?.() &&
                        typeof actor.set_style === "function") {
                        actor.set_style(originalStyle ?? null);
                    }
                } catch (e) {}
            }

            snapshots.clear();
        };

        // These maps contain disjoint actors: button backgrounds / clock label,
        // labels and icons inside buttons, and the workspace indicator dots.
        restoreSnapshots(this._statusAreaStyleSnapshots);
        restoreSnapshots(this._statusAreaContentStyleSnapshots);
        restoreSnapshots(this._workspaceDotStyleSnapshots);
    }

    _updatePanelAdaptiveColor() {
        const mc = this._extension?._masterContainer;
        if (mc && this._masterContainerBaseStyle) {
            mc.style = this._composeMasterContainerStyle(
                this._masterContainerBaseStyle,
            );
        }

        this._updateAdaptiveStatusAreaColors();
    }
    _createMasterContainer() {
        this._extension._masterContainer = new St.BoxLayout({
            name: "panel",
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: false,
            y_expand: true,
            style_class: "panel-layout-master",
        });

        this._extension._sections.left = new St.BoxLayout({
            name: "panel-section-left",
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: false,
            x_align: Clutter.ActorAlign.START,
        });

        this._extension._sections.center = new St.BoxLayout({
            name: "panel-section-center",
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: false,
            x_align: Clutter.ActorAlign.CENTER,
        });

        this._extension._sections.right = new St.BoxLayout({
            name: "panel-section-right",
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: false,
            x_align: Clutter.ActorAlign.END,
        });

        this._extension._masterContainer.add_child(
            this._extension._sections.left,
        );
        this._extension._masterContainer.add_child(
            this._extension._sections.center,
        );
        this._extension._masterContainer.add_child(
            this._extension._sections.right,
        );
    }

    _createZones() {
        const sections = ["left", "center", "right"];
        const zones = ["start", "center", "end"];

        sections.forEach((s) => {
            this._extension._zones[s] = zones.map((z) => {
                const zone = new St.BoxLayout({
                    name: `zone-${s}-${z}`,
                    orientation: Clutter.Orientation.HORIZONTAL,
                    x_expand: true,
                    x_align: Clutter.ActorAlign.CENTER,
                });
                this._extension._sections[s].add_child(zone);
                return zone;
            });
        });
    }

    _replacePanelContent() {
        ["_leftBox", "_centerBox", "_rightBox"].forEach((boxName) => {
            const box = Main.panel[boxName];
            if (box) {
                box.get_children().forEach((c) => {
                    if (c.get_parent() === box) box.remove_child(c);
                });
                box.x_expand = boxName === "_centerBox";
                box.visible = boxName === "_centerBox";
            }
        });

        Main.panel._centerBox.set_x_align(Clutter.ActorAlign.FILL);
        Main.panel._centerBox.set_x_expand(true);

        const existingParent = this._extension._masterContainer.get_parent();
        if (existingParent)
            existingParent.remove_child(this._extension._masterContainer);

        Main.panel._centerBox.add_child(this._extension._masterContainer);
        this._applyPanelWidth();
    }

    _getSectionLayoutParams(section, isDynamic, taskbarPos) {
        const params = { yExpand: true };

        if (isDynamic) {
            params.xExpand = false;
            params.xAlign =
                section === "left"
                    ? Clutter.ActorAlign.START
                    : section === "center"
                      ? Clutter.ActorAlign.CENTER
                      : Clutter.ActorAlign.END;
            return params;
        }

        const layouts = {
            left: {
                left: { xExpand: false, xAlign: Clutter.ActorAlign.START },
                center: { xExpand: false, xAlign: Clutter.ActorAlign.START },
                right: { xExpand: true, xAlign: Clutter.ActorAlign.END },
            },
            right: {
                left: { xExpand: true, xAlign: Clutter.ActorAlign.START },
                center: { xExpand: false, xAlign: Clutter.ActorAlign.END },
                right: { xExpand: false, xAlign: Clutter.ActorAlign.END },
            },
            center: {
                left: { xExpand: true, xAlign: Clutter.ActorAlign.START },
                center: { xExpand: false, xAlign: Clutter.ActorAlign.CENTER },
                right: { xExpand: true, xAlign: Clutter.ActorAlign.END },
            },
        };

        const layout = layouts[taskbarPos] || layouts.center;
        return { ...params, ...(layout[section] || layout.center) };
    }

    _readPanelLayoutState() {
        const s = this._extension._settings;

        const getNum = (key) => {
            try {
                const val = s.get_int(key);
                return typeof val === "number" && !isNaN(val) ? val : 0;
            } catch {
                return 0;
            }
        };

        const isDynamic = s.get_boolean("dynamic-panel-width");
        const taskbarPos = s.get_string("taskbar-position") || "center";
        const widthPct = getNum("panel-width") || 100;

        const monitor =
            Main.layoutManager.primaryMonitor ||
            Main.layoutManager.focusMonitor;
        const monitorWidth = monitor ? monitor.width : global.stage.width;

        return {
            s,
            getNum,
            isDynamic,
            taskbarPos,
            widthPct,
            monitorWidth,
            h: getNum("panel-height") || 32,
            mt: getNum("margin-top"),
            mb: getNum("margin-bottom"),
            ml: getNum("margin-left"),
            mr: getNum("margin-right"),
            rtl: getNum("border-radius-top-left"),
            rtr: getNum("border-radius-top-right"),
            rbl: getNum("border-radius-bottom-left"),
            rbr: getNum("border-radius-bottom-right"),
        };
    }

    _buildMasterContainerStyle(layoutState) {
        const {
            h,
            mt,
            mb,
            ml,
            mr,
            rtl,
            rtr,
            rbl,
            rbr,
            isDynamic,
            widthPct,
            monitorWidth,
        } = layoutState;
        const horizontalPadding = 10;

        let styleStr =
            `height:${h}px;` +
            `margin-top:${mt}px;` +
            `margin-bottom:${mb}px;` +
            `margin-left:${ml}px;` +
            `margin-right:${mr}px;` +
            `border-radius:${rtl}px ${rtr}px ${rbr}px ${rbl}px;` +
            `padding: 0px ${horizontalPadding / 2}px;`;

        let containerXExpand = false;
        if (!isDynamic) {
            const availW = Math.max(
                0,
                monitorWidth - ml - mr - horizontalPadding,
            );
            const calcW = Math.floor((availW * widthPct) / 100);
            containerXExpand = true;
            styleStr += `width:${calcW}px;`;
        }

        return {
            styleStr,
            containerXExpand,
            containerXAlign: Clutter.ActorAlign.CENTER,
        };
    }

    _applyPanelWidth() {
        if (
            !this._extension._masterContainer ||
            !this._extension._settings ||
            !Main.panel
        )
            return;

        const layoutState = this._readPanelLayoutState();
        const { h, mt, mb, isDynamic, taskbarPos, totalH } = {
            ...layoutState,
            totalH: layoutState.h + layoutState.mt + layoutState.mb,
        };

        this._setPanelInputPassthrough(isDynamic);

        const { styleStr, containerXExpand, containerXAlign } =
            this._buildMasterContainerStyle(layoutState);

        const sectionParams = {};
        ["left", "center", "right"].forEach((section) => {
            sectionParams[section] = this._getSectionLayoutParams(
                section,
                isDynamic,
                taskbarPos,
            );
        });

        Main.panel.set_height(totalH);
        Main.panel.remove_style_class_name("panel-solid");
        Main.panel.remove_style_class_name("solid");
        Main.panel.style =
            "background-color: transparent !important; background: none !important; " +
            "border: none !important; box-shadow: none !important;";

        if (Main.layoutManager.panelBox) {
            const panelBox = Main.layoutManager.panelBox;
            panelBox.set_height(totalH);

            const autoHide = this._extension._autoHideManager;
            if (autoHide?._syncPanelBoxReactivity) {
                autoHide._syncPanelBoxReactivity();
            } else {
                panelBox.reactive = !isDynamic;
            }
        }

        const mc = this._extension._masterContainer;
        mc.set_x_expand(containerXExpand);
        mc.set_x_align(containerXAlign);
        this._masterContainerBaseStyle = styleStr;
        mc.style = this._composeMasterContainerStyle(styleStr);

        ["left", "center", "right"].forEach((key) => {
            const sec = this._extension._sections[key];
            if (!sec) return;
            const p = sectionParams[key];
            sec.set_y_expand(p.yExpand);
            sec.set_x_expand(p.xExpand);
            sec.set_x_align(p.xAlign);
        });

        Main.panel.queue_relayout();

        GLib.idle_add(GLib.PRIORITY_LOW, () => {
            if (this._extension._autoHideManager?.updateBarrierGeometry) {
                this._extension._autoHideManager.updateBarrierGeometry();
            }
            return GLib.SOURCE_REMOVE;
        });

        if (this._extension._taskbar?._geometry?.scheduleMeasure) {
            this._extension._taskbar._geometry.scheduleMeasure();
        }
        // Keep status-area buttons in sync with panel settings.
        this._updateAdaptiveStatusAreaColors();
    }

    _restoreOriginalLayout() {
        const ext = this._extension;
        if (!ext._masterContainer) {
            this._restorePanelInputState();
            return;
        }

        ext._originalChildren.forEach((children, boxName) => {
            const box = Main.panel[boxName];
            if (!box) return;

            children.forEach((child) => {
                try {
                    let isValid = false;
                    try {
                        isValid =
                            child &&
                            (typeof child.is_finalized !== "function" ||
                                !child.is_finalized());
                    } catch (e) {
                        isValid = false;
                    }

                    if (isValid) {
                        if (child._visibilitySignalId) {
                            child.disconnect(child._visibilitySignalId);
                            delete child._visibilitySignalId;
                        }
                        delete child._hasPanelModifierVisibilitySignal;

                        const currentParent = child.get_parent();
                        if (currentParent) currentParent.remove_child(child);

                        box.add_child(child);
                        child.show();
                    }
                } catch (e) {}
            });
        });

        const masterParent = ext._masterContainer.get_parent();
        if (
            masterParent &&
            ext._masterContainer.get_parent() === masterParent
        ) {
            masterParent.remove_child(ext._masterContainer);
        }

        this._restorePanelHeight();
        this._restorePanelInputState();
    }

    _restorePanelHeight() {
        if (Main.panel) {
            Main.panel.set_height(-1);
        }
        if (Main.layoutManager.panelBox) {
            Main.layoutManager.panelBox.set_height(-1);
        }
    }

    _setPanelInputPassthrough(isDynamic) {
        if (!Main.panel || this._originalPanelReactive === null) {
            return;
        }

        Main.panel.reactive = isDynamic ? false : this._originalPanelReactive;
    }

    _restorePanelInputState() {
        if (Main.panel && this._originalPanelReactive !== null) {
            Main.panel.reactive = this._originalPanelReactive;
        }
    }

    _cleanup() {
        this._restoreAdaptiveStatusAreaColors();
        const ext = this._extension;

        const safeDestroy = (actor) => {
            if (!actor) return;
            try {
                const isNotFinalized =
                    typeof actor.is_finalized !== "function" ||
                    !actor.is_finalized();
                if (isNotFinalized) {
                    if (typeof actor.get_children === "function") {
                        actor.get_children().forEach((c) => {
                            if (c.get_parent() === actor) {
                                actor.remove_child(c);
                            }
                        });
                    }
                    actor.destroy();
                }
            } catch (e) {}
        };

        if (ext._zones) {
            Object.values(ext._zones)
                .flat()
                .forEach((zone) => safeDestroy(zone));
        }

        if (ext._sections) {
            Object.values(ext._sections).forEach((section) =>
                safeDestroy(section),
            );
        }

        if (ext._separators) {
            ext._separators.destroy();
            ext._separators = null;
        }

        safeDestroy(ext._masterContainer);

        ext._masterContainer = null;
        ext._sections = { left: null, center: null, right: null };
        ext._zones = { left: [], center: [], right: [] };
        ext._originalChildren.clear();
    }
}
