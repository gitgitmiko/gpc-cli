'use strict';
// node gcp.test.js: Firestore value decoding and e-mail masking
const assert = require('assert');
const { val, mask } = require('./gcp');
assert.deepStrictEqual(val({ mapValue: { fields: {
  n: { integerValue: '42' }, s: { stringValue: 'x' }, b: { booleanValue: false }, z: { nullValue: null },
  a: { arrayValue: { values: [{ doubleValue: 1.5 }, { timestampValue: '2026-01-01T00:00:00Z' }] } }, e: { arrayValue: {} },
} } }), { n: 42, s: 'x', b: false, z: null, a: [1.5, '2026-01-01T00:00:00Z'], e: [] });
assert.strictEqual(mask('someone@gmail.com'), 'so***@gmail.com');
assert.strictEqual(mask(undefined), '');
console.log('gcp tests ok');
