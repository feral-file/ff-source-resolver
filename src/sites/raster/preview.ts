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

const IMAGE_1_WIDTHS = [300, 700, 1500] as const;
const IMAGE_2_WIDTHS = [350, 700, 1200, 1800, 2400, 3600, 7200] as const;
/**
 * Target edge length for full-display previews when Raster omits `dimensions`.
 * `3600.avif` covers 4K vertical resolution and stays inside common 4096px GPU
 * texture limits; works with known dimensions above 3600px still step up to
 * `7200.avif`.
 */
const DEFAULT_DISPLAY_TARGET_PX = 3600;
/**
 * Floor for `image-pixelart/1*`, which Raster nearest-neighbor upscales so
 * small sprites render sharply on large displays instead of clamping to 350px.
 */
const PIXELART_MIN_DISPLAY_PX = 2400;

const DISPLAY_STATIC_FILES: ReadonlyMap<string, string> = new Map([
  ['gif/1', '1500-anim.avif'],
  ['gif/2', '1500-anim.avif'],
  ['gif/3', '1500-anim.avif'],
  ['gif/5', '1500-anim.avif'],
  ['video/1', '1500.avif'],
  ['video/2', '1500.avif'],
  ['video/3', '1500.avif'],
  ['svg/1', 'original'],
]);

/** Pixel dimensions reported on Raster's `Media.dimensions`. */
export interface RasterPreviewDimensions {
  width?: number | null | undefined;
  height?: number | null | undefined;
}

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
  /**
   * Pixel dimensions of the ingested artwork, used to pick the smallest listed
   * `bits.raster.art` rendition that covers the work for full-screen display.
   */
  dimensions?: RasterPreviewDimensions | null | undefined;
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
  const key = hash ? profileKey(media.previewType) : null;
  if (!hash || !key) {
    return null;
  }
  const file = THUMBNAIL_FILES.get(key);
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
 * rasterDisplayPreviewUrl returns the full-resolution `bits.raster.art`
 * rendition to display when Raster's `Media.displayPreference` is `PREVIEW`.
 *
 * Follows Raster's published "Working with media" profile table strictly:
 * unlisted profiles and `noop/1` return null rather than guessing file names.
 * For width-tiered image profiles (`image/1`, `image/2*`, `image-pixelart/1*`),
 * chooses the smallest listed rendition covering the work's reported
 * `dimensions` (defaulting to a 3600px target when dimensions are absent, and
 * keeping `image-pixelart/1*` at or above 2400px for crisp nearest-neighbor
 * scaling). `svg/1` takes `original` only when `contentType` is `svg` or was
 * not read.
 */
export function rasterDisplayPreviewUrl(media: RasterPreviewMedia): string | null {
  const hash = previewHash(media);
  const key = hash ? profileKey(media.previewType) : null;
  if (!hash || !key) {
    return null;
  }
  if (key === 'image/1') {
    const target = maxDimension(media.dimensions) ?? DEFAULT_DISPLAY_TARGET_PX;
    return bitsUrl(hash, `${String(pickWidth(IMAGE_1_WIDTHS, target))}.avif`);
  }
  if (key === 'image/2') {
    const target = maxDimension(media.dimensions) ?? DEFAULT_DISPLAY_TARGET_PX;
    return bitsUrl(hash, `${String(pickWidth(IMAGE_2_WIDTHS, target))}.avif`);
  }
  if (key === 'image-pixelart/1') {
    const known = maxDimension(media.dimensions);
    const target =
      known === null ? DEFAULT_DISPLAY_TARGET_PX : Math.max(known, PIXELART_MIN_DISPLAY_PX);
    return bitsUrl(hash, `${String(pickWidth(IMAGE_2_WIDTHS, target))}.avif`);
  }
  if (key === 'gif/4+gif') {
    // Raster's profile table lists `original` for `gif/4+gif` only when the
    // original media is itself a GIF; fall back to the listed animated GIF
    // rendition when `contentType` is stated and not `gif` (or null).
    const file =
      media.contentType === undefined || media.contentType?.toLowerCase() === 'gif'
        ? 'original'
        : '1500-anim.gif';
    return bitsUrl(hash, file);
  }
  const file = DISPLAY_STATIC_FILES.get(key);
  if (file === undefined) {
    return null;
  }
  if (
    key === 'svg/1' &&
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

function profileKey(previewType: string | null | undefined): string | null {
  const type = previewType?.trim().toLowerCase() ?? '';
  const match = PREVIEW_TYPE.exec(type);
  if (!match) {
    return null;
  }
  const [, family, major, variant = ''] = match;
  return `${family}/${String(Number(major))}${variant}`;
}

function maxDimension(dimensions: RasterPreviewDimensions | null | undefined): number | null {
  if (!dimensions) {
    return null;
  }
  const width =
    typeof dimensions.width === 'number' && Number.isFinite(dimensions.width) && dimensions.width > 0
      ? dimensions.width
      : null;
  const height =
    typeof dimensions.height === 'number' &&
    Number.isFinite(dimensions.height) &&
    dimensions.height > 0
      ? dimensions.height
      : null;
  if (width === null && height === null) {
    return null;
  }
  return Math.max(width ?? 0, height ?? 0);
}

function pickWidth(widths: readonly number[], target: number): number {
  for (const width of widths) {
    if (width >= target) {
      return width;
    }
  }
  return widths[widths.length - 1];
}

function previewHash(media: RasterPreviewMedia): string | null {
  const hash = media.previewHash?.trim();
  return hash && /^[A-Fa-f0-9]{8,}$/.test(hash) ? hash : null;
}

function bitsUrl(hash: string, file: string): string {
  return `${RASTER_BITS_ORIGIN}/${hash.slice(0, 4)}/${hash}/${file}`;
}
