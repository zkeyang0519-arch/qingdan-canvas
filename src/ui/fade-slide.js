import { animate } from "motion/mini";

// Use the individual translate property so positioning transforms (notably the
// centered assistant and its saved layout) remain owned by the component.
export function fadeSlide(
  element,
  { offset, duration, startOpacity = 0, exit = false },
  onFinish,
) {
  const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  const clearStyles = () => {
    element?.style.removeProperty("opacity");
    element?.style.removeProperty("translate");
  };
  if (
    !element?.animate ||
    media?.matches ||
    document.hidden ||
    element.closest("[hidden]")
  ) {
    clearStyles();
    onFinish?.();
    return;
  }

  const shifted = `0 ${offset}px`;
  const animation = animate(
    element,
    {
      opacity: exit ? [null, 0] : [element.style.opacity || startOpacity, 1],
      ...(offset && {
        translate: exit
          ? [null, shifted]
          : [element.style.translate || shifted, "none"],
      }),
    },
    { duration, ease: exit ? [0.4, 0, 0.8, 0.3] : [0.2, 0.85, 0.25, 1] },
  );
  let active = true;
  function detach() {
    active = false;
    media?.removeEventListener?.("change", finish);
    document.removeEventListener("visibilitychange", finish);
  }
  function finish() {
    if (!active) return;
    detach();
    animation.cancel();
    if (exit) element.style.opacity = "0";
    else clearStyles();
    onFinish?.();
  }
  media?.addEventListener?.("change", finish);
  document.addEventListener("visibilitychange", finish);
  animation.finished.then(finish);
  return {
    element,
    finish,
    stop(preservePose = false) {
      if (!active) return;
      detach();
      if (preservePose) animation.stop();
      else {
        animation.cancel();
        clearStyles();
      }
    },
  };
}
