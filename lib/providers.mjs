export const AMAP = 'amap';
export const TENCENT = 'tencent';

export function providerName(provider) {
    return provider === TENCENT ? '腾讯天气' : '高德天气';
}
