const RASTER_BITS_ORIGIN = 'https://bits.raster.art';

/** `family/major[.minor][+variant]`, the shape of Raster's `previewType`. */
const PREVIEW_TYPE = /^([a-z-]+)\/(\d+)(?:\.\d+)?(\+[a-z0-9-]+)?$/;

/**
 * The still taken from each preview profile Raster publishes
 * (https://docs.api.raster.art, "Working with media"), by family, major and
 * variant: a newer minor keeps the files of the older one. `noop/1` publishes
 * none, and a profile that is not listed has no known file names.
 *
 * One exception: Raster lists only `-anim` files for `gif/2`, and the still
 * `700.avif` is taken all the same, because the animations are far too heavy
 * for a thumbnail. Raster does not promise to keep that file.
 */
const THUMBNAIL_FILES: ReadonlyMap<string, string> = new Map([
  ...[
    'image/1',
    'image/2',
    'image-pixelart/1',
    'gif/1',
    'gif/2',
    'gif/3',
    'gif/4+gif',
    'gif/5',
    'video/1',
    'video/2',
    'video/3',
  ].map((profile): [string, string] => [profile, '700.avif']),
  ['svg/1', 'original'],
]);

/** The fields of a Raster token's media that name its preview. */
export interface RasterPreviewMedia {
  previewHash?: string | null | undefined;
  previewType?: string | null | undefined;
  /**
   * Raster's kind of the original media (`image`, `svg`, `video`, ...). Leave
   * it `undefined` when it was not read; `null` or another kind rules out the
   * `svg/1` file.
   */
  contentType?: string | null | undefined;
}

/**
 * rasterThumbnailUrl returns the still Raster renders for a token on
 * bits.raster.art, to use as a thumbnail.
 *
 * Returns null without a preview hash, or for a profile Raster does not
 * publish: its file names are not to be guessed. `original` does not name a
 * format, so it is taken only when `contentType` says `svg`, or was not read.
 *
 * A note for anyone verifying these URLs by hand: bits.raster.art answers 403
 * to a default curl User-Agent on paths its CDN has not cached, which reads
 * exactly like a missing rendition. Send a browser User-Agent when checking.
 */
export function rasterThumbnailUrl(media: RasterPreviewMedia): string | null {
  const hash = previewHash(media);
  if (!hash) {
    return null;
  }
  const type = media.previewType?.trim().toLowerCase() ?? '';
  const [, family, major, variant = ''] = PREVIEW_TYPE.exec(type) ?? [];
  const file = THUMBNAIL_FILES.get(`${family ?? ''}/${String(Number(major))}${variant}`);
  if (file === undefined) {
    return null;
  }
  if (
    file === 'original' &&
    media.contentType !== undefined &&
    media.contentType?.toLowerCase() !== 'svg'
  ) {
    return null;
  }
  return bitsUrl(hash, file);
}

/**
 * rasterPlaybackUrl is the rendition to play when a token has no content URL.
 * It is deliberately looser than the thumbnail rule: it takes a file by the
 * profile's family, listed by Raster or not, ignores `contentType`, and plays
 * a `gif/2` animation. A missing playable source drops the work, where a
 * missing thumbnail only drops a picture.
 */
export function rasterPlaybackUrl(media: RasterPreviewMedia): string | null {
  const hash = previewHash(media);
  const type = media.previewType?.trim().toLowerCase();
  if (!hash || !type) {
    return null;
  }

  let file: string;
  if (type.startsWith('svg/')) {
    file = 'original';
  } else if (type === 'gif/2') {
    file = '700-anim.avif';
  } else if (
    type.startsWith('image/') ||
    type.startsWith('image-pixelart/') ||
    type.startsWith('gif/') ||
    type.startsWith('video/')
  ) {
    file = '700.avif';
  } else {
    return null;
  }
  return bitsUrl(hash, file);
}

function previewHash(media: RasterPreviewMedia): string | null {
  const hash = media.previewHash?.trim();
  return hash && /^[A-Fa-f0-9]{8,}$/.test(hash) ? hash : null;
}

function bitsUrl(hash: string, file: string): string {
  return `${RASTER_BITS_ORIGIN}/${hash.slice(0, 4)}/${hash}/${file}`;
}
