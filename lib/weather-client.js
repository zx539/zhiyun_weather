import {JsonClient} from './http.js';
import {TENCENT} from './providers.mjs';
import {parseLocations} from './locations.mjs';
import {parseTencentLocations} from './tencent.mjs';

const AMAP_HOST = 'https://restapi.amap.com/v3';
const TENCENT_HOST = 'https://apis.map.qq.com/ws';

export class WeatherClient {
    constructor(http = new JsonClient()) {
        this.http = http;
    }

    weather(kind, city, key, cancellable, provider) {
        if (provider === TENCENT) {
            return this.http.get(`${TENCENT_HOST}/weather/v1/`,
                {key, adcode: city, type: kind === 'live' ? 'now' : 'future'}, cancellable);
        }
        return this.http.get(`${AMAP_HOST}/weather/weatherInfo`,
            {key, city, extensions: kind === 'live' ? 'base' : 'all', output: 'JSON'}, cancellable);
    }

    async search(address, key, cancellable, provider) {
        if (provider === TENCENT) {
            return parseTencentLocations(await this.http.get(`${TENCENT_HOST}/geocoder/v1/`,
                {key, address, policy: 1}, cancellable));
        }
        return parseLocations(await this.http.get(`${AMAP_HOST}/geocode/geo`,
            {key, address, output: 'JSON'}, cancellable));
    }

    destroy() { this.http.destroy(); }
}
