// Minimal types for @novnc/novnc's RFB client; the package ships ESM JavaScript without types.
declare module "@novnc/novnc" {
  export interface RFBOptions {
    shared?: boolean;
    credentials?: { username?: string; password?: string; target?: string };
    repeaterID?: string;
    wsProtocols?: string[];
  }

  export interface RFBDisconnectEvent extends CustomEvent<{ clean: boolean }> {}
  export interface RFBSecurityFailureEvent
    extends CustomEvent<{ status: number; reason?: string }> {}

  export default class RFB extends EventTarget {
    background: string;
    clipViewport: boolean;
    compressionLevel: number;
    dragViewport: boolean;
    focusOnClick: boolean;
    qualityLevel: number;
    resizeSession: boolean;
    scaleViewport: boolean;
    viewOnly: boolean;

    constructor(target: HTMLElement, urlOrChannel: string | WebSocket, options?: RFBOptions);
    clipboardPasteFrom(text: string): void;
    sendKey(keysym: number, code: string, down?: boolean): void;
    disconnect(): void;
    focus(options?: FocusOptions): void;
    blur(): void;
  }
}
