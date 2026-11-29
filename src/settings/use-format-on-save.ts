import { sharedSetting, useSharedSetting } from "./shared-setting";

export const FORMAT_ON_SAVE_KEY = "lattice.format-on-save.v1";

const formatOnSaveSetting = sharedSetting(FORMAT_ON_SAVE_KEY, () => localStorage.getItem(FORMAT_ON_SAVE_KEY) === "true", {
  serialize: String,
});

export const useFormatOnSave = () => useSharedSetting(formatOnSaveSetting);
