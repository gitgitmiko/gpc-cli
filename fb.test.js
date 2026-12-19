'use strict';
// node fb.test.js: caption format checks
const assert = require('assert');
const { fbCaption } = require('./fb');
const desc = `Palang perlintasan otomatis tidak menunggu kereta terlihat. Rel sebelum perlintasan dibagi menjadi blok dan dialiri arus listrik kecil. Pukul 23.47 relai jatuh.

Video ini adalah ilustrasi animasi.

Sumber:
- https://en.wikipedia.org/wiki/Track_circuit
- https://news.detik.com/berita/d-1
- https://m.antaranews.com/amp/berita/1
- https://www.kemenhub.go.id/x

Animasi dan narasi dibuat dengan bantuan AI; fakta dicek dari sumber di atas.

#AndaiKereta #Shorts`;
const c = fbCaption('Kereta Belum Kelihatan, Palang Sudah Turun. Siapa yang Tekan? 🚧 #shorts', desc);
const parts = c.split('\n\n');
assert.strictEqual(parts[0], 'Kereta Belum Kelihatan, Palang Sudah Turun. Siapa yang Tekan? 🚧');
assert.ok(!/#shorts/i.test(c), 'no #shorts');
assert.ok(!/https?:/.test(c), 'no links');
assert.ok(parts[1].startsWith('Palang perlintasan otomatis') && parts[1].length <= 220, 'answer is the first sentence(s), max 220');
assert.ok(c.includes('fakta dicek dari wikipedia.org, detik.com, antaranews.com.'), 'source sites, max 3: ' + c);
assert.ok(c.includes('bantuan AI'), 'AI disclosure kept');
assert.ok(c.endsWith('#kereta #keretaapi #faktakereta #andaikereta'));
assert.ok(fbCaption('Judul', '').startsWith('Judul'), 'no description still works');
console.log('fb caption: ok');
