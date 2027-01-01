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

/** More of them, for tools that anybody may have written. Two things in one are never only a read. */
const DOES = new Set(
  (
    "AND MODIFY CHANGE PURGE KILL FORWARD REPLY SHARE INVITE GRANT TRANSFER PAY PUSH COMMIT DEPLOY " +
    "INSTALL"
  ).split(" "),
);

/** `listIssues`, `list-issues` and `LIST_ISSUES` are the same words, and `getPRMerge` is three. */
export const wordsOf = (name: string): string[] =>
  name
    .replace(/([a-z0-9])([A-Z])|([A-Z])([A-Z][a-z])/g, "$1$3 $2$4")
    .toUpperCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Never enough by itself: what a tool says of itself has to agree. */
export function saysItReads(name: string): boolean {
  const words = wordsOf(name);
  const reads = words.some((word) => READS.has(word));
  return reads && !words.some((word) => CHANGES.has(word) || DOES.has(word));
}
