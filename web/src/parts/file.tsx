// A file as it is drawn beside what is written: a sheet of paper with what is on it, its name and its size.
import { Tip } from "./tip.tsx";

/** What a sheet shows, by the file's type and, where the Mac knows none, by its name's end. */
const marks = {
  lines: { d: "M13 20H32M13 34H48M13 46H48M13 58H36", pen: 5 },
  table: { d: "M13 30H49M13 44H49M13 58H49M26 24V64", pen: 4 },
  photo: undefined,
};
const kindOf = (name: string, type = ""): keyof typeof marks => {
  if (type.startsWith("image/") || /\.(jpe?g|png|gif|webp|heic|svg|avif|tiff?)$/i.test(name))
    return "photo";
  return /spreadsheet|excel|csv/.test(type) || /\.(xlsx?|csv|tsv|numbers|ods)$/i.test(name)
    ? "table"
    : "lines";
};

export function FilePaper({ name, type }: { name: string; type?: string }) {
  const mark = marks[kindOf(name, type)];
  return (
    <svg className="file-paper" width="31" height="39" viewBox="0 0 62 78" aria-hidden="true">
      <path
        className="file-paper-sheet"
        d="M10 1H40Q44 1 47 4L58 15Q61 18 61 22V68A9 9 0 0 1 52 77H10A9 9 0 0 1 1 68V10A9 9 0 0 1 10 1Z"
      />
      {mark ? (
        <path className="file-paper-mark" d={mark.d} strokeWidth={mark.pen} />
      ) : (
        <g className="file-paper-photo">
          <path d="M12 62L26 42L36 54L42 47L50 62Z" />
          <circle cx="24" cy="27" r="5" />
        </g>
      )}
    </svg>
  );
}

/** "12 KB", "2.4 MB". */
export function sizeOf(bytes: number): string {
  if (bytes < 1024) return bytes === 1 ? "1 byte" : `${bytes} bytes`;
  const kb = Math.round(bytes / 1024);
  return kb < 1024 ? `${kb} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** How many bytes a data URL holds, without taking it apart. */
export function bytesIn(url: string): number {
  const text = url.length - url.indexOf(",") - 1;
  return Math.floor((text * 3) / 4) - (url.endsWith("==") ? 2 : url.endsWith("=") ? 1 : 0);
}

/** It lies in a well, 190 wide. `size` in bytes, where that is known. */
export function FileChip(props: { name: string; type?: string; size?: number }) {
  const { name, type, size } = props;
  return (
    <Tip says={name}>
      <span className="file-chip">
        <FilePaper name={name} type={type} />
        <span className="file-words">
          <span className="file-name cut">{name}</span>
          {size !== undefined && <span className="file-size cut">{sizeOf(size)}</span>}
        </span>
      </span>
    </Tip>
  );
}
