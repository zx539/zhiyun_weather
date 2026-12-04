import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

import {WeatherClient} from './weather-client.js';
import {AMAP, TENCENT} from './providers.mjs';

export function addLocationPreferences(window, page, settings, lookupKey, searchAddress) {
    const client = searchAddress ? null : new WeatherClient();
    const search = searchAddress ?? ((...args) => client.search(...args));
    const group = new Adw.PreferencesGroup({title: '修改定位',
        description: '搜索城市、区县或详细地址。选择结果后自动填写并保存行政区划编码（adcode），然后刷新当地天气。'});
    page.add(group);
    const address = new Adw.EntryRow({title: '搜索地址'});
    const searchButton = new Gtk.Button({label: '搜索', valign: Gtk.Align.CENTER, sensitive: false});
    address.add_suffix(searchButton);
    group.add(address);
    const status = new Adw.ActionRow({title: '搜索结果', subtitle: '搜索时会将输入的地址发送给高德或腾讯。', use_markup: false});
    group.add(status);
    const results = [];
    let request = null;
    function resetResults() {
        for (const row of results.splice(0)) group.remove(row);
    }
    const city = new Adw.EntryRow({title: '城市 adcode', text: settings.get_string('city'),
        show_apply_button: true});
    const saveCity = value => {
        if (!settings.set_string('city', value)) {
            window.add_toast(new Adw.Toast({title: '无法保存定位，请检查设置权限'}));
            return false;
        }
        city.text = value;
        return true;
    };
    city.connect('apply', () => {
        const value = city.text.trim();
        if (value && !/^\d{6}$/.test(value)) {
            window.add_toast(new Adw.Toast({title: '请输入六位数字 adcode，或留空清除定位'}));
            return;
        }
        if (saveCity(value)) window.add_toast(new Adw.Toast({title: value ? '定位已保存' : '定位已清除'}));
    });
    group.add(city);

    async function findAddress() {
        const query = address.text.trim();
        if (!query || request) return;
        if (query.length > 150) {
            status.subtitle = '请输入不超过 150 个字符的地址。';
            return;
        }
        resetResults();
        const current = new Gio.Cancellable();
        request = current;
        searchButton.sensitive = false;
        status.subtitle = '正在搜索…';
        try {
            // Submit to one provider only, preferring the original (Amap) search.
            let provider = AMAP;
            let key;
            let credentialError;
            for (const candidate of [AMAP, TENCENT]) {
                try { key = await lookupKey(current, {}, candidate); }
                catch (error) { credentialError ??= error; }
                if (current.is_cancelled()) return;
                if (key) { provider = candidate; break; }
            }
            if (!key) {
                if (credentialError) throw credentialError;
                status.subtitle = '请先保存下方任一 Web 服务 Key。';
                return;
            }
            const matches = await search(query, key, current, provider);
            if (current.is_cancelled()) return;
            for (const {adcode, address: label} of matches) {
                const row = new Adw.ActionRow({title: label, subtitle: `adcode：${adcode}`, use_markup: false});
                const apply = new Gtk.Button({label: '使用', valign: Gtk.Align.CENTER});
                row.add_suffix(apply);
                row.activatable_widget = apply;
                apply.connect('clicked', () => {
                    if (saveCity(adcode)) status.subtitle = `当前定位：${label}（${adcode}）`;
                });
                group.add(row);
                results.push(row);
            }
            status.subtitle = matches.length ? '请选择用于天气预报的地址。' : '未找到匹配地址。试试加上省市名称，或直接填写 adcode。';
        } catch (error) {
            if (!current.is_cancelled()) status.subtitle = error.safeMessage ?? '无法搜索地址，请稍后重试。';
        } finally {
            if (request === current) {
                request = null;
                searchButton.sensitive = true;
            }
        }
    }
    searchButton.connect('clicked', () => void findAddress());
    address.connect('entry-activated', () => void findAddress());
    address.connect('notify::text', () => {
        request?.cancel();
        request = null;
        resetResults();
        searchButton.sensitive = Boolean(address.text.trim());
        status.subtitle = '搜索时会将输入的地址发送给高德或腾讯。';
    });
    return () => { request?.cancel(); request = null; client?.destroy(); };
}
