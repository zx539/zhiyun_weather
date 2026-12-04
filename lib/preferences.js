import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

import * as Credentials from './credentials.js';
import {addLocationPreferences} from './location-preferences.js';
import {AMAP, TENCENT, providerName} from './providers.mjs';

export function fillPreferencesWindow(window, settings, credentials = Credentials, searchAddress = null) {
    window.set_default_size(660, 720);
    const page = new Adw.PreferencesPage({title: '知云天气', icon_name: 'weather-clear-symbolic'});
    window.add(page);
    const closeLocation = addLocationPreferences(window, page, settings, credentials.lookupKey, searchAddress);

    const closeKeys = [AMAP, TENCENT].map(provider => addCredentialPreferences(window, page, settings, credentials, provider));

    const refreshGroup = new Adw.PreferencesGroup({title: '刷新与预算',
        description: '两家的 Key 都可用时按轮交替，每轮只访问一家。登录后和休眠满 15 分钟唤醒后，联网时自动刷新一次。失败后延长定时刷新间隔，最多为设定间隔的八倍。'});
    page.add(refreshGroup);
    const interval = new Adw.SpinRow({title: '自动刷新间隔', subtitle: '分钟，默认 30',
        adjustment: new Gtk.Adjustment({lower: 15, upper: 1440, step_increment: 15, page_increment: 60})});
    settings.bind('refresh-minutes', interval, 'value', Gio.SettingsBindFlags.DEFAULT);
    refreshGroup.add(interval);
    const budget = new Adw.SpinRow({title: '自然月本地请求预算', subtitle: '两家合计，默认 4,500，最多 5,000；每轮通常两次请求',
        adjustment: new Gtk.Adjustment({lower: 1, upper: 5000, step_increment: 100, page_increment: 500})});
    settings.bind('monthly-budget', budget, 'value', Gio.SettingsBindFlags.DEFAULT);
    refreshGroup.add(budget);
    const usage = new Adw.ActionRow({title: '本地使用估计',
        subtitle: `${settings.get_string('usage-month') || '尚未请求'}：${settings.get_int('usage-count')} 次`});
    refreshGroup.add(usage);
    const ids = ['usage-month', 'usage-count'].map(key => settings.connect(`changed::${key}`, () => {
        usage.subtitle = `${settings.get_string('usage-month')}：${settings.get_int('usage-count')} 次`;
    }));
    refreshGroup.add(new Adw.ActionRow({title: '以各服务商控制台为准',
        subtitle: '本地按北京时间自然月计数，失败尝试也计入；达到预算后暂停请求。'}));
    const tencentQuota = new Adw.ActionRow({title: '腾讯天气个人开发者免费配额',
        subtitle: '每日 6,000 次，并发上限 5；同一账号下的 Key 共享配额。实际可用额度以腾讯控制台为准。'});
    tencentQuota.add_suffix(new Gtk.LinkButton({label: '官方说明',
        uri: 'https://lbs.qq.com/dev/console/quotaImprove', valign: Gtk.Align.CENTER}));
    refreshGroup.add(tencentQuota);
    const about = new Adw.PreferencesGroup({title: '数据与隐私',
        description: '天气及地址搜索仅请求高德或腾讯的 HTTPS 接口，各自使用自己的 Key。地址搜索优先使用可读取的高德 Key，否则使用腾讯 Key；不会同时向两家发送地址。地址查询不计入本地天气请求预算。缓存与计数存放在本机用户数据目录；禁用扩展不删除缓存或密钥。实况与预报发布时间均按北京时间展示。'});
    page.add(about);
    about.add(new Adw.ActionRow({title: '日历天气',
        subtitle: '启用期间替换 GNOME 日历天气区域，禁用后恢复；不改变 GNOME 天气应用的数据源。'}));
    window.connect('close-request', () => {
        closeLocation();
        for (const close of closeKeys) close();
        for (const id of ids) settings.disconnect(id);
        return false;
    });
}

function addCredentialPreferences(window, page, settings, credentials, provider) {
    const {lookupKey, storeKey, clearKey} = credentials;
    const cancellable = new Gio.Cancellable();
    const keyGroup = new Adw.PreferencesGroup({title: provider === AMAP ? '高德 Web 服务 Key' : '腾讯位置服务 WebService Key',
        description: '默认使用登录密钥环。若使用自动登录、指纹登录等方式导致密钥环不解锁，可单独为这个 Key 启用免解锁。只支持无需额外数字签名的 Web 服务 Key。'});
    page.add(keyGroup);
    const entry = new Adw.PasswordEntryRow({title: provider === AMAP ? '输入或替换 Key' : '输入或替换腾讯 Key'});
    keyGroup.add(entry);
    const status = new Adw.ActionRow({title: provider === AMAP ? '密钥环状态' : '腾讯 Key 状态', subtitle: '正在检查…'});
    const save = new Gtk.Button({label: provider === AMAP ? '保存' : '保存腾讯 Key', valign: Gtk.Align.CENTER});
    const remove = new Gtk.Button({label: '删除', valign: Gtk.Align.CENTER});
    const recheck = new Gtk.Button({label: '重新检查', valign: Gtk.Align.CENTER});
    status.add_suffix(recheck);
    status.add_suffix(remove);
    status.add_suffix(save);
    keyGroup.add(status);
    const automatic = new Adw.ActionRow({title: '开机免解锁',
        subtitle: '使用本机 systemd 用户凭据加密，不修改系统密钥环。登录本账户的进程可读取，适用于接受此取舍的自动登录用户。'});
    const switchMode = new Gtk.Button({label: '启用免解锁', valign: Gtk.Align.CENTER});
    automatic.add_suffix(switchMode);
    if (credentials.enableAutomaticKey) keyGroup.add(automatic);
    const buttons = [save, remove, recheck, switchMode];
    const bump = () => settings.set_int('credential-revision', (settings.get_int('credential-revision') + 1) % 2_000_000_000);
    let statusRevision = 0;
    let actionPending = false;
    let keyringLocked = false;
    const toast = title => window.add_toast(new Adw.Toast({title}));
    const updateStatus = async () => {
        if (actionPending) return;
        const revision = ++statusRevision;
        const automaticKey = credentials.hasAutomaticKey?.(provider);
        switchMode.label = automaticKey ? '改用密钥环' : '启用免解锁';
        try {
            const key = await lookupKey(cancellable, {}, provider);
            if (!cancellable.is_cancelled() && revision === statusRevision) {
                keyringLocked = false;
                recheck.label = '重新检查';
                status.subtitle = key ? (automaticKey ? '已保存 Key（已启用免解锁）' :
                    '已保存 Key（持久密钥环）；刷新时读取') : '尚未配置 Key';
            }
        } catch (error) {
            if (!cancellable.is_cancelled() && revision === statusRevision) {
                keyringLocked = error.code === 'CREDENTIAL_LOCKED';
                recheck.label = keyringLocked ? '解锁密钥环' : '重新检查';
                status.subtitle = error.safeMessage ?? '暂时无法读取 Key，请重新检查';
            }
        }
    };
    async function runAction(action) {
        if (actionPending) return;
        statusRevision++;
        actionPending = true;
        for (const button of buttons) button.sensitive = false;
        try { await action(); }
        catch (error) {
            if (!cancellable.is_cancelled()) toast(error.safeMessage ?? '操作失败，请检查 Key 和凭据设置');
        } finally {
            actionPending = false;
            if (!cancellable.is_cancelled()) {
                for (const button of buttons) button.sensitive = true;
                void updateStatus();
            }
        }
    }
    recheck.connect('clicked', () => {
        if (!keyringLocked) { void updateStatus(); return; }
        void runAction(async () => {
            const key = await lookupKey(cancellable, {unlock: true}, provider);
            if (key && !cancellable.is_cancelled()) bump();
        });
    });
    window.connect('notify::is-active', () => { if (window.is_active) void updateStatus(); });
    save.connect('clicked', () => {
        const value = entry.text.trim();
        if (!Credentials.isValidKey(value, provider)) { toast(`请输入有效的${providerName(provider)} Web 服务 Key`); return; }
        void runAction(async () => {
            if (!await storeKey(value, cancellable, provider)) throw new Error('save failed');
            if (cancellable.is_cancelled()) return;
            entry.text = '';
            bump();
            toast('Key 已保存并校验');
        });
    });
    remove.connect('clicked', () => void runAction(async () => {
        await clearKey(cancellable, provider);
        if (cancellable.is_cancelled()) return;
        entry.text = '';
        bump();
    }));
    switchMode.connect('clicked', () => void runAction(async () => {
        const current = credentials.hasAutomaticKey(provider);
        const input = entry.text.trim();
        if (input && !Credentials.isValidKey(input, provider)) { toast(`请输入有效的${providerName(provider)} Web 服务 Key`); return; }
        if (current) await credentials.useKeyring(input, cancellable, provider);
        else await credentials.enableAutomaticKey(input, cancellable, provider);
        if (cancellable.is_cancelled()) return;
        entry.text = '';
        bump();
        toast(current ? '已改用登录密钥环' : '已启用免解锁');
    }));
    void updateStatus();

    return () => { cancellable.cancel(); entry.text = ''; };
}
