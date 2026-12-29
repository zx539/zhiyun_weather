export function tencentError(code, message) {
    const rateLimited = code === 120 || code === '120' ||
        (typeof message === 'string' && /请求间隔(?:时间)?(?:太|过)短/.test(message));
    const status = /^\d{3}$/.test(String(code)) ? `（${code}）` : '';
    const reason = status ? {
        110: '请求来源未授权', 111: '签名校验失败', 112: 'IP 未授权', 113: '功能未开通或未授权',
        121: '今日调用额度已用完', 190: 'Key 无效',
        199: 'Key 未开启 WebService API', 311: 'Key 格式错误',
    }[code] : null;
    const detail = rateLimited ? '请求速率超限' : reason ?? '请检查腾讯位置服务控制台或稍后重试';
    const error = new Error(`腾讯接口错误${status}：${detail}`);
    error.safeMessage = error.message;
    error.rateLimited = rateLimited;
    return error;
}

export function tencentWeatherRow(body, kind, adcode) {
    if (body?.status !== 0 && body?.status !== '0') throw tencentError(body?.status, body?.message);
    const rows = kind === 'live' ? body.result?.realtime : body.result?.forecast;
    const row = Array.isArray(rows) ? rows.find(item => String(item?.adcode) === adcode) : null;
    if (!row) return null;
    const time = row.update_time;
    const reporttime = typeof time === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(time) ? `${time}:00` : time;
    const base = {adcode, city: (typeof row.district === 'string' && row.district.trim()) || row.city || row.province, province: row.province, reporttime};
    if (kind === 'live') {
        const info = row.infos;
        return {...base, weather: info?.weather, temperature: info?.temperature, humidity: info?.humidity,
            winddirection: info?.wind_direction, windpower: info?.wind_power ?? info?.wind_power_v2};
    }
    const casts = (Array.isArray(row.infos) ? row.infos : []).slice(0, 4).map(day => ({
        date: day?.date,
        dayweather: day?.day?.weather, nightweather: day?.night?.weather,
        daytemp: day?.day?.temperature, nighttemp: day?.night?.temperature,
        daywind: day?.day?.wind_direction, nightwind: day?.night?.wind_direction,
        daypower: day?.day?.wind_power, nightpower: day?.night?.wind_power,
    }));
    return {...base, casts};
}

export function parseTencentLocations(body) {
    if (body?.status === 347 || body?.status === '347') return [];
    if (body?.status !== 0 && body?.status !== '0') throw tencentError(body?.status);
    const result = body.result;
    const adcode = String(result?.ad_info?.adcode ?? '');
    if (!/^\d{6}$/.test(adcode)) return [];
    const components = result.address_components;
    const parts = [components?.province, components?.city, components?.district, result.title]
        .filter(part => typeof part === 'string' && part.trim()).map(part => part.trim());
    const address = [...new Set(parts)].join(' ').slice(0, 180);
    return address ? [{address, adcode}] : [];
}
