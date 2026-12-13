import config from "./src-tauri/tauri.conf.json" with { type: "json" };

export const brandName = config.productName;
export const brandIcon = new URL("./src-tauri/icons/icon.svg", import.meta.url)
  .href;
