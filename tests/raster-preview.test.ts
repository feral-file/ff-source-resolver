import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { rasterThumbnailUrl, type RasterPreviewMedia } from '../src';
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
