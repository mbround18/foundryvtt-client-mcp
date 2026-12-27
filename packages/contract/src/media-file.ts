/** What Foundry takes for each kind of file. It has no other use for files, and neither do the tools. */
export const MEDIA = {
  audio: { aac: "audio/aac", flac: "audio/flac", m4a: "audio/mp4", mid: "audio/midi", mp3: "audio/mpeg", ogg: "audio/ogg", opus: "audio/opus", wav: "audio/wav", webm: "audio/webm" },
  image: { apng: "image/apng", avif: "image/avif", bmp: "image/bmp", gif: "image/gif", jpeg: "image/jpeg", jpg: "image/jpeg", png: "image/png", svg: "image/svg+xml", tiff: "image/tiff", webp: "image/webp" },
  video: { m4v: "video/mp4", mp4: "video/mp4", ogv: "video/ogg", webm: "video/webm" },
} as const;
export type MediaKind = keyof typeof MEDIA;

/** A file read by the server; `data` is Base64. */
export type MediaFile = { name: string; data: string };

const extensionOf = (name: string) => /\.([^./\\]+)$/.exec(name)?.[1]?.toLowerCase() ?? "";
/** A .webm can be either, and counts as audio only if that is asked for. */
export const isKind = (name: string, kind: MediaKind) => Object.hasOwn(MEDIA[kind], extensionOf(name));
export const kindOf = (name: string): MediaKind | undefined => (["image", "video", "audio"] as const).find((kind) => isKind(name, kind));
export const mimeOf = (name: string): string | undefined => {
  const kind = kindOf(name);
  return kind && (MEDIA[kind] as Record<string, string>)[extensionOf(name)];
};
