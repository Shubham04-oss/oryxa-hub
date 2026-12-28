// Landing screen shown outside the Oryxa Hub Mac app: regular browsers can download or open the app.
import { MAC_DOWNLOAD_URL } from "../data/this-mac.ts";
import { drop, Mascot } from "../ui.tsx";

export function MacOnlyPage() {
  return (
    <div className="sign-in">
      <header>
        <img src="/comet.svg" alt="" width="20" height="20" />
        Oryxa Hub
      </header>
      <main>
        <div className="sign-in-column">
          <div className="sign-in-art" aria-hidden="true">
            <span className="sign-in-orbit">
              <img src={drop} alt="" width="26" height="26" />
            </span>
            <Mascot size={100} className="mascot bob" />
          </div>
          <div>
            <h1>Oryxa Hub runs on macOS.</h1>
            <p className="sign-in-line">
              Download the Mac app to sign in and work with your agents.
            </p>
          </div>
          <div className="sign-in-step">
            <div className="sign-in-actions">
              <a
                href={MAC_DOWNLOAD_URL}
                className="btn do"
                target="_blank"
                rel="noopener noreferrer"
              >
                Download for Mac
              </a>
              <a href="oryxa://open" className="btn other">
                Open Oryxa Hub
              </a>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
