import { isSelfhostQA, selfhostQAOrigin } from "./lib/selfhost-config"

// Do not initialize the API, auth client or database before the QA origin is known.
if (isSelfhostQA && !selfhostQAOrigin) {
  require("./selfhost-setup")
} else {
  require("./main")
}
