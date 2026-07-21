import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {QuickSlider} from 'resource:///org/gnome/shell/ui/quickSettings.js';

const XRANDR_MIN_BRIGHTNESS = 0.05;
const DDC_MIN_BRIGHTNESS = 0.01;
const APPLY_DEBOUNCE_MS = 50;
const SETUP_RETRY_MS = 250;

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function runSync(argv) {
    const process = Gio.Subprocess.new(
        argv,
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
    const [, stdout, stderr] = process.communicate_utf8(null, null);

    return {
        successful: process.get_successful(),
        stdout,
        stderr,
    };
}

function isInternalOutput(name) {
    return /^(?:card\d+-)?(?:eDP|LVDS|DSI)(?:-|$)/i.test(name);
}

function normalizeConnector(name) {
    return name
        .replace(/^card\d+-/i, '')
        .replace(/^HDMI-A-/i, 'HDMI-')
        .toUpperCase();
}

function connectorLabel(connector, displayNumber) {
    return connector
        ? connector.replace(/^card\d+-/i, '')
        : `Display ${displayNumber}`;
}

function queryXrandrOutputs() {
    if (GLib.getenv('XDG_SESSION_TYPE') === 'wayland' ||
        !GLib.find_program_in_path('xrandr'))
        return [];

    const result = runSync(['xrandr', '--verbose']);
    if (!result.successful)
        return [];

    const outputs = [];
    let current = null;

    for (const line of result.stdout.split('\n')) {
        const connected = line.match(
            /^(\S+)\s+connected(?:\s+(primary))?\s+(\d+)x(\d+)\+[-\d]+\+[-\d]+/);

        if (connected) {
            current = {
                name: connected[1],
                primary: connected[2] === 'primary',
                brightness: 1.0,
            };

            if (!isInternalOutput(current.name))
                outputs.push(current);
            continue;
        }

        if (/^\S+\s+(?:connected|disconnected)/.test(line)) {
            current = null;
            continue;
        }

        const brightness = line.match(/^\s*Brightness:\s*([0-9.]+)/);
        if (current && !isInternalOutput(current.name) && brightness)
            current.brightness = clamp(Number.parseFloat(brightness[1]), 0, 1);
    }

    return outputs;
}

function queryDdcDisplays() {
    if (!GLib.find_program_in_path('ddcutil'))
        return [];

    const result = runSync(['ddcutil', 'detect', '--brief']);
    if (!result.successful)
        return [];

    const displays = [];
    let current = null;

    for (const line of result.stdout.split('\n')) {
        const display = line.match(/^Display\s+(\d+)/i);
        if (display) {
            current = {
                number: Number.parseInt(display[1], 10),
                connector: null,
            };
            displays.push(current);
            continue;
        }

        const connector = line.match(/^\s*DRM connector:\s*(\S+)/i);
        if (current && connector)
            current.connector = connector[1];
    }

    return displays.filter(display =>
        !display.connector || !isInternalOutput(display.connector));
}

function queryDdcBrightness(displayNumber) {
    const result = runSync([
        'ddcutil', 'getvcp', '10',
        '--display', String(displayNumber),
        '--brief',
    ]);

    if (!result.successful)
        return null;

    const terse = result.stdout.match(/VCP\s+(?:0x)?10\s+\w\s+(\d+)\s+(\d+)/i);
    if (terse) {
        const current = Number.parseInt(terse[1], 10);
        const maximum = Number.parseInt(terse[2], 10);
        return maximum > 0
            ? {ratio: clamp(current / maximum, 0, 1), maximum}
            : null;
    }

    const verbose = result.stdout.match(
        /(?:0x)?10.*?current value\s*=\s*(\d+).*?max value\s*=\s*(\d+)/is);
    if (!verbose)
        return null;

    const current = Number.parseInt(verbose[1], 10);
    const maximum = Number.parseInt(verbose[2], 10);
    return maximum > 0
        ? {ratio: clamp(current / maximum, 0, 1), maximum}
        : null;
}

function queryExternalOutputs() {
    const xrandrOutputs = queryXrandrOutputs();
    const ddcDisplays = queryDdcDisplays();
    const usedDdcDisplays = new Set();
    const outputs = [];

    for (const xrandrOutput of xrandrOutputs) {
        const normalized = normalizeConnector(xrandrOutput.name);
        let ddcDisplay = ddcDisplays.find(candidate =>
            candidate.connector &&
            normalizeConnector(candidate.connector) === normalized);

        if (!ddcDisplay && xrandrOutputs.length === 1 && ddcDisplays.length === 1)
            [ddcDisplay] = ddcDisplays;

        if (ddcDisplay && !usedDdcDisplays.has(ddcDisplay)) {
            usedDdcDisplays.add(ddcDisplay);
            const brightness = queryDdcBrightness(ddcDisplay.number);
            outputs.push({
                name: xrandrOutput.name,
                primary: xrandrOutput.primary,
                brightness: brightness?.ratio ?? xrandrOutput.brightness,
                backend: 'ddc',
                ddcDisplay: ddcDisplay.number,
                ddcMaximum: brightness?.maximum ?? 100,
                xrandrOutput: xrandrOutput.name,
            });
        } else {
            outputs.push({
                name: xrandrOutput.name,
                primary: xrandrOutput.primary,
                brightness: xrandrOutput.brightness,
                backend: 'xrandr',
                ddcDisplay: null,
                ddcMaximum: 100,
                xrandrOutput: xrandrOutput.name,
            });
        }
    }

    for (const ddcDisplay of ddcDisplays) {
        if (usedDdcDisplays.has(ddcDisplay))
            continue;

        const brightness = queryDdcBrightness(ddcDisplay.number);
        outputs.push({
            name: connectorLabel(ddcDisplay.connector, ddcDisplay.number),
            primary: false,
            brightness: brightness?.ratio ?? 1.0,
            backend: 'ddc',
            ddcDisplay: ddcDisplay.number,
            ddcMaximum: brightness?.maximum ?? 100,
            xrandrOutput: null,
        });
    }

    outputs.sort((left, right) => {
        if (left.primary !== right.primary)
            return left.primary ? -1 : 1;
        return left.name.localeCompare(right.name);
    });

    return outputs;
}

const ExternalBrightnessSlider = GObject.registerClass(
class ExternalBrightnessSlider extends QuickSlider {
    _init(output) {
        super._init({
            iconName: 'display-brightness-symbolic',
        });

        this._output = output.name;
        this._backend = output.backend;
        this._ddcDisplay = output.ddcDisplay;
        this._ddcMaximum = output.ddcMaximum;
        this._xrandrOutput = output.xrandrOutput;
        this._applySourceId = 0;
        this._pendingBrightness = output.brightness;

        const backendName = this._backend === 'ddc' ? 'DDC/CI' : 'XRandR';
        this.slider.accessible_name =
            `External brightness ${this._output} via ${backendName}`;
        this.iconLabel = this.slider.accessible_name;

        this._outputLabel = new St.Label({
            style_class: 'screen-lighting-output',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.get_child().insert_child_at_index(this._outputLabel, 2);

        this.slider.value = this._brightnessToSlider(output.brightness);
        this._updateLabel(output.brightness);

        this.slider.connect('notify::value', () => this._queueApply());
        this.connect('destroy', () => this._cleanup());
    }

    _minimumBrightness() {
        return this._backend === 'ddc'
            ? DDC_MIN_BRIGHTNESS
            : XRANDR_MIN_BRIGHTNESS;
    }

    _brightnessToSlider(brightness) {
        const minimum = this._minimumBrightness();
        return clamp((brightness - minimum) / (1 - minimum), 0, 1);
    }

    _sliderToBrightness() {
        const minimum = this._minimumBrightness();
        return minimum + this.slider.value * (1 - minimum);
    }

    _queueApply() {
        this._pendingBrightness = this._sliderToBrightness();
        this._updateLabel(this._pendingBrightness);

        if (this._applySourceId)
            return;

        this._applySourceId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            APPLY_DEBOUNCE_MS,
            () => {
                this._applySourceId = 0;
                this._applyBrightness(this._pendingBrightness);
                return GLib.SOURCE_REMOVE;
            });
    }

    _applyBrightness(brightness) {
        if (this._backend === 'ddc') {
            this._applyDdcBrightness(brightness);
            return;
        }

        this._applyXrandrBrightness(brightness);
    }

    _applyDdcBrightness(brightness) {
        const value = Math.round(
            clamp(brightness, 0, 1) * this._ddcMaximum);

        try {
            const process = Gio.Subprocess.new([
                'ddcutil', 'setvcp', '10', String(value),
                '--display', String(this._ddcDisplay),
                '--noverify',
            ], Gio.SubprocessFlags.NONE);

            process.wait_check_async(null, (source, result) => {
                try {
                    source.wait_check_finish(result);
                } catch (error) {
                    this._useXrandrFallback(brightness, error);
                }
            });
        } catch (error) {
            this._useXrandrFallback(brightness, error);
        }
    }

    _useXrandrFallback(brightness, error) {
        if (this._xrandrOutput) {
            logError(error,
                `DDC/CI failed for ${this._output}; using XRandR`);
            this._applyXrandrBrightness(brightness);
        } else {
            logError(error, `DDC/CI failed for ${this._output}`);
        }
    }

    _applyXrandrBrightness(brightness) {
        if (!this._xrandrOutput)
            return;

        try {
            const process = Gio.Subprocess.new([
                'xrandr',
                '--output', this._xrandrOutput,
                '--brightness', Math.max(
                    XRANDR_MIN_BRIGHTNESS, brightness).toFixed(3),
            ], Gio.SubprocessFlags.NONE);

            process.wait_check_async(null, (source, result) => {
                try {
                    source.wait_check_finish(result);
                } catch (error) {
                    logError(error,
                        `Failed to change brightness for ${this._output}`);
                }
            });
        } catch (error) {
            logError(error,
                `Failed to start xrandr for ${this._output}`);
        }
    }

    _updateLabel(brightness) {
        this._outputLabel.text =
            `${this._output} ${Math.round(brightness * 100)}%`;
    }

    _cleanup() {
        if (this._applySourceId) {
            GLib.source_remove(this._applySourceId);
            this._applySourceId = 0;
        }
    }
});

export default class ScreenLightingExtension extends Extension {
    enable() {
        this._sliders = [];
        this._quickSettings = null;
        this._anchorItem = null;
        this._monitorsChangedId = 0;
        this._setupRetryId = 0;
        this._enabled = true;

        this._setupOrRetry();
    }

    disable() {
        this._enabled = false;

        if (this._setupRetryId) {
            GLib.source_remove(this._setupRetryId);
            this._setupRetryId = 0;
        }

        if (this._monitorsChangedId) {
            Main.layoutManager.disconnect(this._monitorsChangedId);
            this._monitorsChangedId = 0;
        }

        this._destroySliders();
        this._quickSettings = null;
        this._anchorItem = null;
    }

    _setupOrRetry() {
        const quickSettings = Main.panel?.statusArea?.quickSettings;

        if (!quickSettings) {
            this._setupRetryId = GLib.timeout_add(
                GLib.PRIORITY_DEFAULT,
                SETUP_RETRY_MS,
                () => {
                    this._setupRetryId = 0;
                    if (this._enabled)
                        this._setupOrRetry();
                    return GLib.SOURCE_REMOVE;
                });
            return;
        }

        this._quickSettings = quickSettings;
        this._anchorItem =
            quickSettings._brightness?.quickSettingsItems?.[0] ??
            quickSettings._volumeOutput?.quickSettingsItems?.[0] ??
            null;

        this._monitorsChangedId = Main.layoutManager.connect(
            'monitors-changed', () => this._refresh());

        this._refresh();
    }

    _refresh() {
        if (!this._enabled || !this._quickSettings)
            return;

        let outputs;
        try {
            outputs = queryExternalOutputs();
        } catch (error) {
            logError(error, 'Failed to enumerate external displays');
            return;
        }

        this._destroySliders();

        const sibling = this._anchorItem?.get_next_sibling() ?? null;
        if (sibling) {
            for (const output of [...outputs].reverse()) {
                const slider = new ExternalBrightnessSlider(output);
                this._quickSettings.menu.insertItemBefore(slider, sibling, 2);
                this._sliders.unshift(slider);
            }
        } else {
            for (const output of outputs) {
                const slider = new ExternalBrightnessSlider(output);
                this._quickSettings.menu.addItem(slider, 2);
                this._sliders.push(slider);
            }
        }
    }

    _destroySliders() {
        for (const slider of this._sliders ?? []) {
            try {
                slider.menu?.destroy();
                slider.destroy();
            } catch (error) {
                logError(error,
                    'Failed to destroy external brightness slider');
            }
        }
        this._sliders = [];
    }
}
