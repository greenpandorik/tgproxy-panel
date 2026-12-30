import { readFileSync } from 'node:fs';
import { crc32, inflateSync } from 'node:zlib';

const names = [
  'acorn',
  'atlasdocs',
  'cloudmetrics',
  'corporate',
  'dailybrief',
  'frame',
  'kansocoffee',
  'lumanotes',
  'maison',
  'nomad',
  'northstar',
  'orbitcdn',
  'personal',
  'pixelforge',
  'status',
];

for (const name of names) {
  const png = readFileSync(new URL(`../public/websites/${name}.png`, import.meta.url));
  const fail = () => {
    throw new Error(`Invalid cover: ${name}.png`);
  };
  if (png.toString('hex', 0, 8) !== '89504e470d0a1a0a' || png.toString('ascii', 12, 16) !== 'IHDR') fail();
  const data = [];
  let end = false;
  for (let offset = 8; offset < png.length;) {
    const size = png.readUInt32BE(offset);
    const type = png.toString('ascii', offset + 4, offset + 8);
    const next = offset + size + 12;
    if (end || next > png.length || png.readUInt32BE(next - 4) !== crc32(png.subarray(offset + 4, next - 4))) fail();
    if (type === 'IDAT') data.push(png.subarray(offset + 8, next - 4));
    end = type === 'IEND';
    offset = next;
  }
  if (!end || !png.readUInt32BE(16) || !png.readUInt32BE(20) || !inflateSync(Buffer.concat(data)).length) fail();
}
console.log(`Checked ${names.length} website covers`);
