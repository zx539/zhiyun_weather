export function parseLocations(response) {
    if (response?.status !== '1' && response?.infocode !== '10000') {
        // Don't show the raw payload, request URL, Key, or submitted address.
        const code = response?.infocode;
        const error = new Error('地址查询失败');
        error.safeMessage = /^\d{5}$/.test(code ?? '') ?
            `地址查询失败（高德 ${code}），请检查 Key 或搜索服务额度` : '地址查询失败，请稍后重试';
        throw error;
    }
    const results = [];
    const seen = new Set();
    for (const item of Array.isArray(response.geocodes) ? response.geocodes : []) {
        if (typeof item?.adcode !== 'string' || !/^\d{6}$/.test(item.adcode) || seen.has(item.adcode)) continue;
        const address = typeof item.formatted_address === 'string' ? item.formatted_address.trim().slice(0, 180) : '';
        if (!address) continue;
        seen.add(item.adcode);
        results.push({address, adcode: item.adcode});
        if (results.length === 10) break;
    }
    return results;
}
