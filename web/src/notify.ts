// Telling the person their agent needs them, or is done, when they are looking elsewhere.
// ponytail: does nothing until Settings can turn it on (ORY-398).

export type Notification = {
  kind: "needs-yes" | "finished";
  title: string;
  body: string;
  chatId: string;
};

export function notify(_notification: Notification): void {}

/** Called on sign-out: what this browser kept about notifications goes with the person. */
export function forgetNotifications(): void {}
