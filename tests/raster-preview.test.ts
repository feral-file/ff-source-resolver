import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  rasterDisplayPreviewUrl,
  rasterThumbnailUrl,
  type RasterPreviewMedia,
} from '../src';
import { rasterPlaybackUrl } from '../src/sites/raster/preview';

const HASH = 'c088dc9a5e';
const BASE = `https://bits.raster.art/c088/${HASH}/`;

describe('rasterThumbnailUrl', () => {
  const cases: Array<[string, RasterPreviewMedia, string | null]> = [
    ['an image', { previewType: 'image/1' }, '700.avif'],
    ['a newer minor', { previewType: 'image/2.1' }, '700.avif'],
    ['a gif/2', { previewType: 'gif/2' }, '700.avif'],
    ['a listed variant', { previewType: 'gif/4+gif' }, '700.avif'],
    ['mixed case and spaces', { previewType: ' Video/3 ' }, '700.avif'],
    ['an svg', { previewType: 'svg/1', contentType: 'SVG' }, 'original'],
    ['an svg/1 whose content type was not read', { previewType: 'svg/1' }, 'original'],
    ['an svg/1 of another kind', { previewType: 'svg/1', contentType: 'image' }, null],
    ['an svg/1 of no stated kind', { previewType: 'svg/1', contentType: null }, null],
    ['noop/1', { previewType: 'noop/1' }, null],
    ['an unlisted major', { previewType: 'gif/6' }, null],
    ['an unlisted family', { previewType: 'hologram/1' }, null],
    ['a listed profile without its variant', { previewType: 'gif/4' }, null],
    ['an unknown variant', { previewType: 'gif/2+x' }, null],
    ['a malformed type', { previewType: 'image/x' }, null],
    ['no type', { previewType: null }, null],
  ];
  for (const [name, media, file] of cases) {
    test(name, () => {
      assert.equal(
        rasterThumbnailUrl({ previewHash: HASH, ...media }),
        file === null ? null : `${BASE}${file}`
      );
    });
  }

  test('returns null without a usable preview hash', () => {
    for (const previewHash of [undefined, null, '', 'abc', 'not-a-hash']) {
      assert.equal(rasterThumbnailUrl({ previewHash, previewType: 'image/2' }), null);
    }
  });
});

describe('rasterDisplayPreviewUrl', () => {
  const cases: Array<[string, RasterPreviewMedia, string | null]> = [
    [
      'image/2.1 square 2400x2400 picks 2400.avif',
      { previewType: 'image/2.1', dimensions: { width: 2400, height: 2400 } },
      '2400.avif',
    ],
    [
      'image/2.1 portrait 1350x2400 uses max dimension (2400.avif)',
      { previewType: 'image/2.1', dimensions: { width: 1350, height: 2400 } },
      '2400.avif',
    ],
    [
      'image/2 landscape 3000x2000 steps up to 3600.avif',
      { previewType: 'image/2', dimensions: { width: 3000, height: 2000 } },
      '3600.avif',
    ],
    [
      'image/2 large 4000x2250 steps up to 7200.avif',
      { previewType: 'image/2', dimensions: { width: 4000, height: 2250 } },
      '7200.avif',
    ],
    [
      'image/2 huge 9000x9000 caps at 7200.avif',
      { previewType: 'image/2', dimensions: { width: 9000, height: 9000 } },
      '7200.avif',
    ],
    [
      'image/2 small 200x200 picks 350.avif',
      { previewType: 'image/2', dimensions: { width: 200, height: 200 } },
      '350.avif',
    ],
    ['image/2 without dimensions defaults to 3600.avif', { previewType: 'image/2' }, '3600.avif'],
    [
      'image/2 with zero/negative dimensions falls back to 3600.avif',
      { previewType: 'image/2', dimensions: { width: 0, height: -10 } },
      '3600.avif',
    ],
    [
      'image/1 caps at 1500.avif for large works',
      { previewType: 'image/1', dimensions: { width: 2400, height: 2400 } },
      '1500.avif',
    ],
    [
      'image/1 picks 700.avif for 600x600 works',
      { previewType: 'image/1', dimensions: { width: 600, height: 600 } },
      '700.avif',
    ],
    ['image/1 without dimensions defaults to 1500.avif', { previewType: 'image/1' }, '1500.avif'],
    [
      'image-pixelart/1.1 floors tiny sprites at 2400.avif',
      { previewType: 'image-pixelart/1.1', dimensions: { width: 64, height: 64 } },
      '2400.avif',
    ],
    [
      'image-pixelart/1 scales above 2400 when dimensions exceed it',
      { previewType: 'image-pixelart/1', dimensions: { width: 3000, height: 3000 } },
      '3600.avif',
    ],
    [
      'image-pixelart/1 without dimensions defaults to 3600.avif',
      { previewType: 'image-pixelart/1' },
      '3600.avif',
    ],
    ['gif/1 picks 1500-anim.avif', { previewType: 'gif/1' }, '1500-anim.avif'],
    ['gif/2 picks 1500-anim.avif', { previewType: 'gif/2' }, '1500-anim.avif'],
    ['gif/3 picks 1500-anim.avif', { previewType: 'gif/3' }, '1500-anim.avif'],
    ['gif/5 picks 1500-anim.avif', { previewType: 'gif/5' }, '1500-anim.avif'],
    ['gif/4+gif with gif contentType picks original', { previewType: 'gif/4+gif', contentType: 'GIF' }, 'original'],
    ['gif/4+gif without contentType picks original', { previewType: 'gif/4+gif' }, 'original'],
    [
      'gif/4+gif with non-gif contentType falls back to 1500-anim.gif',
      { previewType: 'gif/4+gif', contentType: 'webapp' },
      '1500-anim.gif',
    ],
    [
      'gif/4+gif with null contentType falls back to 1500-anim.gif',
      { previewType: 'gif/4+gif', contentType: null },
      '1500-anim.gif',
    ],
    ['video/1 picks 1500.avif', { previewType: 'video/1' }, '1500.avif'],
    ['video/2.1 picks 1500.avif', { previewType: 'video/2.1' }, '1500.avif'],
    ['video/3 picks 1500.avif', { previewType: ' Video/3 ' }, '1500.avif'],
    ['svg/1 with svg contentType picks original', { previewType: 'svg/1', contentType: 'SVG' }, 'original'],
    ['svg/1 without contentType picks original', { previewType: 'svg/1' }, 'original'],
    ['svg/1 of another kind returns null', { previewType: 'svg/1', contentType: 'webapp' }, null],
    ['svg/1 of null contentType returns null', { previewType: 'svg/1', contentType: null }, null],
    ['noop/1 returns null', { previewType: 'noop/1' }, null],
    ['unlisted major returns null', { previewType: 'image/3' }, null],
    ['unlisted family returns null', { previewType: 'hologram/1' }, null],
    ['missing variant returns null', { previewType: 'gif/4' }, null],
    ['no previewType returns null', { previewType: null }, null],
  ];

  for (const [name, media, file] of cases) {
    test(name, () => {
      assert.equal(
        rasterDisplayPreviewUrl({ previewHash: HASH, ...media }),
        file === null ? null : `${BASE}${file}`
      );
    });
  }

  test('returns null without a usable preview hash', () => {
    for (const previewHash of [undefined, null, '', 'abc', 'not-a-hash']) {
      assert.equal(
        rasterDisplayPreviewUrl({
          previewHash,
          previewType: 'image/2.1',
          dimensions: { width: 2400, height: 2400 },
        }),
        null
      );
    }
  });
});

describe('rasterPlaybackUrl', () => {
  const cases: Array<[string, RasterPreviewMedia, string | null]> = [
    ['animates a gif/2', { previewType: 'gif/2' }, '700-anim.avif'],
    ['takes an unlisted major', { previewType: 'gif/6' }, '700.avif'],
    ['takes a listed family without its variant', { previewType: 'gif/4' }, '700.avif'],
    ['takes an svg/1 of another kind', { previewType: 'svg/1', contentType: 'image' }, 'original'],
    ['takes an unlisted svg', { previewType: 'svg/2', contentType: null }, 'original'],
    ['has nothing for noop/1', { previewType: 'noop/1' }, null],
    ['has nothing for an unknown family', { previewType: 'hologram/1' }, null],
    ['has nothing without a type', { previewType: null }, null],
  ];
  for (const [name, media, file] of cases) {
    test(name, () => {
      assert.equal(
        rasterPlaybackUrl({ previewHash: HASH, ...media }),
        file === null ? null : `${BASE}${file}`
      );
    });
  }
});
