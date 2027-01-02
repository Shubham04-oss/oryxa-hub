# Mac app releases

The owner's runbook for releasing the Mac app (`desktop/`, ORY-386). The owner holds the Apple
account, the certificate and the key. Agents change the workflow and the build, and never see a
secret's value.

## What a release is

A tag `desktop-v<version>` runs `.github/workflows/desktop-release.yml` on a macOS runner. The
version must match `desktop/package.json`. The workflow:

1. checks the app (lint, types and tests);
2. builds it for Apple silicon, pointed at `https://hub.oryxa.in`. Intel Macs are left out: macOS 27 no
   longer runs on them, and without them the download is about half the size;
3. with the Developer ID set (below), signs it under the hardened runtime, notarises and staples the
   app, then the `.dmg`. The only entitlement is `com.apple.security.cs.allow-jit`
   (`desktop/build/entitlements.mac.plist`);
4. publishes a GitHub release, marked Latest, with:

| File | What |
| --- | --- |
| `Oryxa-Hub-<version>-arm64.dmg` | What you install |
| `Oryxa-Hub-<version>-arm64.zip` | What an installed app downloads to update itself (signed releases only) |
| `releases.json` | The feed an installed app reads to find the `.zip` (signed releases only) |

Until the Developer ID is set, the release holds the `.dmg` only. That app is ad-hoc signed,
macOS refuses it the first time, and it doesn't update itself.

## Updates

A signed app checks
`https://github.com/Shubham04-oss/oryxa-hub/releases/latest/download/releases.json` when it opens,
and every 6 hours after that. When the version there differs from its own, it downloads the `.zip`
in the background. Squirrel.Mac, Electron's updater, installs the `.zip` only if it is signed by the
same Developer ID. The update applies the next time the app starts, so quit it with ⌘Q and open it
again. Web deploys never need an app update: the app loads the web app from the hub each time.

The repository is public, so the feed and the downloads need no GitHub sign-in. If the repository
becomes private, both stop working, and the feed has to move first (for example to hub.oryxa.in).

## One-time setup

### 1. The Apple Developer Program

Enrol at <https://developer.apple.com/programs/enroll/> (US$99 a year). Enrolling as Oryxa AI
Private Limited needs the company's D-U-N-S number. macOS then names the company as the developer.

### 2. A Developer ID Application certificate

Only the account's Account Holder can create one.

1. On your Mac, open Keychain Access and choose **Keychain Access → Certificate Assistant → Request
   a Certificate From a Certificate Authority**. Enter your email, choose **Saved to disk**, and
   save the `.certSigningRequest` file.
2. At <https://developer.apple.com/account/resources/certificates/list>, choose **+**, then
   **Developer ID Application** (the G2 Sub-CA). Upload the request, download the `.cer` file, and
   double-click it to add it to your login keychain.
3. In Keychain Access, under **My Certificates**, find **Developer ID Application: Oryxa AI Private
   Limited (…)**. Its arrow must show a private key under it. Right-click it, choose **Export**,
   save it as a `.p12`, and give it a strong password.

### 3. An App Store Connect API key, for notarisation

1. At <https://appstoreconnect.apple.com/access/integrations/api>, open **Team Keys**. The first
   time, request access.
2. Choose **Generate API Key**. Name it `Mac notarisation`, with the **Developer** role.
3. Download `AuthKey_<KEY ID>.p8`. Apple lets you download it only once. Note the **Key ID** beside
   it and the **Issuer ID** above the list.

### 4. The `mac-release` environment

In GitHub, open the repository's **Settings → Environments → New environment**, and name it
`mac-release`. Under **Deployment branches and tags**, choose **Selected branches and tags**, then
add a rule of type **Tag** with the pattern `desktop-v*`. Only release tags then reach the
secrets. You can also add yourself as a required reviewer, so that every release waits for your
click.

### 5. The secrets

Run these with `gh` signed in as you, from the folder that holds the files. Each `gh secret set`
without a file asks for the value and doesn't echo it.

```sh
base64 -i DeveloperID.p12 | gh secret set MAC_CERTIFICATE_P12 --env mac-release --repo Shubham04-oss/oryxa-hub
gh secret set MAC_CERTIFICATE_PASSWORD --env mac-release --repo Shubham04-oss/oryxa-hub
gh secret set APPLE_API_KEY_P8 --env mac-release --repo Shubham04-oss/oryxa-hub < AuthKey_KEYID.p8
gh secret set APPLE_API_KEY_ID --env mac-release --repo Shubham04-oss/oryxa-hub
gh secret set APPLE_API_ISSUER --env mac-release --repo Shubham04-oss/oryxa-hub
```

| Secret (environment `mac-release`) | Value |
| --- | --- |
| `MAC_CERTIFICATE_P12` | The `.p12` from step 2, base64-encoded |
| `MAC_CERTIFICATE_PASSWORD` | Its password |
| `APPLE_API_KEY_P8` | The `.p8` file's text, from step 3 |
| `APPLE_API_KEY_ID` | The key's Key ID |
| `APPLE_API_ISSUER` | The Issuer ID |

Set all five or none: the workflow refuses a half-set Developer ID. Then keep the `.p12`, its
password and the `.p8` in your password manager, and delete the loose copies. Never put them in
the repository or Linear.

## Cut a release

1. In a PR, raise `version` in `desktop/package.json` (for example to `0.2.0`), and merge it with
   green CI. The web app it was made for goes live first. Older apps go on working with that; a newer app on an
   older web app works too, without its new parts.
2. Tag `main` and push the tag:

   ```sh
   git switch main && git pull
   git tag desktop-v0.2.0
   git push origin desktop-v0.2.0
   ```

3. Follow it under **Actions → desktop-release**. Notarisation takes a few minutes. The release
   then shows under **Releases**, marked Latest.

If the workflow fails, fix the cause by PR, then delete the tag and push it again:

```sh
git push --delete origin desktop-v0.2.0 && git tag -d desktop-v0.2.0
```

## Install

1. From the release, download `Oryxa-Hub-<version>-arm64.dmg`, open it, and drag **Oryxa Hub**
   to **Applications**. Then open it from Applications.
2. An unsigned release: macOS refuses it the first time. Open **System Settings → Privacy &
   Security**, choose **Open Anyway** beside Oryxa Hub, and confirm.
3. Check it: **Oryxa Hub → About Oryxa Hub** shows the version, sign-in shows as the pop-up, chat
   works, and the menu opens Main Chat and Settings.
4. After a change of the window, the look, the menu bar's icon or the agent on this Mac, look at what no test
   here can see. Ten minutes, on a Mac with your own Claude or Codex signed in:

   **The window**
   - It opens without a white or black flash, in light and in dark, at Sign in's size when nobody is in.
   - The frost lets the desktop through, over a bright and a dark one, and is plain while another app is in front.
   - The three buttons are in the middle of the strip's height and clear of the button beside them: at Sign in,
     on Home, in a chat, after full screen, and after View → Zoom In and Zoom Out.
   - The strip drags the window, and a double click on it does what System Settings says.
   - Signing out in full screen leaves Sign in's small window, which no edge can be pulled larger.
   - With Appearance on "As the Mac", switching the Mac to dark turns the window and the one under the icon.

   **The menu bar**
   - The comet, in a light and a dark bar: signed out, reconnecting, ready, working (it turns), and the dot.
   - ⌥⇧Space from another app, also one in full screen: the small window opens whole under the icon, its cursor
     in the box, and that app stays in front.
   - With the app's window closed, a reply here ends in a notification with the agent's name and stamp.

   **Your own Claude or Codex**
   - A file dragged from Finder and a screenshot pasted with ⌘V reach it.
   - A command that leaves the workspace brings the app's own sheet down over the window, and Escape says no.
   - After the Mac slept, the icon is back at Ready and a reply that was under way goes on.

   **Keys and menus**
   - A right click on words and in a field has spelling, Look Up and Writing Tools.
   - With the cursor in a page of the Browser, ⌘T, ⌘W, ⌃Tab and ⌘L still do the app's.

The first signed release has to be installed by hand once, because an unsigned app can't update
itself. Its new signature can't open the cookie key the unsigned one kept in the keychain
("Oryxa Hub Safe Storage"). macOS then asks whether to allow it, or the app asks you to sign in
again. Every later signed release updates itself.

To check a signed release by hand:

```sh
spctl -a -vvv -t exec "/Applications/Oryxa Hub.app"   # source=Notarized Developer ID
xcrun stapler validate "/Applications/Oryxa Hub.app"
```

## Build one locally

```sh
pnpm --filter @oryxa-hub/desktop dist:mac                                     # onto https://hub.oryxa.in
HUB_WEB_ORIGIN=http://localhost:5173 pnpm --filter @oryxa-hub/desktop dist:mac  # onto the local web app
```

A local build is ad-hoc signed and has no update feed. Only the release workflow signs with the
Developer ID and gives the app its feed.
