// Company logos: what the browser and the server both need to know.

export const LOGO_MAX_BYTES = 2 * 1024 * 1024;
export const LOGO_TOO_BIG = "This picture is over 2 MB. Please choose a smaller one.";
export const LOGO_WRONG_TYPE = "Please choose a PNG or JPG picture.";

/** Where a logo is and its real shape. Never holds the picture itself. */
export type LogoInfo = { src: string; width: number; height: number };

/** The largest size that fits the space without stretching, cropping or enlarging. */
export function fitLogo(logo: { width: number; height: number }, maxWidth: number, maxHeight: number) {
  const scale = Math.min(1, maxWidth / logo.width, maxHeight / logo.height);
  return { width: Math.max(1, Math.round(logo.width * scale)), height: Math.max(1, Math.round(logo.height * scale)) };
}

/** `version` only makes browsers and mail apps fetch a replaced logo. The address always serves the current one. */
export function logoPath(logo: { key: string; version: string }): string {
  return `/api/logo/${logo.key}?v=${logo.version}`;
}
