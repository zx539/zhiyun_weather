// Used only by check-keyring.sh inside an isolated D-Bus/XDG environment.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import * as Credentials from '../lib/credentials.js';
import {lookupKey, storeKey} from '../lib/secret.js';
import {TENCENT} from '../lib/providers.mjs';

const directory = GLib.getenv('XDG_DATA_HOME');
if (!directory?.startsWith('/tmp/zhiyun-keyring-') || GLib.getenv('GIO_USE_VFS') !== 'local')
    throw new Error('Run this test through scripts/check-keyring.sh');
const DUMMY = 'DummyWeatherKeyUsedOnlyInTests';
const TENCENT_DUMMY = 'AAAAA-BBBBB-CCCCC-DDDDD-EEEEE-FFFFF';
function check(condition, message) { if (!condition) throw new Error(message); }
switch (ARGV[0]) {
case 'store':
    await storeKey(DUMMY);
    await storeKey(TENCENT_DUMMY, null, TENCENT);
    check(await lookupKey(null, {}, TENCENT) === TENCENT_DUMMY, 'Tencent overwrote the Amap Key');
    check(await lookupKey() === DUMMY, 'saved key cannot be read');
    print('PASS real keyring: save and read back');
    break;
case 'enable-automatic': {
    check(await Credentials.enableAutomaticKey(''), 'could not copy saved Key to systemd credentials');
    check(await Credentials.enableAutomaticKey('', null, TENCENT), 'Tencent migration failed');
    const file = Gio.File.new_for_path(`${GLib.get_user_config_dir()}/rational-weather/amap-key.cred`);
    const [, data] = file.load_contents(null);
    check(!new TextDecoder().decode(data).includes(DUMMY), 'Key was saved in plaintext');
    const mode = file.query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null).get_attribute_uint32('unix::mode');
    check((mode & 0o777) === 0o600, 'ciphertext permissions are not private');
    print('PASS systemd credential: migrated and verified existing key without writing it in plaintext');
    break;
}
case 'locked': {
    let code;
    try { await lookupKey(); } catch (error) { code = error.code; }
    check(code === 'CREDENTIAL_LOCKED', 'locked login was treated as a missing API Key');
    print('PASS real keyring: restart without unlocking reports locked');
    check(await Credentials.lookupKey() === DUMMY, 'encrypted credential is unavailable while the login keyring is locked');
    check(await Credentials.lookupKey(null, {}, TENCENT) === TENCENT_DUMMY, 'Tencent Key cannot be decrypted independently');
    print('PASS systemd credential: new process reads both keys while the login keyring remains locked');
    break;
}
case 'restored':
    check(await lookupKey() === DUMMY, 'API Key disappeared after keyring restart');
    await Credentials.useKeyring('');
    check(!Credentials.hasAutomaticKey() && await Credentials.lookupKey() === DUMMY, 'return to login keyring failed');
    await Credentials.enableAutomaticKey('');
    await Credentials.clearKey();
    check(!Credentials.hasAutomaticKey(), 'deletion left the encrypted key on disk');
    check(await lookupKey() === null, 'explicit deletion did not remove key');
    check(await Credentials.lookupKey(null, {}, TENCENT) === TENCENT_DUMMY, 'Amap deletion removed the Tencent Key');
    await Credentials.clearKey(null, TENCENT);
    check(await Credentials.lookupKey(null, {}, TENCENT) === null, 'Tencent deletion did not remove key');
    print('PASS real keyring: original key survives restart and unlock; explicit deletion works');
    break;
default:
    throw new Error('Unknown test phase');
}
