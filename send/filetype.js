// Which illustration a file gets. Shared by the Windows app and the phone page.
const TYPES = {
  PDF: ["pdf"],
  DOC: ["doc", "docx", "rtf", "txt", "md"],
  XLS: ["xls", "xlsx", "csv"],
  PPT: ["ppt", "pptx"],
  ZIP: ["zip", "rar", "7z", "gz", "tar"],
  IMG: ["jpg", "jpeg", "png", "heic", "heif", "gif", "webp"],
  VID: ["mp4", "mov", "m4v", "mkv", "avi", "webm"],
  AUD: ["mp3", "m4a", "wav", "flac", "aac", "ogg"],
};

/** Returns a kind and the short label printed on the illustration. */
export function fileType(name) {
  const extension = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1].toLowerCase() ?? "";
  const kind = Object.keys(TYPES).find((k) => TYPES[k].includes(extension)) ?? "FILE";
  const label = ["IMG", "VID", "AUD", "DOC"].includes(kind) ? extension.toUpperCase() : kind;
  return { kind: kind.toLowerCase(), label: label.slice(0, 4) };
}
