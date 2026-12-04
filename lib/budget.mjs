import {AMAP, TENCENT} from './providers.mjs';

export const DEFAULT_BUDGET = 4500;
// Personal developer weather API allowances, not local enforcement limits.
export const AMAP_MONTHLY_QUOTA = 5000;
export const TENCENT_DAILY_QUOTA = 6000;

export function chinaDate(now) {
    return new Date(now + 8 * 3_600_000).toISOString().slice(0, 10);
}

export function monthKey(now) { return chinaDate(now).slice(0, 7); }

const emptyMonth = () => ({amap: 0, tencentByDay: {}, unassigned: 0});
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const validCount = value => Number.isSafeInteger(value) && value >= 0;
const total = month => month.amap + month.unassigned + Object.values(month.tencentByDay).reduce((a, b) => a + b, 0);

export function readLedger(ledger, version) {
    const invalid = () => new Error('本地额度记录损坏，已暂停请求');
    if (!object(ledger)) throw invalid();
    const result = {};
    for (const [month, entry] of Object.entries(ledger)) {
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw invalid();
        if (version === 1) {
            if (!validCount(entry)) throw invalid();
            result[month] = {...emptyMonth(), unassigned: entry};
            continue;
        }
        if (!object(entry) || !validCount(entry.amap) || !validCount(entry.unassigned) || !object(entry.tencentByDay))
            throw invalid();
        const daysInMonth = new Date(`${month}-01T00:00:00Z`);
        daysInMonth.setUTCMonth(daysInMonth.getUTCMonth() + 1, 0);
        for (const [day, count] of Object.entries(entry.tencentByDay)) {
            if (!/^(0[1-9]|[12]\d|3[01])$/.test(day) || Number(day) > daysInMonth.getUTCDate() || !validCount(count))
                throw invalid();
        }
        if (!validCount(total(entry))) throw invalid();
        result[month] = {amap: entry.amap, tencentByDay: {...entry.tencentByDay}, unassigned: entry.unassigned};
    }
    return result;
}

export function usageSummary(ledger, now) {
    const day = chinaDate(now);
    const month = day.slice(0, 7);
    const usage = ledger[month] ?? emptyMonth();
    return {month, day, count: total(usage), amap: usage.amap,
        tencent: usage.tencentByDay[day.slice(8)] ?? 0, unassigned: usage.unassigned};
}

export function recordRequest(ledger, provider, now) {
    const day = chinaDate(now);
    const usage = ledger[day.slice(0, 7)] ??= emptyMonth();
    if (!validCount(total(usage) + 1)) throw new Error('本地额度计数已超出可记录范围');
    if (provider === AMAP) usage.amap++;
    else if (provider === TENCENT) usage.tencentByDay[day.slice(8)] = (usage.tencentByDay[day.slice(8)] ?? 0) + 1;
    else throw new Error('未知天气服务商');
}

export function budgetReached(count, budget) { return budget > 0 && count >= budget; }

const format = new Intl.NumberFormat('zh-CN');
export function quotaText(limit, used) {
    return `总额 ${format.format(limit)} · 已用 ${format.format(used)} · 预计剩余 ${format.format(Math.max(0, limit - used))} 次`;
}

export function monthlyText({month, count, unassigned}, budget) {
    const used = `已用 ${format.format(count)} 次`;
    const progress = budget === 0 ? `${used} · 不限额` :
        `预算 ${format.format(budget)} · ${used} · 剩余 ${format.format(Math.max(0, budget - count))} 次`;
    return `${month} · ${progress}${unassigned ? `\n含旧版未归属 ${format.format(unassigned)} 次` : ''}`;
}
