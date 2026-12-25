import { loadTrustedHost as load, type TrustedHost } from "@aao/framework/project";
import { FRAMEWORK_PIN } from "./pin.js";

export { readWorkflowSource, type TrustedHost } from "@aao/framework/project";
export const loadTrustedHost = (root: string, entry: string): Promise<TrustedHost> => load(root, entry, FRAMEWORK_PIN);
