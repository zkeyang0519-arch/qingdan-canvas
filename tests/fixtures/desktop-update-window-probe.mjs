// Served only by the loopback fixture on the disposable Windows acceptance runner.
export async function readUpdateDraft() {
  const request = indexedDB.open("qingdan-canvas", 1);
  const db = await new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const row = db
        .transaction("drafts")
        .objectStore("drafts")
        .get("qa-update-user/qa-update-room/desktop-v1");
      row.onsuccess = () => resolve(row.result);
      row.onerror = () => reject(row.error);
    });
  } finally {
    db.close();
  }
}

async function waitFor(read, label) {
  const end = Date.now() + 90000;
  let lastError;
  do {
    try {
      const value = await read();
      if (value) return value;
    } catch (error) {
      lastError = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  } while (Date.now() < end);
  throw Error(
    "Timed out waiting for " + label + (lastError ? ": " + lastError : ""),
  );
}

async function inspectWindow() {
  const visible = (selector) =>
    [...document.querySelectorAll(selector)].find(
      (el) => el.getClientRects().length,
    );
  const button = (label) => visible(`button[aria-label="${label}"]`);
  const open = await waitFor(
    () => button("展开轻岛") || visible('textarea[aria-label="新增待办"]'),
    "island window",
  );
  if (open.tagName === "BUTTON") open.click();
  const input = await waitFor(
    () => visible('[aria-label="新增待办"]'),
    "todo input",
  );
  const multilineDraft = input.value;
  const draft = await waitFor(async () => {
    const state = await readUpdateDraft();
    return state?.replica?.flight && state;
  }, "saved room state");
  (await waitFor(() => button("轻岛设置"), "settings button")).click();
  const palette = (
    await waitFor(
      () => visible('select[aria-label="轻岛配色组合"]'),
      "palette selector",
    )
  ).value;
  const service = await waitFor(async () => {
    const state = await window.qingdanDesktop.getLocalService();
    return state.status === "online" && state;
  }, "local service");
  return {
    build: document.documentElement.dataset.qingdanBuildVersion,
    currentVersion: (await window.qingdanDesktop.getUpdateState())
      .currentVersion,
    room: new URL(location.href).searchParams.get("room"),
    multilineDraft,
    palette,
    operation: draft.replica.flight.opId,
    todoRestored: JSON.stringify(draft).includes("升级验收新增待办"),
    serviceVersion: service.version,
  };
}

if (typeof window !== "undefined") {
  const errors = [];
  window.addEventListener("error", (event) => {
    if (event.message) errors.push(event.message);
  });
  window.addEventListener("unhandledrejection", (event) =>
    errors.push(String(event.reason)),
  );
  const report = (value) =>
    fetch("/qa/restored-window", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...value, errors }),
    });
  inspectWindow().then(report, (error) => report({ error: error.message }));
}
