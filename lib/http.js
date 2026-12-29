import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

const decoder = new TextDecoder();

function safeError(message) {
    const error = new Error(message);
    error.safeMessage = message;
    return error;
}

export class JsonClient {
    constructor() {
        this.session = new Soup.Session({timeout: 20, user_agent: 'ZhiyunWeather'});
    }

    async get(url, parameters, cancellable) {
        const query = Object.entries(parameters)
            .map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('&');
        const message = Soup.Message.new('GET', `${url}?${query}`);
        // A redirect must never forward a credential-bearing URL.
        message.set_flags(Soup.MessageFlags.NO_REDIRECT);
        const bytes = await new Promise((resolve, reject) => {
            this.session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable, (session, result) => {
                try { resolve(session.send_and_read_finish(result)); } catch { reject(safeError('网络请求失败或超时')); }
            });
        });
        if (message.status_code !== 200) {
            const error = safeError(`接口 HTTP 错误（${message.status_code}）`);
            error.httpStatus = message.status_code;
            throw error;
        }
        if (bytes.get_size() > 1_000_000) throw safeError('接口响应过大');
        try { return JSON.parse(decoder.decode(bytes.get_data())); } catch {
            throw safeError('接口返回的数据不是有效 JSON');
        }
    }

    destroy() { this.session.abort(); }
}
