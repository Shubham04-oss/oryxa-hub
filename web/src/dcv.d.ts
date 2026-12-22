// The parts of Amazon DCV's web player this app uses; it ships no types of its own.
// https://docs.aws.amazon.com/dcv/latest/websdkguide/dcv-module.html
declare module "dcv" {
  type SearchParams = () => URLSearchParams;
  type Rect = { x: number; y: number; width: number; height: number };
  export type Connection = {
    disconnect(): void;
    requestDisplayLayout(
      layout: { name: string; rect: Rect; primary: boolean }[],
    ): Promise<unknown> | undefined;
  };
  const dcv: {
    LogLevel: { WARN: number };
    setLogLevel(level: number): void;
    authenticate(
      url: string,
      callbacks: {
        promptCredentials: () => void;
        error: () => void;
        success: (auth: unknown, sessions: { sessionId: string; authToken: string }[]) => void;
        httpExtraSearchParams: SearchParams;
      },
    ): unknown;
    connect(config: {
      url: string;
      sessionId: string;
      authToken: string;
      divId: string;
      baseUrl: string;
      enabledChannels: ("clipboard" | "display" | "input" | "audio" | "filestorage")[];
      clipboardAutoSync: boolean;
      enableWebAuthN: boolean;
      observers: { httpExtraSearchParams: SearchParams; disconnect: () => void };
    }): Promise<Connection>;
  };
  export default dcv;
}
