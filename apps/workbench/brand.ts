import config from "./src-tauri/tauri.conf.json" with { type: "json" };

export const brandName = config.productName;
// The workbench has light surfaces, even when the browser chrome is dark.
export const brandIcon = new URL(
  "./brand/svg/mark-micro-light.svg",
  import.meta.url,
).href;
export const brandWordmark = new URL(
  "./brand/svg/wordmark-dark.svg",
  import.meta.url,
).href;
export const brandLockup = new URL(
  "./brand/svg/lockup-horizontal-light.svg",
  import.meta.url,
).href;
export const favicon = new URL("./brand/icons/favicon.svg", import.meta.url)
  .href;
export const desktopIconSet = "./brand/icons/app-light";
