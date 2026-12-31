// What was just done, said once at the foot of the window, with the way back where there is one.
import { Toaster, toast } from "sonner";

/** Once on the page (main.tsx). Two at most, one over the other: the older goes as a third comes. */
export function Toasts() {
  return (
    <Toaster
      className="toasts"
      position="bottom-center"
      offset={22}
      mobileOffset={16}
      visibleToasts={2}
      expand
      gap={8}
      toastOptions={{
        unstyled: true,
        classNames: { toast: "toast", actionButton: "toast-undo" },
      }}
    />
  );
}

/** "Copied." */
export const say = (words: string): void => void toast(words, { id: words, duration: 3000 });

/** "Forgotten.", with Undo for as long as it is there. */
export const sayUndo = (words: string, onUndo: () => void): void =>
  void toast(words, { duration: 8000, action: { label: "Undo", onClick: onUndo } });
