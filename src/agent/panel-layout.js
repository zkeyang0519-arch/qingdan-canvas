const clamp = (n, min, max) => Math.min(max, Math.max(min, Math.round(n)));

export function validPanelLayout(value) {
  return (
    value === null ||
    (!!value &&
      ["width", "height", "right", "top"].every(
        (key) => Number.isSafeInteger(value[key]) && value[key] >= 0,
      ) &&
      value.width > 0 &&
      value.height > 0)
  );
}

export function panelBounds(width, height, compact) {
  const phone = width <= 640;
  const inset = phone ? 0 : height <= 430 ? 8 : 12;
  const top = phone ? 24 : height <= 430 ? 8 : 64;
  const maxWidth = Math.max(1, width - 2 * inset);
  const maxHeight = Math.max(1, height - inset - top);
  return {
    phone,
    inset,
    top,
    maxWidth,
    maxHeight,
    // The untouched CSS frame leaves 18px on each side and space for the
    // toolbar. A move on a small screen must not enlarge that frame.
    minWidth: phone ? maxWidth : Math.min(width - 36, compact ? 356 : 760),
    minHeight: Math.min(
      maxHeight,
      compact ? 364 : 440,
      phone || (compact && height <= 430)
        ? maxHeight
        : Math.max(1, height - 98),
    ),
  };
}

// Keep the distance from the dock edge when the screen changes. Fitting a
// smaller screen never overwrites the user's preferred rectangle.
export function fitPanel(box, bounds) {
  const { inset, top, minWidth, minHeight, maxWidth, maxHeight, phone } =
    bounds;
  const width = clamp(box.width, minWidth, maxWidth);
  const height = clamp(box.height, minHeight, maxHeight);
  return {
    width,
    height,
    right: clamp(box.right, inset, inset + maxWidth - width),
    top: phone
      ? top + maxHeight - height
      : clamp(box.top, top, top + maxHeight - height),
  };
}

export function adjustPanel(box, edge, dx, dy, bounds) {
  const { inset, top, minWidth, minHeight, maxWidth, maxHeight } = bounds;
  const next = { ...box };
  if (edge === "move") {
    next.right -= dx;
    next.top += dy;
    return fitPanel(next, bounds);
  }
  // Clamp the moving edge, never the opposite one.
  if (edge.includes("w")) {
    next.width = clamp(box.width - dx, minWidth, inset + maxWidth - box.right);
  } else if (edge.includes("e")) {
    next.width = clamp(box.width + dx, minWidth, box.width + box.right - inset);
    next.right += box.width - next.width;
  }
  if (edge.includes("n")) {
    next.height = clamp(box.height - dy, minHeight, box.height + box.top - top);
    next.top += box.height - next.height;
  } else if (edge.includes("s")) {
    next.height = clamp(box.height + dy, minHeight, top + maxHeight - box.top);
  }
  return next;
}
