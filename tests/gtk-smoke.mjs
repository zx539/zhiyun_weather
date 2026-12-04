// Requires a display. Runs with a memory settings backend and fake credentials.
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import {chinaDate} from '../lib/budget.mjs';
import {AMAP, TENCENT} from '../lib/providers.mjs';
import {fillPreferencesWindow} from '../lib/preferences.js';

function check(condition, message) { if (!condition) throw new Error(message); }
GLib.setenv('GSETTINGS_BACKEND', 'memory', true);
const source = Gio.SettingsSchemaSource.new_from_directory(
    Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('schemas').get_path(),
    Gio.SettingsSchemaSource.get_default(), false);
const settings = new Gio.Settings({settings_schema: source.lookup('org.gnome.shell.extensions.rational-weather', true)});
function descendants(widget) {
    const items = [widget];
    for (let child = widget.get_first_child(); child; child = child.get_next_sibling())
        items.push(...descendants(child));
    return items;
}
function idle() {
    return new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
}
let failure = null;
const app = new Adw.Application({application_id: 'local.rationalweather.SettingsSmoke',
    flags: Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate', () => {
    const window = new Adw.PreferencesWindow({application: app});
    let stored = 'previously-saved-test-key';
    let tencentKey = null;
    let locked = true;
    let unlocks = 0;
    let automatic = false;
    let requestedAddress;
    const credentials = {
        lookupKey: async (_cancel, {unlock = false} = {}, provider) => {
            if (provider === TENCENT) return tencentKey;
            if (unlock) { locked = false; unlocks++; }
            if (locked) {
                const error = new Error('locked');
                error.code = 'CREDENTIAL_LOCKED';
                error.safeMessage = '密钥环已锁定';
                throw error;
            }
            return stored;
        },
        storeKey: async (key, _cancel, provider) => {
            if (provider === TENCENT) tencentKey = key;
            else stored = key;
            return true;
        },
        clearKey: async (_cancel, provider) => {
            if (provider === TENCENT) tencentKey = null;
            else stored = null;
            return true;
        },
        hasAutomaticKey: provider => provider === AMAP && automatic,
        enableAutomaticKey: async () => { automatic = true; },
        useKeyring: async () => { automatic = false; },
    };
    try {
        fillPreferencesWindow(window, settings, credentials, async (address, key, _cancel, provider) => {
            requestedAddress = address;
            if (provider === TENCENT) {
                check(key === tencentKey, 'Tencent lookup used the wrong Key');
                return [{address: '北京市海淀区', adcode: '110108'}];
            }
            check(key === stored, 'search did not use the saved Key');
            return [{address: '北京市朝阳区', adcode: '110105'}, {address: '长春市朝阳区', adcode: '220104'}];
        });
    } catch (error) {
        failure = error; app.quit(); return;
    }
    window.present();
    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        void (async () => {
            try {
                const widgets = descendants(window);
                const city = widgets.find(w => w instanceof Adw.EntryRow && w.title === '城市 adcode');
                const key = widgets.find(w => w instanceof Adw.PasswordEntryRow);
                check(city && key, 'configuration rows missing');
                await idle();
                const status = widgets.find(w => w instanceof Adw.ActionRow && w.title === '密钥环状态');
                const unlock = widgets.find(w => w instanceof Gtk.Button && w.label === '解锁密钥环');
                check(unlock && unlocks === 0, 'opening preferences must show the lock without prompting');
                unlock.emit('clicked');
                await idle();
                check(unlocks === 1 && !locked, 'explicit keyring unlock was not requested');
                check(status.subtitle.includes('已保存 Key') && key.text === '',
                    'unlock did not recover the saved Key without re-entry');
                check(unlock.label === '重新检查' && unlock.sensitive, 'unlock action did not reset');
                check(settings.get_int('credential-revision') === 1, 'unlock should request a weather refresh');
                city.text = '110101';
                city.emit('apply');
                check(settings.get_string('city') === '110101', 'city apply failed');
                city.text = 'bad-code';
                city.emit('apply');
                check(settings.get_string('city') === '110101', 'invalid city accepted');
                const address = widgets.find(w => w instanceof Adw.EntryRow && w.title === '搜索地址');
                address.text = '朝阳区';
                address.emit('entry-activated');
                await idle();
                check(requestedAddress === '朝阳区', 'address lookup was not submitted');
                check(settings.get_string('city') === '110101', 'lookup changed location before user selection');
                const candidates = descendants(window).filter(w => w instanceof Gtk.Button && w.label === '使用');
                check(candidates.length === 2, 'search did not present both candidates');
                candidates[1].emit('clicked');
                check(city.text === '220104' && settings.get_string('city') === '220104', 'selection did not fill and save the adcode');
                const automaticMode = widgets.find(w => w instanceof Gtk.Button && w.label === '启用免解锁');
                automaticMode.emit('clicked');
                await idle();
                check(automatic && automaticMode.label === '改用密钥环' && status.subtitle.includes('已启用免解锁'),
                    'preferences did not switch to the login-independent credential');
                automaticMode.emit('clicked');
                await idle();
                check(!automatic, 'preferences could not restore keyring mode');
                const save = widgets.find(w => w instanceof Gtk.Button && w.label === '保存');
                const remove = widgets.find(w => w instanceof Gtk.Button && w.label === '删除');
                check(save && remove, 'credential actions missing');
                key.text = '0123456789abcdef0123456789abcdef';
                save.emit('clicked');
                await idle();
                check(stored === '0123456789abcdef0123456789abcdef', 'credential save failed');
                check(key.text === '', 'credential field not cleared');
                check(settings.get_int('credential-revision') === 4, 'credential revision not notified');
                remove.emit('clicked');
                await idle();
                check(stored === null, 'credential deletion failed');
                check(settings.get_int('credential-revision') === 5, 'credential deletion not notified');
                const tencentInput = widgets.find(w => w instanceof Adw.PasswordEntryRow && w.title === '输入或替换腾讯 Key');
                const saveTencent = widgets.find(w => w instanceof Gtk.Button && w.label === '保存腾讯 Key');
                tencentInput.text = 'AAAAA-BBBBB-CCCCC-DDDDD-EEEEE-FFFFF';
                saveTencent.emit('clicked');
                await idle();
                check(tencentKey === 'AAAAA-BBBBB-CCCCC-DDDDD-EEEEE-FFFFF' && !stored && !tencentInput.text,
                    'Tencent credential not saved independently');
                address.text = '海淀区';
                address.emit('entry-activated');
                await idle();
                const tencentResult = descendants(window).find(w => w instanceof Gtk.Button && w.label === '使用');
                check(tencentResult && requestedAddress === '海淀区', 'Tencent-only address search missing');
                tencentResult.emit('clicked');
                check(city.text === '110108' && settings.get_string('city') === '110108', 'Tencent location selection failed');
                const interval = widgets.find(w => w instanceof Adw.SpinRow && w.title === '自动刷新间隔');
                const budget = widgets.find(w => w instanceof Adw.SpinRow && w.title === '自然月总体预算');
                const amap = widgets.find(w => w instanceof Adw.ActionRow && w.title === '高德天气 · 本月');
                const tencent = widgets.find(w => w instanceof Adw.ActionRow && w.title === '腾讯天气 · 今日');
                const usage = widgets.find(w => w instanceof Adw.ActionRow && w.title === '自然月总消耗（两家合计）');
                const sourceLink = tencent && descendants(tencent).find(w => w instanceof Gtk.LinkButton);
                check(sourceLink?.uri === 'https://lbs.qq.com/dev/console/quotaImprove', 'Tencent official reference missing');
                const day = chinaDate(Date.now());
                const month = day.slice(0, 7);
                settings.set_value('usage-summary', new GLib.Variant('(ssxxxx)', [month, day, 100, 15, 23, 5]));
                check(amap?.subtitle.includes('已用 15 · 预计剩余 4,985') && amap.subtitle.includes('总额 5,000'), 'Amap quota breakdown missing');
                check(tencent?.subtitle.includes('已用 23 · 预计剩余 5,977') && tencent.subtitle.includes('总额 6,000'), 'Tencent quota breakdown missing');
                check(usage?.subtitle.includes('已用 100') && usage.subtitle.includes('旧版未归属 5'), 'monthly usage or migration note missing');
                settings.set_value('usage-summary', new GLib.Variant('(ssxxxx)', [month, '2000-01-01', 100, 15, 23, 5]));
                check(tencent.subtitle.includes('已用 0') && usage.subtitle.includes('已用 100'), 'day rollover lost the whole monthly total');
                check(interval.value === 30 && budget.value === 4500, 'settings defaults not bound');
                interval.value = 60;
                budget.value = 20000;
                check(settings.get_int('refresh-minutes') === 60, 'interval binding failed');
                check(settings.get_int('monthly-budget') === 20000, 'budget above 5,000 not accepted');
                budget.value = 0;
                check(settings.get_int('monthly-budget') === 0 && usage.subtitle.includes('不限额'), 'unlimited budget not reflected');
                print('GTK preferences smoke passed: address search/selection, manual adcode validation, credential modes, simulated save/delete and settings bindings.');
            } catch (error) { failure = error; } finally { window.close(); app.quit(); }
        })();
        return GLib.SOURCE_REMOVE;
    });
});
app.run([]);
if (failure) throw failure;
