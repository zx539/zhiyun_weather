import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {WeatherEngine, MINUTE} from './core.mjs';
import {RefreshSchedule} from './schedule.mjs';
import {lookupKey} from './credentials.js';
import {WeatherClient} from './weather-client.js';

const decoder = new TextDecoder();
const encoder = new TextEncoder();

const RESUME_THRESHOLD = 15 * MINUTE;
const monotonicMs = () => GLib.get_monotonic_time() / 1000;

function bootMs() {
    try {
        const [, bytes] = GLib.file_get_contents('/proc/uptime');
        return Number(decoder.decode(bytes).split(' ', 1)[0]) * 1000;
    } catch { return NaN; }
}

export class WeatherService {
    constructor(settings, changed, {dataDirectory = null} = {}) {
        this.settings = settings;
        this.changed = changed;
        this.alive = true;
        this.suspended = false;
        this.cancellables = new Set();
        this.waits = new Map();
        this.client = new WeatherClient();
        this.pending = null;
        this.sleepOffset = bootMs() - monotonicMs();
        const directory = dataDirectory ?? GLib.build_filenamev([GLib.get_user_data_dir(), 'rational-weather']);
        this.file = Gio.File.new_for_path(GLib.build_filenamev([directory, 'state.json']));
        let state = null;
        try {
            if (GLib.mkdir_with_parents(directory, 0o700) !== 0)
                throw new Error('directory');
            try {
                const [, bytes] = this.file.load_contents(null);
                if (bytes.length > 2_000_000) throw new Error('oversized');
                state = JSON.parse(decoder.decode(bytes));
                if (state === null) throw new Error('invalid state');
            } catch (error) {
                if (!error.matches?.(Gio.io_error_quark(), Gio.IOErrorEnum.NOT_FOUND)) throw error;
            }
            this.engine = new WeatherEngine({state, now: () => Date.now(),
                save: value => this._save(value), fetch: (...args) => this._fetch(...args),
                lookupKey: provider => this._lookupKey(provider), sleep: ms => this._sleep(ms),
                changed: () => { if (this.alive) this.changed(); }});
            // configure() may notify; views are installed by the extension afterwards.
            this.configure();
        } catch {
            this.fatal = '无法读取或保存本地数据，已停止请求。请检查 ~/.local/share/rational-weather/state.json 的权限及内容。';
        }
    }

    _save(state) {
        this.file.replace_contents(encoder.encode(JSON.stringify(state)), null, false,
            Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        // replace_contents preserves an existing file's mode; make the cache private on every write.
        try {
            this.file.set_attribute_uint32('unix::mode', 0o600, Gio.FileQueryInfoFlags.NONE, null);
        } catch {
            throw new Error('无法设置本地缓存权限');
        }
        this._syncUsage();
    }

    _syncUsage() {
        if (!this.engine) return;
        const {month, day, count, amap, tencent, unassigned} = this.engine.usageSummary();
        const summary = new GLib.Variant('(ssxxxx)', [month, day, count, amap, tencent, unassigned]);
        if (!this.settings.get_value('usage-summary').equal(summary)) this.settings.set_value('usage-summary', summary);
    }

    async _lookupKey(provider) {
        const cancellable = new Gio.Cancellable();
        this.cancellables.add(cancellable);
        try { return await lookupKey(cancellable, {}, provider); } finally { this.cancellables.delete(cancellable); }
    }

    async _fetch(kind, city, key, provider) {
        const cancellable = new Gio.Cancellable();
        this.cancellables.add(cancellable);
        try { return await this.client.weather(kind, city, key, cancellable, provider); }
        finally { this.cancellables.delete(cancellable); }
    }

    _sleep(ms) {
        return new Promise(resolve => {
            const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.ceil(ms), () => {
                this.waits.delete(id);
                resolve();
                return GLib.SOURCE_REMOVE;
            });
            this.waits.set(id, resolve);
        });
    }

    _cancel() {
        for (const cancellable of this.cancellables) cancellable.cancel();
        for (const [id, resolve] of this.waits) { GLib.source_remove(id); resolve(); }
        this.waits.clear();
    }

    configure(reason) {
        if (!this.engine || !this.alive) return;
        this.engine.configure(this.settings.get_string('city'), this.settings.get_int('monthly-budget'));
        this._cancel();
        this._resetSchedule();
        try { this.engine.persist(); } catch {
            this.fatal = '无法保存本地数据，已暂停请求，请检查数据目录权限。';
            this.changed();
            return;
        }
        this.fatal = null;
        if (this.started) {
            this.start();
            if (reason === 'city' || reason === 'credential-revision') this._queueRefresh(reason);
        }
        this.changed();
    }

    _resetSchedule() {
        const interval = this.engine.delay(this.settings.get_int('refresh-minutes') * MINUTE);
        this.schedule = new RefreshSchedule(interval, Date.now(), monotonicMs());
    }

    start() {
        this.started = true;
        if (!this.alive || !this.engine || this.fatal || this.timer) return;
        this._queueRefresh('startup');
        this.timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 15, () => {
            void this._tick();
            return GLib.SOURCE_CONTINUE;
        });
        try {
            this.bus = Gio.DBus.system;
            this.sleepSignal = this.bus.signal_subscribe('org.freedesktop.login1',
                'org.freedesktop.login1.Manager', 'PrepareForSleep', '/org/freedesktop/login1',
                null, Gio.DBusSignalFlags.NONE, (_bus, _sender, _path, _interface, _signal, params) => {
                    this._setSuspended(params.deep_unpack()[0]);
                });
        } catch { /* The uptime/monotonic comparison still detects resume. */ }
    }

    _queueRefresh(source) {
        this.pending = {source, retries: 0};
    }

    _online() {
        return Gio.NetworkMonitor.get_default().get_network_available();
    }

    _tick(wall = Date.now(), monotonic = monotonicMs(), boot = bootMs()) {
        if (!this.alive || !this.schedule) return;
        this._syncUsage();
        if (!this.suspended) {
            const offset = boot - monotonic;
            // /proc/uptime includes time asleep, unlike CLOCK_MONOTONIC. This
            // also catches a resume when logind's PrepareForSleep was missed.
            if (offset - this.sleepOffset >= RESUME_THRESHOLD) {
                this._resetSchedule();
                this._queueRefresh('resume');
            }
            this.sleepOffset = offset;
            const scheduled = this.schedule.tick(wall, monotonic);
            if (scheduled && !this.pending) this._queueRefresh('scheduled');
        }
        this.changed(); // Re-evaluate expiration even when no request runs.
        if (this.suspended || this.fatal || this.engine.busy || !this.pending || !this._online()) return;
        const pending = this.pending;
        this.pending = null;
        const generation = this.engine.generation;
        return this.refresh(pending.source).then(() => {
            // PAM/Secret Service may not be ready yet; these checks use no API quota.
            if (this.alive && this.engine.generation === generation && !this.pending &&
                ['CREDENTIAL_LOCKED', 'CREDENTIAL_UNAVAILABLE'].includes(this.engine.credentialErrorCode) &&
                pending.retries < 3) {
                this.pending = {...pending, retries: pending.retries + 1};
            }
        });
    }

    _setSuspended(suspended, boot = bootMs(), monotonic = monotonicMs(), wall = Date.now()) {
        if (suspended === this.suspended) return;
        this.suspended = suspended;
        if (suspended) this.sleepStarted = {boot, monotonic, wall};
        else {
            const elapsed = (Number.isFinite(boot - this.sleepStarted.boot) ?
                boot - this.sleepStarted.boot : wall - this.sleepStarted.wall) - (monotonic - this.sleepStarted.monotonic);
            if (elapsed >= RESUME_THRESHOLD)
                this._queueRefresh('resume');
            this.sleepStarted = null;
            this.sleepOffset = boot - monotonic; // Don't detect the same wake twice.
        }
        this.engine.cancel();
        this._cancel();
        this._resetSchedule();
        this.changed();
    }

    async refresh(source = 'manual') {
        if (!this.alive || this.suspended || this.fatal || !this.engine || this.engine.busy) return;
        const generation = this.engine.generation;
        const lastRequest = this.engine.lastRequest;
        const pending = this.pending;
        await this.engine.refresh(source);
        if (!this.alive) return;
        // Rejected manual clicks must not push the automatic deadline back.
        // A cancelled old task must not overwrite a new configuration/resume deadline.
        if (generation === this.engine.generation &&
            (source !== 'manual' || lastRequest !== this.engine.lastRequest)) {
            if (source === 'manual' && this.pending === pending) this.pending = null;
            this._resetSchedule();
        }
        this.changed();
    }

    destroy() {
        if (!this.alive) return;
        this.alive = false;
        this.engine?.stop();
        if (this.timer) GLib.source_remove(this.timer);
        if (this.sleepSignal) this.bus.signal_unsubscribe(this.sleepSignal);
        this.timer = this.sleepSignal = null;
        this._cancel();
        this.pending = null;
        this.client.destroy();
    }
}
