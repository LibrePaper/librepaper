// The source editor's entry point attaches highlighting and folding props to
// the shared grammar. The native editor model imports syntax.js directly.
import { nodeProps } from "./props.js";
import { setOrgNodeProps } from "./syntax.js";

setOrgNodeProps(nodeProps);

export { loadOrgSyntax, orgSyntax, parseStats } from "./syntax.js";
