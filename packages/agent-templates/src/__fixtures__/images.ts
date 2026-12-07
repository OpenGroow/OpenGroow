/** Smallest headers a reader needs to recognise each accepted image format and its size. */

const be32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const le = (n: number, bytes: number) => Array.from({ length: bytes }, (_, i) => (n >>> (8 * i)) & 0xff);
const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
/** `bytes` padded with zeros up to `length` (a byte-size test needs no real pixels). */
const padded = (bytes: number[], length = bytes.length) => {
  const out = new Uint8Array(Math.max(length, bytes.length));
  out.set(bytes);
  return out;
};

export const png = (width: number, height: number, length?: number) =>
  padded([0x89, ...ascii("PNG"), 0x0d, 0x0a, 0x1a, 0x0a, ...be32(13), ...ascii("IHDR"), ...be32(width), ...be32(height), 8, 6, 0, 0, 0], length);

export const jpeg = (width: number, height: number) =>
  padded([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, (height >> 8) & 0xff, height & 0xff, (width >> 8) & 0xff, width & 0xff, 1, 1, 0x11, 0, 0xff, 0xd9]);

const riff = (chunk: string, body: number[]) =>
  padded([...ascii("RIFF"), ...le(12 + body.length, 4), ...ascii("WEBP"), ...ascii(chunk), ...le(body.length, 4), ...body]);

export const webpLossy = (width: number, height: number) => riff("VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, ...le(width, 2), ...le(height, 2)]);
export const webpLossless = (width: number, height: number) => riff("VP8L", [0x2f, ...le(((width - 1) | ((height - 1) << 14)) >>> 0, 4)]);
export const webpExtended = (width: number, height: number) => riff("VP8X", [0, 0, 0, 0, ...le(width - 1, 3), ...le(height - 1, 3)]);
