// The little of Playwright that the stand uses. It is not installed in this project (README.md), so its
// own types are not here either: add what a new step needs.
declare module "playwright" {
  export type Locator = {
    click(options?: { button?: "left" | "right"; force?: boolean }): Promise<void>;
    hover(): Promise<void>;
    fill(text: string): Promise<void>;
    press(key: string): Promise<void>;
    boundingBox(): Promise<{ x: number; y: number; width: number; height: number } | null>;
    focus(): Promise<void>;
    setInputFiles(files: { name: string; mimeType: string; buffer: Uint8Array }[]): Promise<void>;
    selectOption(value: string): Promise<unknown>;
    scrollIntoViewIfNeeded(): Promise<void>;
    waitFor(options?: {
      state?: "visible" | "hidden" | "attached";
      timeout?: number;
    }): Promise<void>;
    count(): Promise<number>;
    first(): Locator;
    last(): Locator;
    nth(n: number): Locator;
    all(): Promise<Locator[]>;
    getAttribute(name: string): Promise<string | null>;
    screenshot(options?: { omitBackground?: boolean }): Promise<Buffer>;
    getByRole(role: string, options?: { name?: string | RegExp; exact?: boolean }): Locator;
    getByText(text: string | RegExp, options?: { exact?: boolean }): Locator;
    locator(selector: string): Locator;
  };
  export type Page = Pick<Locator, "getByRole" | "getByText" | "locator"> & {
    getByLabel(text: string | RegExp, options?: { exact?: boolean }): Locator;
    getByPlaceholder(text: string | RegExp, options?: { exact?: boolean }): Locator;
    keyboard: { press(key: string): Promise<void>; type(text: string): Promise<void> };
    mouse: {
      move(x: number, y: number): Promise<void>;
      click(x: number, y: number): Promise<void>;
      down(): Promise<void>;
      up(): Promise<void>;
      wheel(x: number, y: number): Promise<void>;
    };
    goto(url: string, options?: { waitUntil?: "load"; timeout?: number }): Promise<unknown>;
    setContent(html: string): Promise<void>;
    addStyleTag(options: { content: string }): Promise<unknown>;
    evaluate<T, A = undefined>(run: (given: A) => T | Promise<T>, given?: A): Promise<T>;
    setViewportSize(size: { width: number; height: number }): Promise<void>;
    screenshot(options?: {
      path?: string;
      clip?: { x: number; y: number; width: number; height: number };
      animations?: "disabled";
      omitBackground?: boolean;
      fullPage?: boolean;
    }): Promise<Buffer>;
    waitForFunction<A>(is: (given: A) => unknown, given: A): Promise<unknown>;
    url(): string;
    waitForTimeout(ms: number): Promise<void>;
    emulateMedia(options: { reducedMotion?: "reduce" }): Promise<void>;
    addInitScript(script: () => void): Promise<void>;
    setDefaultTimeout(ms: number): void;
    context(): {
      newCDPSession(
        page: Page,
      ): Promise<{ send(method: string, params?: object): Promise<unknown> }>;
    };
    on(event: "pageerror", tell: (error: Error) => void): void;
    on(event: "console", tell: (message: { type(): string; text(): string }) => void): void;
    route(url: string, handle: (route: Route) => Promise<void>): Promise<void>;
    close(): Promise<void>;
  };
  export type Route = {
    request(): { url(): string; method(): string; postDataBuffer(): Buffer | null };
    fulfill(answer: {
      status: number;
      headers?: Record<string, string>;
      contentType?: string;
      body: string | Buffer;
    }): Promise<void>;
  };
  export type Socket = {
    send(message: Buffer): void;
    onMessage(hear: (message: string | Buffer) => void): void;
  };
  export type Context = {
    routeWebSocket(url: RegExp, handle: (socket: Socket) => void): Promise<void>;
    newPage(): Promise<Page>;
    route(url: string | RegExp, handle: (route: Route) => Promise<void>): Promise<void>;
    addInitScript<A>(script: (given: A) => void, given: A): Promise<void>;
    clock: { setFixedTime(time: Date): Promise<void> };
    close(): Promise<void>;
  };
  export type Browser = {
    newContext(options: Record<string, unknown>): Promise<Context>;
    close(): Promise<void>;
  };
  export const chromium: { launch(): Promise<Browser> };
}
