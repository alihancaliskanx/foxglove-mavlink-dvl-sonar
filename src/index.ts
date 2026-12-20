import { ExtensionContext } from "@foxglove/extension";

import { initDvlSonarPanel } from "./DvlSonarPanel";

export function activate(extensionContext: ExtensionContext): void {
  extensionContext.registerPanel({
    name: "MAVLink DVL & Sensor Health",
    initPanel: initDvlSonarPanel,
  });
}
