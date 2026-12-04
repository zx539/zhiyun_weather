import test from 'node:test';
import assert from 'node:assert/strict';
import {parseLocations} from '../lib/locations.mjs';

test('address search preserves distinct, validated administrative codes without guessing a result', () => {
    assert.deepEqual(parseLocations({status: '1', infocode: '10000', geocodes: [
        {formatted_address: ' 北京市朝阳区 ', adcode: '110105'},
        {formatted_address: ' 北京市朝阳区街道 ', adcode: '110105'},
        {formatted_address: '吉林省长春市朝阳区', adcode: '220104'},
        {formatted_address: 'missing', adcode: []},
        {formatted_address: [], adcode: '110101'},
        null,
    ]}), [
        {address: '北京市朝阳区', adcode: '110105'},
        {address: '吉林省长春市朝阳区', adcode: '220104'},
    ]);
    assert.deepEqual(parseLocations({status: '1', geocodes: []}), []);
});

test('address search reports sanitized API failures', () => {
    assert.throws(() => parseLocations({status: '0', infocode: '10001', info: 'private-address'}),
        error => error.safeMessage.includes('10001') && !error.safeMessage.includes('private-address'));
    assert.throws(() => parseLocations(null), /地址查询失败/);
});

test('Tencent address resolution uses the returned district code and address components', async () => {
    const {parseTencentLocations} = await import('../lib/tencent.mjs');
    assert.deepEqual(parseTencentLocations({status: 0, result: {title: '测试路',
        ad_info: {adcode: '110108'}, address_components: {province: '北京市', city: '北京市', district: '海淀区'},
    }}), [{address: '北京市 海淀区 测试路', adcode: '110108'}]);
    assert.deepEqual(parseTencentLocations({status: 347}), []);
    assert.deepEqual(parseTencentLocations({status: 0, result: {ad_info: {adcode: ''}}}), []);
});
