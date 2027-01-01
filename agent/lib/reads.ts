// Whether a tool only reads, as far as its name says. Pure, and shared: for connected apps, and for the
// tools that people have on their own Mac (desktop/).

/** In a name, whole words that say that it changes something, `GET_OR_CREATE_TAG` among them. */
export const CHANGES: ReadonlySet<string> = new Set(
  (
    "CREATE ADD INSERT UPDATE EDIT RENAME REPLACE SET PUT PATCH MERGE DELETE REMOVE EMPTY CLEAR RESET REVOKE " +
    "WRITE SAVE DROP SEND POST PUBLISH MARK ACK ACKNOWLEDGE ARCHIVE CLOSE RESOLVE COMPLETE CANCEL APPROVE " +
    "REJECT ASSIGN SUBSCRIBE UNSUBSCRIBE ENABLE DISABLE LOCK CONSUME ROTATE START STOP RUN EXECUTE TRIGGER " +
    "GENERATE SYNC REFRESH UPLOAD IMPORT MOVE COPY"
  ).split(" "),
);
const READS = new Set(
  "LIST GET SEARCH FETCH FIND READ VIEW SHOW DESCRIBE COUNT QUERY LOOKUP".split(" "),
);

/** `listIssues`, `list-issues` and `LIST_ISSUES` are the same words. */
export const wordsOf = (name: string): string[] =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toUpperCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Never enough by itself: what a tool says of itself has to agree. */
export function saysItReads(name: string): boolean {
  const words = wordsOf(name);
  return words.some((word) => READS.has(word)) && !words.some((word) => CHANGES.has(word));
}
