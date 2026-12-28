// Unit tests for vm/daemon/rfb.ts: strict RFB 3.8 handshake, noVNC 1.7 extensions, input filtering,
// and protocol-error (1002) fail-closed behavior.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { asksFor, keyFrame, offersText, RfbClientFilter, RfbProtocolError, waitsForText } from "../daemon/rfb.ts";

function completeHandshake(filter: RfbClientFilter, isAgentControlled: boolean): void {
  const out = filter.push(
    Buffer.concat([
      Buffer.from("RFB 003.008\n", "ascii"),
      Buffer.from([1]), // SecurityType: None
      Buffer.from([1]), // ClientInit: shared=1
    ]),
    isAgentControlled,
  );
  assert.equal(out.length, 3);
  assert.equal(filter.phase, "messages");
}

function keyEventFrame(down: number, keysym: number): Buffer {
  const b = Buffer.alloc(8);
  b[0] = 4;
  b[1] = down;
  b.writeUInt32BE(keysym, 4);
  return b;
}

function pointerEventFrame(mask: number, x: number, y: number): Buffer {
  const b = Buffer.alloc(6);
  b[0] = 5;
  b[1] = mask;
  b.writeUInt16BE(x, 2);
  b.writeUInt16BE(y, 4);
  return b;
}

function enableContinuousUpdatesFrame(enable: number, w: number, h: number): Buffer {
  const b = Buffer.alloc(10);
  b[0] = 150;
  b[1] = enable;
  b.writeUInt16BE(0, 2);
  b.writeUInt16BE(0, 4);
  b.writeUInt16BE(w, 6);
  b.writeUInt16BE(h, 8);
  return b;
}

function clientFenceFrame(flags: number, payload: Buffer): Buffer {
  const b = Buffer.alloc(9 + payload.length);
  b[0] = 248;
  b.writeUInt32BE(flags, 4);
  b[8] = payload.length;
  payload.copy(b, 9);
  return b;
}

function qemuExtendedKeyEventFrame(down: number, keysym: number, keycode: number): Buffer {
  const b = Buffer.alloc(12);
  b[0] = 255;
  b[1] = 0;
  b.writeUInt16BE(down, 2);
  b.writeUInt32BE(keysym, 4);
  b.writeUInt32BE(keycode, 8);
  return b;
}

describe("vm/daemon/rfb.ts — Strict RFB 3.8 Client Filter", () => {
  test("rejects RFB 003.003 and non-3.8 versions with protocol error 1002", () => {
    for (const badVersion of ["RFB 003.003\n", "RFB 003.007\n", "HTTP/1.1 200"]) {
      const filter = new RfbClientFilter();
      assert.throws(
        () => filter.push(Buffer.from(badVersion, "ascii"), true),
        (err: unknown) => err instanceof RfbProtocolError && err.closeCode === 1002,
      );
    }
  });

  test("accepts RFB 003.008 + security type 1 and rejects any other security type with 1002", () => {
    const ok = new RfbClientFilter();
    completeHandshake(ok, true);

    const badSec = new RfbClientFilter();
    assert.throws(
      () =>
        badSec.push(
          Buffer.concat([Buffer.from("RFB 003.008\n", "ascii"), Buffer.from([2])]),
          true,
        ),
      (err: unknown) => err instanceof RfbProtocolError && err.closeCode === 1002,
    );
  });

  test("forwards noVNC 1.7 types 150 (EnableContinuousUpdates) and 248 (ClientFence) while agent holds control, even byte-by-byte", () => {
    const filter = new RfbClientFilter();
    completeHandshake(filter, true);

    const ecu = enableContinuousUpdatesFrame(1, 1280, 800);
    const fence = clientFenceFrame(0x80000001, Buffer.from("sync"));
    const fbReq = Buffer.from([3, 1, 0, 0, 0, 0, 5, 0, 3, 0x20]);
    const combined = Buffer.concat([ecu, fence, fbReq]);

    const forwarded: Buffer[] = [];
    // Feed one byte at a time to verify framing stays synchronized across arbitrary chunk splits.
    for (let i = 0; i < combined.length; i++) {
      forwarded.push(...filter.push(combined.subarray(i, i + 1), true));
    }
    assert.equal(forwarded.length, 3);
    assert.deepEqual(forwarded[0], ecu);
    assert.deepEqual(forwarded[1], fence);
    assert.deepEqual(forwarded[2], fbReq);
  });

  test("drops KeyEvent (4), PointerEvent (5), ClientCutText (6), SetDesktopSize (251), and QEMU ExtendedKeyEvent (255 sub 0) when agent holds control, and forwards when person holds control", () => {
    const filter = new RfbClientFilter();
    completeHandshake(filter, true);

    const key = keyEventFrame(1, 0x0061);
    const ptr = pointerEventFrame(1, 100, 200);
    const cutTextBody = Buffer.from("secret-paste", "utf8");
    const cutText = Buffer.alloc(8 + cutTextBody.length);
    cutText[0] = 6;
    cutText.writeUInt32BE(cutTextBody.length, 4);
    cutTextBody.copy(cutText, 8);
    // Extended clipboard negative length (-4 => 4 bytes payload).
    const extCut = Buffer.alloc(12);
    extCut[0] = 6;
    extCut.writeInt32BE(-4, 4);
    extCut.writeUInt32BE(0x01020304, 8);
    const desktopSize = Buffer.alloc(8 + 16);
    desktopSize[0] = 251;
    desktopSize[6] = 1;
    const qemuKey = qemuExtendedKeyEventFrame(1, 0x0061, 30);
    const ecu = enableContinuousUpdatesFrame(1, 1280, 800);

    // While agent holds control: all input events are dropped, ECU still passes cleanly.
    const agentForwarded = filter.push(
      Buffer.concat([key, ptr, cutText, extCut, desktopSize, qemuKey, ecu]),
      true,
    );
    assert.equal(agentForwarded.length, 1);
    assert.deepEqual(agentForwarded[0], ecu);

    // While person holds control: all input events are forwarded intact.
    const personForwarded = filter.push(
      Buffer.concat([key, ptr, cutText, extCut, desktopSize, qemuKey]),
      false,
    );
    assert.equal(personForwarded.length, 6);
    assert.deepEqual(personForwarded[0], key);
    assert.deepEqual(personForwarded[1], ptr);
    assert.deepEqual(personForwarded[2], cutText);
    assert.deepEqual(personForwarded[3], extCut);
    assert.deepEqual(personForwarded[4], desktopSize);
    assert.deepEqual(personForwarded[5], qemuKey);
  });

  test("the person's keys, mouse and next offer wait for their text, never the text itself", () => {
    const cut = (length: number, flags: number) => {
      const frame = Buffer.alloc(12);
      frame[0] = 6;
      frame.writeInt32BE(length, 4);
      frame.writeUInt32BE(flags, 8);
      return frame;
    };
    const [plain, notify, provide, caps] = [cut(4, 0), cut(-4, 0x08000001), cut(-4, 0x10000001), cut(-4, 0x01000001)];
    assert.deepEqual([plain, notify, provide, caps].map(offersText), [true, true, false, false]);
    // It is asked for only once somebody wants to paste it: holding it back would hold up all of them.
    assert.deepEqual([plain, notify, provide, caps].map(waitsForText), [true, true, false, false]);
    const input = [keyEventFrame(1, 0x76), pointerEventFrame(1, 5, 5), qemuExtendedKeyEventFrame(1, 0x76, 0x2f)];
    assert.deepEqual(input.map(waitsForText), [true, true, true]);
    assert.deepEqual([...input, clientFenceFrame(0, Buffer.alloc(0))].map(offersText), [false, false, false, false]);
    assert.equal(waitsForText(clientFenceFrame(0, Buffer.alloc(0))), false);
    assert.equal(waitsForText(enableContinuousUpdatesFrame(1, 9, 9)), false);
  });

  test("knows the app's ⌘A, ⌘C and empty ⌘V by the release of keys that no keyboard has", () => {
    const asked = [0x1fe00001, 0x1fe00002, 0x1fe00003].map((key) => asksFor(keyEventFrame(0, key)));
    assert.deepEqual(asked, ["all", "copy", "paste"]);
    // Pressed, or any other key's, or a key as noVNC sends the real ones: that is for the screen.
    for (const frame of [keyEventFrame(1, 0x1fe00002), keyEventFrame(0, 0x63), qemuExtendedKeyEventFrame(0, 0x1fe00002, 0x2e)])
      assert.equal(asksFor(frame), undefined);
    assert.deepEqual(keyFrame(0x63, true), keyEventFrame(1, 0x63));
    assert.deepEqual(keyFrame(0x63, false), keyEventFrame(0, 0x63));
    const filter = new RfbClientFilter();
    completeHandshake(filter, true);
    assert.deepEqual(filter.push(keyEventFrame(0, 0x1fe00002), true), [], "not while the agent has it");
    assert.equal(filter.push(keyEventFrame(0, 0x1fe00002), false).length, 1);
  });

  test("handles QEMU Audio (255 sub 1) and rejects unknown message types or QEMU submessages with 1002", () => {
    const filter = new RfbClientFilter();
    completeHandshake(filter, true);

    const audioEnable = Buffer.from([255, 1, 0, 0]);
    const audioFormat = Buffer.from([255, 1, 0, 2, 0, 2, 0, 0, 0xac, 0x44]);
    const ok = filter.push(Buffer.concat([audioEnable, audioFormat]), true);
    assert.equal(ok.length, 2);
    assert.deepEqual(ok[0], audioEnable);
    assert.deepEqual(ok[1], audioFormat);

    // Unknown QEMU submessage throws 1002.
    assert.throws(
      () => filter.push(Buffer.from([255, 9, 0, 0]), false),
      (err: unknown) => err instanceof RfbProtocolError && err.closeCode === 1002,
    );

    // Unknown RFB client message type throws 1002 even when person holds control.
    const filter2 = new RfbClientFilter();
    completeHandshake(filter2, false);
    assert.throws(
      () => filter2.push(Buffer.from([99, 1, 2, 3]), false),
      (err: unknown) => err instanceof RfbProtocolError && err.closeCode === 1002,
    );

    // Oversized ClientFence payload (>64 bytes) throws 1002.
    const filter3 = new RfbClientFilter();
    completeHandshake(filter3, true);
    const badFence = Buffer.alloc(9 + 65);
    badFence[0] = 248;
    badFence[8] = 65;
    assert.throws(
      () => filter3.push(badFence, true),
      (err: unknown) => err instanceof RfbProtocolError && err.closeCode === 1002,
    );
  });
});
