// Strict RFB 3.8 client->server protocol filter for the /display WebSocket bridge.
// Enforces RFB 003.008 + SecurityType None (1), supports noVNC 1.7 + TigerVNC extensions,
// drops all input events whenever `control === "agent"`, and fails closed (close code 1002)
// on any unknown or malformed client message type so framing can never desynchronize.

const RFB_VERSION_3_8 = Buffer.from("RFB 003.008\n", "ascii");
const SECURITY_TYPE_NONE = 1;
const MAX_CUT_TEXT_BYTES = 16 * 1024 * 1024;
const MAX_FENCE_PAYLOAD_BYTES = 64;

/** Thrown when a client sends an unsupported RFB version, security type, or unknown frame. */
export class RfbProtocolError extends Error {
  override name = "RfbProtocolError";
  readonly closeCode = 1002;
}

/** The Extended Clipboard's way to say that there is text, which is asked for when somebody pastes. */
const CLIPBOARD_NOTIFY = 0x08000000;

/** Whether the person offers text to paste with this frame. */
export const offersText = (frame: Buffer): boolean =>
  frame[0] === 6 &&
  (frame.readInt32BE(4) >= 0 || (frame.length >= 12 && (frame.readUInt32BE(8) & CLIPBOARD_NOTIFY) !== 0));

/** Whether a frame must not overtake such an offer: a key, the mouse, or the next one. */
export const waitsForText = (frame: Buffer): boolean =>
  frame[0] === 4 || frame[0] === 5 || (frame[0] === 255 && frame[1] === 0) || offersText(frame);

/**
 * What the app asks for by the release of a key that was never pressed and that no keyboard has: ⌘A, ⌘C,
 * and ⌘V with no text on the Mac. A machine from before this passes it on, and its screen takes no notice.
 */
const ASKS = { 0x1fe00001: "all", 0x1fe00002: "copy", 0x1fe00003: "paste" } as const;
export type Asked = (typeof ASKS)[keyof typeof ASKS];
export const asksFor = (frame: Buffer): Asked | undefined =>
  frame[0] === 4 && frame[1] === 0 ? ASKS[frame.readUInt32BE(4) as keyof typeof ASKS] : undefined;

export function keyFrame(key: number, down: boolean): Buffer {
  const frame = Buffer.from([4, down ? 1 : 0, 0, 0, 0, 0, 0, 0]);
  frame.writeUInt32BE(key, 4);
  return frame;
}

type RfbPhase = "version" | "security" | "clientInit" | "messages";

/**
 * Stateful RFB 3.8 client->server frame parser and input filter.
 *
 * Allowed client->server message types:
 * - `0`   SetPixelFormat (20 B) — always forwarded
 * - `2`   SetEncodings (4 + 4*n B) — always forwarded
 * - `3`   FramebufferUpdateRequest (10 B) — always forwarded
 * - `4`   KeyEvent (8 B) — dropped while `isAgentControlled`
 * - `5`   PointerEvent (6 B) — dropped while `isAgentControlled`
 * - `6`   ClientCutText (8 + len B; supports Extended Clipboard negative S32 len) — dropped while `isAgentControlled`
 * - `150` EnableContinuousUpdates (10 B) — always forwarded
 * - `248` ClientFence (9 + len B, len <= 64) — always forwarded
 * - `251` SetDesktopSize (8 + 16*n B) — dropped while `isAgentControlled`
 * - `255` QEMU Client Message:
 *         - submessage `0` ExtendedKeyEvent (12 B) — dropped while `isAgentControlled`
 *         - submessage `1` Audio (op 0/1: 4 B, op 2: 10 B) — forwarded
 * Any other message type or submessage throws `RfbProtocolError` (WS close code 1002).
 */
export class RfbClientFilter {
  #phase: RfbPhase = "version";
  #buf: Buffer = Buffer.alloc(0);

  get phase(): RfbPhase {
    return this.#phase;
  }

  push(chunk: Buffer, isAgentControlled: boolean): Buffer[] {
    if (chunk.length > 0) {
      this.#buf = this.#buf.length === 0 ? chunk : Buffer.concat([this.#buf, chunk]);
    }
    const forward: Buffer[] = [];

    for (;;) {
      if (this.#phase === "version") {
        if (this.#buf.length < 12) break;
        const version = this.#buf.subarray(0, 12);
        if (!version.equals(RFB_VERSION_3_8)) {
          this.#buf = Buffer.alloc(0);
          throw new RfbProtocolError("Only RFB 003.008 is supported.");
        }
        forward.push(Buffer.from(version));
        this.#buf = this.#buf.subarray(12);
        this.#phase = "security";
        continue;
      }

      if (this.#phase === "security") {
        if (this.#buf.length < 1) break;
        const secType = this.#buf[0];
        if (secType !== SECURITY_TYPE_NONE) {
          this.#buf = Buffer.alloc(0);
          throw new RfbProtocolError(`Unsupported RFB security type: ${String(secType)}.`);
        }
        forward.push(Buffer.from(this.#buf.subarray(0, 1)));
        this.#buf = this.#buf.subarray(1);
        this.#phase = "clientInit";
        continue;
      }

      if (this.#phase === "clientInit") {
        if (this.#buf.length < 1) break;
        forward.push(Buffer.from(this.#buf.subarray(0, 1)));
        this.#buf = this.#buf.subarray(1);
        this.#phase = "messages";
        continue;
      }

      if (this.#buf.length < 1) break;
      const msgType = this.#buf[0] as number;
      let msgLen: number;
      let isInputEvent = false;

      if (msgType === 0) {
        // SetPixelFormat
        msgLen = 20;
      } else if (msgType === 2) {
        // SetEncodings: 4 + 4 * number-of-encodings
        if (this.#buf.length < 4) break;
        msgLen = 4 + this.#buf.readUInt16BE(2) * 4;
      } else if (msgType === 3) {
        // FramebufferUpdateRequest
        msgLen = 10;
      } else if (msgType === 4) {
        // KeyEvent
        msgLen = 8;
        isInputEvent = true;
      } else if (msgType === 5) {
        // PointerEvent
        msgLen = 6;
        isInputEvent = true;
      } else if (msgType === 6) {
        // ClientCutText (standard U32 length or Extended Clipboard negative S32 length)
        if (this.#buf.length < 8) break;
        const signedLen = this.#buf.readInt32BE(4);
        if (signedLen === -0x80000000) {
          this.#buf = Buffer.alloc(0);
          throw new RfbProtocolError("Invalid ClientCutText length.");
        }
        const payloadLen = signedLen < 0 ? -signedLen : signedLen;
        if (payloadLen > MAX_CUT_TEXT_BYTES) {
          this.#buf = Buffer.alloc(0);
          throw new RfbProtocolError("ClientCutText payload exceeds maximum allowed size.");
        }
        msgLen = 8 + payloadLen;
        isInputEvent = true;
      } else if (msgType === 150) {
        // EnableContinuousUpdates (noVNC / TigerVNC)
        msgLen = 10;
      } else if (msgType === 248) {
        // ClientFence (TigerVNC Fence): 1B type + 3B padding + 4B flags + 1B length + payload
        if (this.#buf.length < 9) break;
        const fenceLen = this.#buf[8] as number;
        if (fenceLen > MAX_FENCE_PAYLOAD_BYTES) {
          this.#buf = Buffer.alloc(0);
          throw new RfbProtocolError("ClientFence payload exceeds 64 bytes.");
        }
        msgLen = 9 + fenceLen;
      } else if (msgType === 251) {
        // SetDesktopSize (ExtendedDesktopSize): 8 + 16 * number-of-screens
        if (this.#buf.length < 8) break;
        const numScreens = this.#buf[6] as number;
        msgLen = 8 + numScreens * 16;
        isInputEvent = true;
      } else if (msgType === 255) {
        // QEMU Client Message: 1B type + 1B submessage-type + payload
        if (this.#buf.length < 2) break;
        const subType = this.#buf[1] as number;
        if (subType === 0) {
          // QEMU ExtendedKeyEvent: 1B type + 1B sub + 2B down-flag + 4B keysym + 4B keycode
          msgLen = 12;
          isInputEvent = true;
        } else if (subType === 1) {
          // QEMU Audio: 1B type + 1B sub + 2B operation (+ 6B format for op=2)
          if (this.#buf.length < 4) break;
          const op = this.#buf.readUInt16BE(2);
          if (op === 0 || op === 1) {
            msgLen = 4;
          } else if (op === 2) {
            msgLen = 10;
          } else {
            this.#buf = Buffer.alloc(0);
            throw new RfbProtocolError(`Unsupported QEMU Audio operation: ${op}.`);
          }
        } else {
          this.#buf = Buffer.alloc(0);
          throw new RfbProtocolError(`Unsupported QEMU submessage type: ${subType}.`);
        }
      } else {
        this.#buf = Buffer.alloc(0);
        throw new RfbProtocolError(`Unsupported RFB client message type: ${msgType}.`);
      }

      if (this.#buf.length < msgLen) break;
      const frame = Buffer.from(this.#buf.subarray(0, msgLen));
      this.#buf = this.#buf.subarray(msgLen);
      if (!isAgentControlled || !isInputEvent) {
        forward.push(frame);
      }
    }

    return forward;
  }
}
