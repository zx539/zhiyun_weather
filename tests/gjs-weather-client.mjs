import {WeatherClient} from '../lib/weather-client.js';
import {AMAP, TENCENT} from '../lib/providers.mjs';

function check(condition, message) { if (!condition) throw new Error(message); }
const calls = [];
const client = new WeatherClient({async get(url, params) {
    calls.push({url, ...params});
    return {status: 0, result: {title: '北京市东城区', ad_info: {adcode: '110101'}}};
}});
for (const provider of [AMAP, TENCENT]) {
    for (const kind of ['live', 'forecast']) await client.weather(kind, '110101', `dummy-${provider}`, null, provider);
}
check(calls.slice(0, 2).every(call => call.url === 'https://restapi.amap.com/v3/weather/weatherInfo' &&
    call.key === 'dummy-amap' && call.city === '110101'), 'Amap endpoint or Key incorrect');
check(calls[0].extensions === 'base' && calls[1].extensions === 'all', 'Amap request types incorrect');
check(calls.slice(2, 4).every(call => call.url === 'https://apis.map.qq.com/ws/weather/v1/' &&
    call.key === 'dummy-tencent' && call.adcode === '110101'), 'Tencent endpoint or Key incorrect');
check(calls[2].type === 'now' && calls[3].type === 'future', 'Tencent request types incorrect');
const results = await client.search('北京市东城区', 'dummy-tencent', null, TENCENT);
check(calls[4].url === 'https://apis.map.qq.com/ws/geocoder/v1/' && calls[4].address === '北京市东城区' &&
    results[0]?.adcode === '110101', 'Tencent address routing incorrect');
print('GJS weather client passed: provider endpoints, separate credentials and request types (no network).');
