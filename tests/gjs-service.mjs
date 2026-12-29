// Exercise the actual GJS service, filesystem, cancellables and GLib scheduler.
// The only replaced boundaries are credential lookup and remote weather data.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {WeatherService} from '../lib/service.js';
import {chinaDate, monthKey, MINUTE} from '../lib/core.mjs';
import {CITY, liveResponse, forecastResponse, tencentResponse} from './fixtures.mjs';
import {AMAP, TENCENT} from '../lib/providers.mjs';

function check(condition, message) { if (!condition) throw new Error(message); }
const root = GLib.dir_make_tmp('rational-weather-service-XXXXXX');
const schemaDirectory = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('schemas');
const source = Gio.SettingsSchemaSource.new_from_directory(schemaDirectory.get_path(),
    Gio.SettingsSchemaSource.get_default(), false);
const settings = new Gio.Settings({settings_schema: source.lookup('org.gnome.shell.extensions.rational-weather', true)});
settings.set_string('city', CITY);
settings.set_int('monthly-budget', 4500);

class TestService extends WeatherService {
    _online() { return this.online ?? true; }
    async _lookupKey(provider) {
        if (this.keyError) throw this.keyError;
        return provider === AMAP || this.twin ? `isolated-test-key-${provider}` : null;
    }
    async _fetch(kind, city, key, provider) {
        this.calls ??= [];
        this.calls.push({kind, city, key, provider});
        if (this.hold) return this.hold;
        if (provider === TENCENT) return tencentResponse(kind, city);
        return kind === 'live' ? liveResponse(city) : forecastResponse(city);
    }
}

const services = [];
function makeService(subdirectory = 'normal') {
    const service = new TestService(settings, () => {}, {dataDirectory: `${root}/${subdirectory}`});
    services.push(service);
    check(!service.fatal, service.fatal);
    return service;
}
function removeTree(file) {
    if (file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) === Gio.FileType.DIRECTORY) {
        const entries = file.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        let entry;
        while ((entry = entries.next_file(null))) removeTree(file.get_child(entry.get_name()));
        entries.close(null);
    }
    file.delete(null);
}

try {
    const service = makeService();
    check(!service.calls, 'construction fetched data');
    check(service.schedule.interval === 30 * MINUTE, 'incorrect initial interval');
    const originalDeadline = service.schedule.deadline;
    check(originalDeadline > GLib.get_monotonic_time() / 1000, 'initial deadline already due');

    await service.refresh();
    check(service.calls.length === 2, 'full refresh did not issue two calls');
    check(service.engine.usage() === 2, 'service usage is incorrect');
    const summary = () => settings.get_value('usage-summary').deep_unpack();
    check(summary().slice(2).join() === '2,2,0,0', 'usage settings mirror did not update');
    const deadlineAfterRequest = service.schedule.deadline;
    await service.refresh();
    check(service.calls.length === 2, 'cooldown sent more requests');
    check(service.schedule.deadline === deadlineAfterRequest, 'cooldown postponed automatic request');
    const [, bytes] = service.file.load_contents(null);
    const text = new TextDecoder().decode(bytes);
    check(!text.includes('isolated-test-key'), 'credential leaked into cache');
    check(JSON.parse(text).live.value.temperature === 18, 'actual service persistence failed');
    const mode = service.file.query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null).get_attribute_uint32('unix::mode');
    check((mode & 0o777) === 0o600, 'actual service cache is not private');

    service.destroy();
    const restored = makeService();
    check(restored.engine.usage() === 2, 'usage reset on service restart');
    check(restored.engine.state.live?.value.temperature === 18, 'cached weather not restored');
    check(!restored.calls, 'restart triggered network');
    // A stale mirror must update even if no request is sent in the new month.
    settings.set_value('usage-summary', new GLib.Variant('(ssxxxx)', ['2000-01', '2000-01-01', 4000, 3888, 112, 0]));
    restored._syncUsage();
    check(summary().join() === `${monthKey(Date.now())},${chinaDate(Date.now())},2,2,0,0`, 'usage mirror stayed stale');

    settings.set_string('city', '310101');
    restored.configure();
    check(restored.engine.state.live === null && restored.engine.state.forecast === null, 'old city remained visible');
    check(restored.engine.usage() === 2, 'city switch reset budget');
    check(!restored.calls, 'configure triggered network');

    const startup = makeService('startup');
    startup.start();
    startup.online = false;
    await startup._tick();
    check(!startup.calls && startup.engine.usage() === 0, 'offline startup consumed quota');
    startup.online = true;
    startup.keyError = Object.assign(new Error('locked'), {code: 'CREDENTIAL_LOCKED'});
    await startup._tick();
    check(!startup.calls && startup.engine.usage() === 0, 'locked credentials consumed quota');
    startup.keyError = null;
    await startup._tick();
    check(startup.calls?.length === 2, 'startup did not refresh when the network and Key became ready');
    await startup._tick();
    check(startup.calls.length === 2, 'startup sent duplicate refreshes');

    const suspended = makeService('suspend');
    let release;
    suspended.hold = new Promise(resolve => { release = resolve; });
    const request = suspended.refresh();
    await Promise.resolve();
    await Promise.resolve();
    check(suspended.calls.length === 1, 'pending request not dispatched');
    suspended._setSuspended(true);
    release(liveResponse('310101'));
    await request;
    check(suspended.engine.message === '', 'cancelled loading notice remained');
    check(suspended.engine.state.live === null, 'cancelled data committed');
    check(suspended.calls.length === 1, 'suspend dispatched forecast');
    await suspended.refresh();
    check(suspended.calls.length === 1, 'manual request ran while suspended');
    suspended._setSuspended(false);
    check(suspended.calls.length === 1, 'resume triggered request');
    check(suspended.schedule.deadline - GLib.get_monotonic_time() / 1000 > 29 * MINUTE,
        'resume did not wait a full interval');
    check(suspended.engine.usage() === 1, 'cancelled request lost quota accounting');

    const longSleep = makeService('long-sleep');
    longSleep._setSuspended(true, 1000, 500);
    longSleep._setSuspended(false, 1000 + 15 * MINUTE - 1, 500);
    await longSleep._tick(Date.now(), 500, 1000 + 15 * MINUTE - 1);
    check(!longSleep.calls, 'sleep less than 15 minutes triggered a request');
    longSleep._setSuspended(true, 1000, 500);
    longSleep._setSuspended(false, 1000 + 15 * MINUTE + 100, 600);
    await longSleep._tick(Date.now(), 600, 1000 + 15 * MINUTE + 100);
    check(longSleep.calls?.length === 2, 'sleep for exactly 15 minutes did not refresh');
    longSleep._setSuspended(false);
    await longSleep._tick(Date.now(), 600, 1000 + 15 * MINUTE + 100);
    check(longSleep.calls.length === 2, 'duplicate wake sent another refresh');

    const missedSignal = makeService('missed-signal');
    const wall = Date.now();
    // Whole milliseconds keep this exact 15-minute threshold fixture deterministic.
    const mono = Math.floor(GLib.get_monotonic_time() / 1000);
    await missedSignal._tick(wall, mono, mono + 1000);
    await missedSignal._tick(wall + 30 * MINUTE, mono + 1000, mono + 2000);
    check(!missedSignal.calls, 'a wall-clock change looked like a resume');
    await missedSignal._tick(wall + 45 * MINUTE + 1000, mono + 2000, mono + 3000 + 15 * MINUTE);
    check(missedSignal.calls?.length === 2, 'missed logind signal prevented resume refresh');

    settings.set_string('city', '110101');
    startup.configure('city');
    check(startup.engine.state.live === null, 'old location weather not invalidated');
    await startup._tick();
    check(startup.calls.length === 4 && startup.calls.slice(2).every(call => call.city === '110101'),
        'new location did not refresh with the new adcode');

    const dual = makeService('dual');
    dual.twin = true;
    await dual.refresh('startup');
    check(dual.calls.map(call => call.provider).join() === 'amap,amap', 'initial round should be Amap');
    dual.destroy();
    const dualRestart = makeService('dual');
    dualRestart.twin = true;
    dualRestart.start();
    await dualRestart._tick();
    check(dualRestart.calls.map(call => call.provider).join() === 'tencent,tencent', 'startup did not resume rotation');
    check(dualRestart.engine.state.live?.provider === TENCENT && dualRestart.engine.usage() === 4,
        'Tencent results or shared quota were not persisted');

    check(summary().slice(2).join() === '4,2,2,0', 'dual usage not mirrored separately');

    const cooling = makeService('cooling');
    cooling.twin = true;
    cooling.engine.state.lastProvider = AMAP;
    cooling.engine.state.tencentNextAt = Date.now() + MINUTE;
    const waiting = cooling.refresh();
    await Promise.resolve();
    await Promise.resolve();
    check(cooling.waits.size === 1 && cooling.engine.displayMessage.includes('冷却'), 'Tencent cooldown missing');
    cooling._setSuspended(true);
    await waiting;
    check(!cooling.calls && !cooling.waits.size && !cooling.engine.busy, 'cancelled Tencent wait leaked work');
    check(cooling.engine.usage() === 0 && !cooling.engine.state.lastManual, 'cancelled wait consumed quota or manual turn');

    const legacy = makeService('legacy');
    legacy.destroy();
    const previous = {version: 1, ledger: {[monthKey(Date.now())]: 12}, city: '110101', lastProvider: AMAP};
    legacy.file.replace_contents(new TextEncoder().encode(JSON.stringify(previous)), null, false,
        Gio.FileCreateFlags.PRIVATE, null);
    const migrated = makeService('legacy');
    check(summary().slice(2).join() === '12,0,0,12', 'migration changed or assigned legacy usage');
    await migrated.refresh('startup');
    check(summary().slice(2).join() === '14,2,0,12', 'new usage was not tracked after migration');

    const corruptDirectory = `${root}/corrupt`;
    GLib.mkdir_with_parents(corruptDirectory, 0o700);
    const corruptFile = Gio.File.new_for_path(`${corruptDirectory}/state.json`);
    corruptFile.replace_contents(new TextEncoder().encode('{broken'), null, false, Gio.FileCreateFlags.PRIVATE, null);
    const corrupt = new TestService(settings, () => {}, {dataDirectory: corruptDirectory});
    services.push(corrupt);
    check(Boolean(corrupt.fatal), 'corrupt ledger not blocked');
    await corrupt.refresh();
    check(!corrupt.calls, 'corrupt ledger permitted a request');
    print('GJS service passed: actual persistence, startup/retry, cooldown, city changes, 15-minute suspend threshold, missed signal and damaged ledger. No real API or keyring calls.');
} finally {
    for (const service of services) service.destroy();
    removeTree(Gio.File.new_for_path(root));
}
