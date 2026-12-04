import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Keyring from './secret.js';
import {AMAP, TENCENT, providerName} from './providers.mjs';

export function isValidKey(key, provider = AMAP) {
    const pattern = provider === TENCENT ? /^[a-zA-Z0-9]{5}(?:-[a-zA-Z0-9]{5}){5}$/ : /^[a-zA-Z0-9]{16,128}$/;
    return typeof key === 'string' && pattern.test(key);
}
const decoder = new TextDecoder();
const encoder = new TextEncoder();

function encryptedFile(provider) {
    const directory = GLib.build_filenamev([GLib.get_user_config_dir(), 'rational-weather']);
    return Gio.File.new_for_path(GLib.build_filenamev([directory, `${provider}-key.cred`]));
}

function encryptionError() {
    return new Keyring.CredentialError('CREDENTIAL_AUTO_FAILED',
        '无法使用免解锁 Key，请检查本机 systemd 用户凭据功能，或改用登录密钥环');
}

export function hasAutomaticKey(provider = AMAP) { return encryptedFile(provider).query_exists(null); }

async function transform(operation, input, cancellable, provider) {
    let process;
    let cancelId;
    try {
        if (cancellable?.is_cancelled()) throw encryptionError();
        process = Gio.Subprocess.new(['/usr/bin/systemd-creds', '--user', '--no-ask-password',
            `--name=zhiyun-${provider}`, operation, '-', '-'], Gio.SubprocessFlags.STDIN_PIPE |
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        cancelId = cancellable?.connect(() => process.force_exit());
        // Neither the Key nor the credential travels via argv, env, or logs.
        return await new Promise((resolve, reject) => {
            process.communicate_utf8_async(input, cancellable, (child, result) => {
                try {
                    const [, stdout] = child.communicate_utf8_finish(result);
                    if (child.get_successful() && stdout) resolve(stdout);
                    else reject(encryptionError());
                } catch { reject(encryptionError()); }
            });
        });
    } catch { throw encryptionError(); }
    finally { if (cancelId) cancellable.disconnect(cancelId); }
}

async function decrypt(ciphertext, cancellable, provider) {
    const key = await transform('decrypt', ciphertext, cancellable, provider);
    if (!isValidKey(key, provider)) throw encryptionError();
    return key;
}

export async function lookupKey(cancellable = null, options = {}, provider = AMAP) {
    let contents;
    try { [, contents] = encryptedFile(provider).load_contents(cancellable); }
    catch (error) {
        if (error.matches?.(Gio.io_error_quark(), Gio.IOErrorEnum.NOT_FOUND))
            return Keyring.lookupKey(cancellable, options, provider);
        throw encryptionError();
    }
    if (contents.length > 16_384) throw encryptionError();
    return decrypt(decoder.decode(contents), cancellable, provider);
}

async function storeAutomaticKey(key, cancellable, provider) {
    if (!isValidKey(key, provider))
        throw new Keyring.CredentialError('CREDENTIAL_INVALID', `请输入有效的${providerName(provider)} Web 服务 Key`);
    const ciphertext = await transform('encrypt', key, cancellable, provider);
    if (await decrypt(ciphertext, cancellable, provider) !== key) throw encryptionError();
    const file = encryptedFile(provider);
    try {
        if (GLib.mkdir_with_parents(file.get_parent().get_path(), 0o700) !== 0) throw encryptionError();
        file.replace_contents(encoder.encode(ciphertext), null, false,
            Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, cancellable);
    } catch { throw encryptionError(); }
    return true;
}

export async function enableAutomaticKey(input, cancellable = null, provider = AMAP) {
    const key = input || await Keyring.lookupKey(cancellable, {unlock: true}, provider);
    return storeAutomaticKey(key ?? '', cancellable, provider);
}

export function storeKey(key, cancellable = null, provider = AMAP) {
    return hasAutomaticKey(provider) ? storeAutomaticKey(key, cancellable, provider) : Keyring.storeKey(key, cancellable, provider);
}

export async function useKeyring(input, cancellable = null, provider = AMAP) {
    const key = input || await lookupKey(cancellable, {}, provider);
    if (!isValidKey(key, provider)) throw encryptionError();
    await Keyring.storeKey(key, cancellable, provider);
    removeAutomaticKey(cancellable, provider);
    return true;
}

function removeAutomaticKey(cancellable, provider) {
    try { encryptedFile(provider).delete(cancellable); }
    catch (error) {
        if (!error.matches?.(Gio.io_error_quark(), Gio.IOErrorEnum.NOT_FOUND)) throw encryptionError();
    }
}

export async function clearKey(cancellable = null, provider = AMAP) {
    // An earlier copy may remain in the login keyring. Don't let it silently
    // become active again after deleting the encrypted credential.
    if (hasAutomaticKey(provider)) {
        try { await Keyring.lookupKey(cancellable, {unlock: true}, provider); }
        catch (error) { if (error.code !== 'CREDENTIAL_SESSION') throw error; }
    }
    await Keyring.clearKey(cancellable, provider);
    removeAutomaticKey(cancellable, provider);
    return true;
}
