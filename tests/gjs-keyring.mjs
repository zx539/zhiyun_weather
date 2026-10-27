// Used only by check-keyring.sh inside an isolated D-Bus/XDG environment.
import GLib from 'gi://GLib';
import {lookupKey, storeKey, clearKey} from '../lib/secret.js';

const directory = GLib.getenv('XDG_DATA_HOME');
if (!directory?.startsWith('/tmp/zhiyun-keyring-') || GLib.getenv('GIO_USE_VFS') !== 'local')
    throw new Error('Run this test through scripts/check-keyring.sh');
const DUMMY = 'dummy-weather-key-used-only-in-tests';
function check(condition, message) { if (!condition) throw new Error(message); }
switch (ARGV[0]) {
case 'store':
    await storeKey(DUMMY);
    check(await lookupKey() === DUMMY, 'saved key cannot be read');
    print('PASS real keyring: save and read back');
    break;
case 'locked': {
    let code;
    try { await lookupKey(); } catch (error) { code = error.code; }
    check(code === 'CREDENTIAL_LOCKED', 'locked login was treated as a missing API Key');
    print('PASS real keyring: restart without unlocking reports locked');
    break;
}
case 'restored':
    check(await lookupKey() === DUMMY, 'API Key disappeared after keyring restart');
    await clearKey();
    check(await lookupKey() === null, 'explicit deletion did not remove key');
    print('PASS real keyring: original key survives restart and unlock; explicit deletion works');
    break;
default:
    throw new Error('Unknown test phase');
}
