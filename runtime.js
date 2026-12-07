import { staticSample } from "./deployment.js";

export { staticSample };

const directory = new URL("./", import.meta.url).pathname;

export function appPath(path) {
  return directory + path;
}

export function apiPath(path) {
  if (staticSample) throw new Error("샘플 체험판은 이 브라우저에만 저장합니다.");
  return appPath("api/" + path);
}

export function storageKey(name) {
  if (!staticSample && directory === "/") return name;
  return name + ":" + (staticSample ? "sample:" : "server:") + directory;
}

// Calls onUpdate(apply) when a newer version of the app is ready. apply() switches to it and reloads this page.
// Without this the old screens stay in use until every tab of the app has been closed.
function announceUpdates(registration, onUpdate) {
  const workers = navigator.serviceWorker;
  if (!registration || !onUpdate) return;
  let controlled = !!workers.controller;
  let reloading = false;
  const offer = () => {
    // A first installation has nothing to replace.
    if (!registration.waiting || !workers.controller) return;
    onUpdate(() => {
      reloading = true;
      if (registration.waiting) registration.waiting.postMessage("activate");
      else location.reload();
    });
  };
  workers.addEventListener("controllerchange", () => {
    const replaced = controlled;
    controlled = true;
    if (reloading) location.reload();
    // Another tab switched versions. This page still runs the old code.
    else if (replaced) onUpdate(() => location.reload());
  });
  registration.addEventListener("updatefound", () =>
    registration.installing?.addEventListener("statechange", offer));
  offer();
  // An app left open for days would otherwise never ask the server for a newer version.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) registration.update().catch(() => {});
  });
}

export async function installOfflineShell(onUpdate) {
  const registration = await navigator.serviceWorker?.register(appPath("sw.js"));
  announceUpdates(registration, onUpdate);
  return registration;
}
