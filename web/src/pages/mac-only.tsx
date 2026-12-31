// What a regular browser shows: the app is a Mac app, which it can get or open.
import { MAC_DOWNLOAD_URL } from "../data/this-mac.ts";
import { Ball, Foot, Says, Stairs } from "../stairs.tsx";

export function MacOnlyPage() {
  return (
    <Stairs>
      <Says
        title={["Oryxa runs", "on macOS"]}
        drawing="mac"
        line="Download the Mac app to sign in and work with your agents."
      >
        <Foot>
          <a href={MAC_DOWNLOAD_URL} className="cap" target="_blank" rel="noopener noreferrer">
            Download for Mac
            <Ball icon="down" />
          </a>
          <a href="oryxa://open" className="stairs-quiet">
            Open Oryxa Hub
          </a>
        </Foot>
      </Says>
    </Stairs>
  );
}
