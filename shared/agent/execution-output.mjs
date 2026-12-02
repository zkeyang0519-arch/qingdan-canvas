export function executionSegments(events = []) {
  const segments = [],
    byItem = new Map();
  for (const [position, event] of events.entries()) {
    if (event.type !== "output.delta") continue;
    const data = event.payload || {},
      channel = data.channel || "assistant";
    const key = data.itemId
      ? `${event.turnId || ""}:${channel}:${data.itemId}`
      : null;
    let segment = key ? byItem.get(key) : segments.at(-1);
    if (
      !segment ||
      (!key &&
        (segment.key ||
          segment.channel !== channel ||
          segment.turnId !== event.turnId))
    ) {
      segment = {
        key,
        id: event.eventId || String(position),
        turnId: event.turnId,
        channel,
        text: "",
        title: "",
        phase: "delta",
      };
      segments.push(segment);
      if (key) byItem.set(key, segment);
    }
    segment.text += data.text || "";
    if (data.title) segment.title = data.title;
    if (data.phase) segment.phase = data.phase;
    if (data.messagePhase) segment.messagePhase = data.messagePhase;
    segment.updatedAt = position;
  }
  return segments;
}

export function executionFinalText(run, events = []) {
  const completion = events.findLast(
    (event) =>
      event.type === "turn.completed" &&
      (!run.turnId || event.turnId === run.turnId),
  );
  const hasFinalOutput =
    Object.hasOwn(run, "output") ||
    Object.hasOwn(completion?.payload || {}, "output");
  const finalText = run.output || completion?.payload?.output;
  if (finalText?.trim()) return finalText;
  if (hasFinalOutput)
    return run.outcome?.summary || completion?.payload?.outcome?.summary || "";
  const segments = executionSegments(events).filter(
    (segment) => !run.turnId || segment.turnId === run.turnId,
  );
  const explicit = segments.findLast(
    (segment) =>
      segment.channel === "assistant" &&
      segment.messagePhase === "final_answer",
  );
  if (explicit?.text.trim()) return explicit.text;
  // Older runners did not transmit message phase. Only accept the final
  // unphased message after tools when the turn also has a successful receipt.
  const last = segments.at(-1);
  if (
    completion?.payload?.outcome?.outcome === "done" &&
    last?.channel === "assistant" &&
    !last.messagePhase &&
    last.text.trim()
  )
    return last.text;
  return run.outcome?.summary || completion?.payload?.outcome?.summary || "";
}
